import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import { CreateTrialLessonDto, UpdateTrialLessonDto } from './dto/trial-lesson.dto'

@Injectable()
export class TrialLessonService {
  constructor(private readonly prisma: PrismaService) {}

  private map(lesson: any) {
    return {
      ...lesson,
      fee: Number(lesson.fee),
      package: lesson.package || {
        name: lesson.audience === 'kid' ? 'Lớp Nhí' : 'Lớp Lớn',
      },
    }
  }

  private async validatePackage(packageId?: number) {
    if (!packageId) return
    const pkg = await this.prisma.trainingPackage.findFirst({
      where: { id: packageId, deletedAt: null },
      select: { id: true },
    })
    if (!pkg) throw new BadRequestException('Khóa học không tồn tại hoặc đã bị xóa')
  }

  private validateTime(startsAt: Date, endsAt: Date, requireFuture: boolean) {
    if (
      !Number.isFinite(startsAt.getTime()) ||
      !Number.isFinite(endsAt.getTime()) ||
      endsAt <= startsAt
    ) {
      throw new BadRequestException('Giờ kết thúc phải sau giờ bắt đầu')
    }
    if (requireFuture && startsAt.getTime() <= Date.now()) {
      throw new BadRequestException('Vui lòng chọn lịch học thử trong tương lai')
    }
  }

  async list() {
    const rows = await this.prisma.trainingTrialLesson.findMany({
      where: { deletedAt: null },
      include: {
        package: { select: { id: true, name: true, isActive: true, deletedAt: true } },
        _count: { select: { consultations: true } },
      },
      orderBy: [{ startsAt: 'desc' }, { id: 'desc' }],
    })
    return rows.map((row) => this.map(row))
  }

  async create(dto: CreateTrialLessonDto) {
    await this.validatePackage(dto.packageId)
    const startsAt = new Date(dto.startsAt)
    const endsAt = new Date(dto.endsAt)
    this.validateTime(startsAt, endsAt, true)
    const row = await this.prisma.trainingTrialLesson.create({
      data: {
        packageId: dto.packageId ?? null,
        audience: dto.audience ?? 'kid',
        title: dto.title.trim(),
        startsAt,
        endsAt,
        location: dto.location.trim(),
        coachName: dto.coachName?.trim() || null,
        capacity: dto.capacity,
        fee: dto.fee,
        description: dto.description?.trim() || null,
        isPublished: dto.isPublished ?? true,
      },
      include: { package: { select: { id: true, name: true, isActive: true, deletedAt: true } } },
    })
    return this.map(row)
  }

  async update(id: number, dto: UpdateTrialLessonDto) {
    const existing = await this.prisma.trainingTrialLesson.findFirst({
      where: { id, deletedAt: null },
    })
    if (!existing) throw new NotFoundException('Không tìm thấy lịch học thử')
    if (dto.packageId !== undefined) await this.validatePackage(dto.packageId)
    const startsAt = dto.startsAt ? new Date(dto.startsAt) : existing.startsAt
    const endsAt = dto.endsAt ? new Date(dto.endsAt) : existing.endsAt
    this.validateTime(startsAt, endsAt, startsAt.getTime() !== existing.startsAt.getTime())
    const row = await this.prisma.trainingTrialLesson.update({
      where: { id },
      data: {
        ...(dto.packageId !== undefined ? { packageId: dto.packageId } : {}),
        ...(dto.audience !== undefined ? { audience: dto.audience } : {}),
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.location !== undefined ? { location: dto.location.trim() } : {}),
        ...(dto.coachName !== undefined ? { coachName: dto.coachName?.trim() || null } : {}),
        ...(dto.description !== undefined ? { description: dto.description?.trim() || null } : {}),
        ...(dto.capacity !== undefined ? { capacity: dto.capacity } : {}),
        ...(dto.fee !== undefined ? { fee: dto.fee } : {}),
        ...(dto.isPublished != null ? { isPublished: dto.isPublished } : {}),
        startsAt,
        endsAt,
      },
      include: { package: { select: { id: true, name: true, isActive: true, deletedAt: true } } },
    })
    return this.map(row)
  }

  async remove(id: number) {
    const existing = await this.prisma.trainingTrialLesson.findFirst({
      where: { id, deletedAt: null },
      select: { id: true },
    })
    if (!existing) throw new NotFoundException('Không tìm thấy lịch học thử')
    await this.prisma.trainingTrialLesson.update({
      where: { id },
      data: { deletedAt: new Date(), isPublished: false },
    })
    return { success: true }
  }
}
