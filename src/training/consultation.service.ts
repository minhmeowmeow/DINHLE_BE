import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import { getBusinessNowParts } from '../common/business-time'
import {
  ConsultationQueryDto,
  CreateConsultationDto,
  UpdateConsultationDto,
} from './dto/consultation.dto'

@Injectable()
export class ConsultationService {
  constructor(private readonly prisma: PrismaService) {}

  async getCatalog() {
    const [packages, classes, trialLessons] = await Promise.all([
      this.prisma.trainingPackage.findMany({
        where: { isActive: true, deletedAt: null },
        orderBy: [{ audience: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          name: true,
          audience: true,
          description: true,
          pricePerSession: true,
          totalSessions: true,
          isTrial: true,
        },
      }),
      this.prisma.trainingClass.findMany({
        where: { isActive: true, groupType: null, branch: { isActive: true } },
        orderBy: [{ classType: 'asc' }, { audience: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          name: true,
          classType: true,
          groupType: true,
          audience: true,
          isGaChien: true,
          pricePerSession: true,
          extraSessionFee: true,
          packageId: true,
          weekdays: true,
          weekdayHours: true,
          timeStart: true,
          timeEnd: true,
          capacity: true,
          branch: { select: { id: true, code: true, name: true, address: true } },
          court: { select: { id: true, name: true } },
          coach: { select: { fullName: true } },
          _count: { select: { enrollments: { where: { isActive: true } } } },
        },
      }),
      this.prisma.trainingTrialLesson.findMany({
        where: { deletedAt: null, isPublished: true, startsAt: { gt: new Date() } },
        orderBy: [{ startsAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          packageId: true,
          audience: true,
          title: true,
          startsAt: true,
          endsAt: true,
          location: true,
          coachName: true,
          capacity: true,
          fee: true,
          description: true,
          package: { select: { name: true } },
        },
      }),
    ])
    return {
      packages: packages.map((pkg) => ({
        ...pkg,
        pricePerSession: Number(pkg.pricePerSession),
      })),
      classes: classes.map(({ _count, ...cls }) => ({
        ...cls,
        pricePerSession: Number(cls.pricePerSession),
        extraSessionFee: Number(cls.extraSessionFee),
        seatsLeft: Math.max(0, cls.capacity - _count.enrollments),
      })),
      trialLessons: trialLessons.map((lesson) => ({
        ...lesson,
        fee: Number(lesson.fee),
        package: lesson.package || {
          name: lesson.audience === 'kid' ? 'Lớp Nhí' : 'Lớp Lớn',
        },
      })),
    }
  }

  async create(dto: CreateConsultationDto, actor?: { id: string; username: string }) {
    const receipt = {
      receiptId: dto.requestId,
      message: 'Đã tiếp nhận yêu cầu. Bộ phận đào tạo sẽ liên hệ tư vấn với bạn.',
    }
    const existing = await this.prisma.trainingConsultation.findUnique({
      where: { id: dto.requestId },
      select: { id: true },
    })
    if (existing) return receipt
    if (dto.classId && dto.trialLessonId) {
      throw new BadRequestException('Vui lòng chọn lớp học hoặc lịch học thử cho mỗi yêu cầu')
    }

    const [pkg, cls, trial] = await Promise.all([
      dto.packageId
        ? this.prisma.trainingPackage.findFirst({
            where: { id: dto.packageId, isActive: true, deletedAt: null },
            select: { id: true, name: true, isTrial: true },
          })
        : null,
      dto.classId
        ? this.prisma.trainingClass.findFirst({
            where: { id: dto.classId, isActive: true, branch: { isActive: true } },
            select: {
              id: true,
              name: true,
              classType: true,
              groupType: true,
              audience: true,
              isGaChien: true,
              packageId: true,
              package: { select: { name: true, isTrial: true } },
            },
          })
        : null,
      dto.trialLessonId
        ? this.prisma.trainingTrialLesson.findFirst({
            where: {
              id: dto.trialLessonId,
              deletedAt: null,
              isPublished: true,
              startsAt: { gt: new Date() },
            },
            select: {
              id: true,
              title: true,
              startsAt: true,
              packageId: true,
              audience: true,
              package: { select: { name: true } },
            },
          })
        : null,
    ])

    if (dto.packageId && !pkg) {
      throw new BadRequestException('Khóa học đã ngừng nhận đăng ký. Vui lòng chọn lớp khác.')
    }
    if (dto.classId && !cls) {
      throw new BadRequestException('Lớp học đã ngừng nhận đăng ký. Vui lòng chọn lớp khác.')
    }
    if (dto.trialLessonId && !trial) {
      throw new BadRequestException(
        'Lịch học thử đã kết thúc hoặc ngừng nhận đăng ký. Vui lòng chọn lịch khác.',
      )
    }

    const isTrial = Boolean(pkg?.isTrial || cls?.package?.isTrial || trial)
    if (isTrial && !dto.studentName?.trim()) {
      throw new BadRequestException('Vui lòng nhập họ tên học viên đăng ký học thử')
    }
    if (
      dto.studentDateOfBirth &&
      dto.studentDateOfBirth > getBusinessNowParts().dateToken
    ) {
      throw new BadRequestException('Ngày sinh của học viên không được ở tương lai')
    }

    const fallbackModeName = cls?.groupType
      ? cls.groupType === 'family' ? 'Nhóm gia đình' : 'Nhóm bạn bè'
      : cls
      ? cls.classType === 'private'
        ? 'Lớp kèm riêng (Gói 5/10/15/20 buổi)'
        : cls.isGaChien
          ? 'Lớp Gà Chiến học theo tháng'
          : cls.audience === 'kid'
          ? 'Lớp Nhí học theo tháng'
          : 'Lớp Lớn học theo tháng'
      : null

    await this.prisma.trainingConsultation.upsert({
      where: { id: dto.requestId },
      update: {},
      create: {
        id: dto.requestId,
        fullName: dto.fullName,
        phone: dto.phone,
        email: dto.email || null,
        isTrial,
        accountId: actor?.id ?? null,
        accountUsername: actor?.username ?? null,
        studentName: dto.studentName?.trim() || null,
        studentDateOfBirth: dto.studentDateOfBirth ? new Date(dto.studentDateOfBirth) : null,
        contactRelationship: dto.contactRelationship ?? 'self',
        source: 'website',
        packageId: pkg?.id ?? cls?.packageId ?? trial?.packageId ?? null,
        classId: cls?.id ?? null,
        packageName: cls?.isGaChien ? fallbackModeName
          : pkg?.name ?? cls?.package?.name ?? trial?.package?.name ?? fallbackModeName,
        className: cls?.name ?? null,
        trialLessonId: trial?.id ?? null,
        trialTitle: trial?.title ?? null,
        trialStartsAt: trial?.startsAt ?? null,
        message: dto.message || null,
      },
    })
    return receipt
  }

  async list(query: ConsultationQueryDto = {}) {
    const page = query.page || 1
    const pageSize = 20
    const where = {
      ...(query.id ? { id: query.id } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.type ? { isTrial: query.type === 'trial' } : {}),
    }
    const [items, total] = await Promise.all([
      this.prisma.trainingConsultation.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: pageSize,
        skip: (page - 1) * pageSize,
      }),
      this.prisma.trainingConsultation.count({ where }),
    ])
    return { items, total, page, pageSize }
  }

  async update(id: string, dto: UpdateConsultationDto) {
    const existing = await this.prisma.trainingConsultation.findUnique({
      where: { id },
      select: { id: true },
    })
    if (!existing) throw new NotFoundException('Không tìm thấy yêu cầu tư vấn')
    return this.prisma.trainingConsultation.update({
      where: { id },
      data: {
        status: dto.status,
        ...(dto.internalNote !== undefined ? { internalNote: dto.internalNote } : {}),
      },
    })
  }
}
