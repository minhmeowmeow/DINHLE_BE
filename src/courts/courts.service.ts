import {
  Injectable,
  NotFoundException,
  BadRequestException,
  ConflictException,
  Patch,
  Param,
  Body,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCourtDto, UpdateCourtDto, CreateReviewDto } from './dto/court.dto';
import { Roles } from 'src/auth/decorators';
import { UpdateBookingStatusDto } from 'src/bookings/dto/booking.dto';
import {
  COURT_OPEN_HOUR,
  COURT_CLOSE_HOUR,
  addDays,
  expireStaleBookingHolds,
  normalizeDate,
} from '../bookings/booking.helpers';
import { getCourtReservations, getCourtTrainingRangesForDates, trainingOverlapsHour } from '../bookings/court-training-schedule';
import { getBusinessNowParts } from '../common/business-time';

const courtBranchSelect = { id: true, name: true, address: true, lat: true, lng: true, mapUrl: true } as const;
const courtHours = Array.from({ length: COURT_CLOSE_HOUR - COURT_OPEN_HOUR }, (_, offset) => {
  return `${String(COURT_OPEN_HOUR + offset).padStart(2, '0')}:00`;
});

@Injectable()
export class CourtsService {
  bookingsService: any;
  constructor(private prisma: PrismaService) {}

  
  // ─────────────────────────────────────────────
  // admin, employee endpoints
  // ─────────────────────────────────────────────
  @Roles('admin', 'employee')
  @Patch(':id/status')
  updateStatus(@Param('id') id: string, @Body() dto: UpdateBookingStatusDto) {
    return this.bookingsService.updateStatus(id, dto)
  }

  // ─────────────────────────────────────────────
  // Private mapper: flatten Prisma court → snake_case (FE's transformCourt reads này)
  // ─────────────────────────────────────────────
  private mapCourt(c: any) {
    return {
      id:             c.id,
      name:           c.name,
      branch_id:      c.branchId,
      branch_name:    c.branch?.name || '',
      branch_address: c.branch?.address || '',
      branch_map_url: c.branch?.mapUrl ?? null,
      branch_lat:     c.branch?.lat ? parseFloat(String(c.branch.lat)) : 0,
      branch_lng:     c.branch?.lng ? parseFloat(String(c.branch.lng)) : 0,
      type:           c.type,
      indoor:         c.indoor,
      price:          parseFloat(String(c.price)),
      rating:         parseFloat(String(c.rating || 0)),
      reviews_count:  c._count?.reviews ?? c.reviewsCount ?? 0,
      image:          c.image || null,
      available:      c.available,
      // FE expects string[] for amenities
      amenities:      (c.amenities || []).map((a: any) => typeof a === 'string' ? a : a.amenity),
      description:    c.description || '',
      hours:          c.hours || '06:00 - 22:00',
    }
  }

  // ─────────────────────────────────────────────
  // GET /courts — Danh sách sân (filter theo branch, type)
  // ─────────────────────────────────────────────
  async findAll(filters: { branchId?: number; type?: string; indoor?: boolean; includeUnavailable?: boolean }) {
    const courts = await this.prisma.court.findMany({
      where: {
        branch: { isActive: true },
        archivedAt: null,
        ...(filters.includeUnavailable ? {} : { available: true }),
        ...(filters.branchId && { branchId: filters.branchId }),
        ...(filters.type && { type: filters.type as any }),
        ...(filters.indoor !== undefined && { indoor: filters.indoor }),
      },
      include: {
        branch: {
          select: courtBranchSelect,
        },
        amenities: true,
        _count: { select: { reviews: true } },
      },
      orderBy: [{ rating: 'desc' }, { id: 'asc' }],
    });
    return courts.map(c => this.mapCourt(c));
  }

  // ─────────────────────────────────────────────
  // GET /courts/:id — Chi tiết 1 sân
  // ─────────────────────────────────────────────
  async findOne(id: number) {
    const court = await this.prisma.court.findUnique({
      where: { id, archivedAt: null },
      include: {
        branch: { select: courtBranchSelect },
        amenities: true,
        reviews: {
          include: {
            user: { select: { fullName: true, username: true } },
          },
          orderBy: { createdAt: 'desc' },
          take: 10,
        },
        _count: { select: { reviews: true } },
      },
    });
    if (!court) throw new NotFoundException(`Sân #${id} không tồn tại`);
    return {
      ...this.mapCourt(court),
      reviews: court.reviews,
    };
  }

  // ─────────────────────────────────────────────
  // GET /courts/:id/slots?date=2025-03-10
  // Lấy danh sách slot theo ngày (trống/đã đặt)
  // ─────────────────────────────────────────────
  async getSlots(courtId: number, date: string) {
    const slotDate = normalizeDate(date);
    const slots = await this.readSlots(courtId, [slotDate]);
    return slots[slotDate.toISOString().slice(0, 10)];
  }

