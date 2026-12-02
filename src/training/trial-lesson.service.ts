import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { Prisma } from '@prisma/client'
import {
  assertTrainingScheduleAvailable,
  assertTrainingTime,
  getTrialScheduleRange,
  lockTrainingResources,
} from '../bookings/court-training-schedule'
import { PrismaService } from '../prisma/prisma.service'
import {
  CreateTrialLessonDto,
  UpdateTrialLessonDto,
} from './dto/trial-lesson.dto'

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
    if (!pkg)
      throw new BadRequestException('Khóa học không tồn tại hoặc đã bị xóa')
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
      throw new BadRequestException(
        'Vui lòng chọn lịch học thử trong tương lai',
      )
    }
  }

  private async checkSchedule(
    tx: Prisma.TransactionClient,
    courtId: number | null,
    coachId: string | null,
    startsAt: Date,
    endsAt: Date,
    isPublished: boolean,
    trialLessonId?: number,
  ) {
    const court =
      courtId &&
      (await tx.court.findFirst({
        where: {
          id: courtId,
          archivedAt: null,
          branch: { isActive: true, code: { not: null } },
        },
        select: { id: true },
      }))
    if (!court)
      throw new BadRequestException('Vui lòng chọn sân tập cho lịch học thử')
    if (
      coachId &&
      !(await tx.user.findFirst({
        where: { id: coachId, role: 'coach' },
        select: { id: true },
      }))
    ) {
      throw new BadRequestException('Huấn luyện viên không hợp lệ')
    }
    const range = getTrialScheduleRange(startsAt, endsAt)
    if (
      !range.sameDay ||
      startsAt.getTime() % 60000 !== 0 ||
      endsAt.getTime() % 60000 !== 0
    ) {
      throw new BadRequestException(
        'Giờ học thử phải cùng ngày và tính theo phút',
      )
    }
    assertTrainingTime(range)
    if (isPublished) {
      const scope = { courtId, coachId, trialLessonId }
      await lockTrainingResources(tx, scope)
      await assertTrainingScheduleAvailable(tx, scope, range, true)
    }
  }

  async list() {
    const rows = await this.prisma.trainingTrialLesson.findMany({
      where: { deletedAt: null },
      include: {
        package: {
          select: { id: true, name: true, isActive: true, deletedAt: true },
        },
        court: { select: { branchId: true } },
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
    const isPublished = dto.isPublished ?? true
    const row = await this.prisma.$transaction(async (tx) => {
      await this.checkSchedule(
        tx,
        dto.courtId,
        dto.coachId ?? null,
        startsAt,
        endsAt,
        isPublished,
      )
      return tx.trainingTrialLesson.create({
        data: {
          packageId: dto.packageId ?? null,
          audience: dto.audience ?? 'kid',
          title: dto.title.trim(),
          startsAt,
          endsAt,
          location: dto.location.trim(),
          coachName: dto.coachName?.trim() || null,
          courtId: dto.courtId,
          coachId: dto.coachId ?? null,
          capacity: dto.capacity,
          fee: dto.fee,
          description: dto.description?.trim() || null,
          isPublished,
        },
        include: {
          package: {
            select: { id: true, name: true, isActive: true, deletedAt: true },
          },
        },
      })
    })
    return this.map(row)
  }

  async update(id: number, dto: UpdateTrialLessonDto) {
    if (dto.packageId !== undefined) await this.validatePackage(dto.packageId)
    const row = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM training_trial_lessons WHERE id = ${id} FOR NO KEY UPDATE`
      const existing = await tx.trainingTrialLesson.findFirst({
        where: { id, deletedAt: null },
      })
      if (!existing) throw new NotFoundException('Không tìm thấy lịch học thử')
      const startsAt = dto.startsAt ? new Date(dto.startsAt) : existing.startsAt
      const endsAt = dto.endsAt ? new Date(dto.endsAt) : existing.endsAt
      const startChanged = startsAt.getTime() !== existing.startsAt.getTime()
      this.validateTime(startsAt, endsAt, startChanged)
      const courtId = dto.courtId ?? existing.courtId
      const coachId = dto.coachId === undefined ? existing.coachId : dto.coachId
      const isPublished = dto.isPublished ?? existing.isPublished
      const scheduleChanged =
        startChanged ||
        endsAt.getTime() !== existing.endsAt.getTime() ||
        courtId !== existing.courtId ||
        coachId !== existing.coachId
      if (scheduleChanged || (isPublished && !existing.isPublished)) {
        await this.checkSchedule(
          tx,
          courtId,
          coachId,
          startsAt,
          endsAt,
          isPublished,
          id,
        )
      }

      return tx.trainingTrialLesson.update({
        where: { id },
        data: {
          ...(dto.packageId !== undefined ? { packageId: dto.packageId } : {}),
          ...(dto.audience !== undefined ? { audience: dto.audience } : {}),
          ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
          ...(dto.location !== undefined
            ? { location: dto.location.trim() }
            : {}),
          ...(dto.coachName !== undefined
            ? { coachName: dto.coachName?.trim() || null }
            : {}),
          ...(dto.courtId !== undefined ? { courtId } : {}),
          ...(dto.coachId !== undefined ? { coachId } : {}),
          ...(dto.description !== undefined
            ? { description: dto.description?.trim() || null }
            : {}),
          ...(dto.capacity !== undefined ? { capacity: dto.capacity } : {}),
          ...(dto.fee !== undefined ? { fee: dto.fee } : {}),
          ...(dto.isPublished != null ? { isPublished: dto.isPublished } : {}),
          startsAt,
          endsAt,
        },
        include: {
          package: {
            select: { id: true, name: true, isActive: true, deletedAt: true },
          },
        },
      })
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