  async getSlotsRange(courtId: number, startDate: string, days: number) {
    if (!Number.isInteger(days) || days < 1 || days > 7) {
      throw new BadRequestException('Số ngày phải từ 1 đến 7');
    }
    const firstDate = normalizeDate(startDate);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || Number.isNaN(firstDate.getTime()) ||
        firstDate.toISOString().slice(0, 10) !== startDate) {
      throw new BadRequestException('Ngày bắt đầu phải đúng định dạng YYYY-MM-DD');
    }
    return this.readSlots(courtId, Array.from({ length: days }, (_, offset) => addDays(firstDate, offset)));
  }

  private async readSlots(courtId: number, dates: Date[]) {
    await expireStaleBookingHolds(this.prisma);

    const court = await this.prisma.court.findUnique({
      where: { id: courtId, archivedAt: null },
      select: { price: true, available: true },
    });
    if (!court) throw new NotFoundException(`Sân #${courtId} không tồn tại`);
    if (!court.available) throw new BadRequestException('Sân hiện đang đóng cửa');

    const [firstDate] = dates;
    const slotDate = dates.length === 1 ? firstDate : { gte: firstDate, lt: addDays(firstDate, dates.length) };
    const [bookedSlots, training, reservations] = await Promise.all([
      this.prisma.courtSlot.findMany({
        where: {
          courtId, slotDate, status: { in: ['booked', 'hold'] },
          OR: [{ bookingId: null }, { booking: { is: { status: { not: 'cancelled' } } } }],
        },
        select: { slotDate: true, time: true, status: true },
      }),
      getCourtTrainingRangesForDates(this.prisma, dates, { courtId }),
      getCourtReservations(this.prisma, courtId, slotDate),
    ]);
    const now = getBusinessNowParts();
    const price = Number(court.price);
    return Object.fromEntries(dates.map((date) => {
      const key = date.toISOString().slice(0, 10);
      const dailyTraining = training.get(key) ?? [];
      const dailyReservations = reservations.filter((entry) => entry.date === key);
      const bookedMap = new Map(bookedSlots
        .filter((slot) => dates.length === 1 || slot.slotDate.getTime() === date.getTime())
        .map((slot) => [slot.time, slot.status]));
      const slots = courtHours.map((time) => {
        const reservation = dailyReservations.find((entry) => trainingOverlapsHour(entry, time));
        const reservationStatus = reservation ? (reservation.kind === 'hold' ? 'hold' : 'booked') : undefined;
        const past = key < now.dateToken || (key === now.dateToken && Number(time.slice(0, 2)) * 60 <= now.minutes);
        const status = dailyTraining.some((range) => trainingOverlapsHour(range, time))
          ? 'training'
          : bookedMap.get(time) ?? reservationStatus ?? (past ? 'past' : 'available');
        return { time, available: status === 'available', status, price };
      });
      return [key, slots];
    }));
  }

  // ─────────────────────────────────────────────
  // POST /courts — Tạo sân mới (Admin)
  // ─────────────────────────────────────────────
  async create(dto: CreateCourtDto) {
    const { amenities, ...courtData } = dto;
    const court = await this.prisma.court.create({
      data: {
        ...courtData,
        amenities: amenities?.length
          ? { create: amenities.map((a) => ({ amenity: a })) }
          : undefined,
      },
      include: {
        branch: { select: courtBranchSelect },
        amenities: true,
        _count: { select: { reviews: true } },
      },
    });
    return this.mapCourt(court);
  }

  // ─────────────────────────────────────────────
  // PUT /courts/:id — Cập nhật sân (Admin)
  // ─────────────────────────────────────────────
  async update(id: number, dto: UpdateCourtDto) {
    await this.findOne(id);
    const { amenities, ...courtData } = dto;

    const court = await this.prisma.court.update({
      where: { id },
      data: {
        ...courtData,
        ...(amenities && {
          amenities: {
            deleteMany: {},
            create: amenities.map((a) => ({ amenity: a })),
          },
        }),
      },
      include: {
        branch: { select: courtBranchSelect },
        amenities: true,
        _count: { select: { reviews: true } },
      },
    });
    return this.mapCourt(court);
  }

  // ─────────────────────────────────────────────
  // PATCH /courts/:id/toggle — Ẩn/Hiện sân (Admin)
  // ─────────────────────────────────────────────
  async toggle(id: number) {
    const court = await this.findOne(id);
    const updated = await this.prisma.court.update({
      where: { id },
      data: { available: !court.available },
      include: {
        branch: { select: courtBranchSelect },
        amenities: true,
        _count: { select: { reviews: true } },
      },
    });
    return this.mapCourt(updated);
  }

  // ─────────────────────────────────────────────
  // POST /courts/:id/reviews — Đánh giá sân (User)
  // ─────────────────────────────────────────────
  async createReview(courtId: number, userId: string, dto: CreateReviewDto) {
    await this.findOne(courtId);

    // Kiểm tra user đã review chưa
    const existing = await this.prisma.review.findUnique({
      where: { userId_courtId: { userId, courtId } },
    });
    if (existing) throw new ConflictException('Bạn đã đánh giá sân này rồi');

    // Tạo review
    const review = await this.prisma.review.create({
      data: { courtId, userId, rating: dto.rating, content: dto.content },
      include: { user: { select: { fullName: true } } },
    });

    // Cập nhật rating trung bình của sân
    const stats = await this.prisma.review.aggregate({
      where: { courtId },
      _avg: { rating: true },
      _count: { rating: true },
    });

    await this.prisma.court.update({
      where: { id: courtId },
      data: {
        rating: stats._avg.rating || 0,
        reviewsCount: stats._count.rating,
      },
    });

    return review;
  }

  // ─────────────────────────────────────────────
  // GET /courts/:id/reviews — Lấy đánh giá sân
  // ─────────────────────────────────────────────
  async getReviews(courtId: number) {
    await this.findOne(courtId);
    return this.prisma.review.findMany({
      where: { courtId },
      include: { user: { select: { fullName: true, username: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }
}
