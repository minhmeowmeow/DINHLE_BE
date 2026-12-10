import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common'
import { Prisma, TrainingClass, TrainingGroupType, TrainingMode, PackageAudience } from '@prisma/client'
import * as bcrypt from 'bcrypt'
import { randomBytes } from 'node:crypto'
import {
  assertTrainingScheduleAvailable, assertTrainingTime, assertWeeklyTrainingTime,
  getTrainingSchedulePreview, lockTrainingResources, trainingHoursOnDay, trainingCourtOnDay, weekdayCourtIds,
  trainingClassCoachIds, trainingCoachesOnDay, trainingSessionWeekday, type WeekdayHours,
} from '../bookings/court-training-schedule'
import { formatBusinessDate, formatBusinessDateTime, getBusinessNowParts } from '../common/business-time'
import { tuitionTransferContent } from './tuition-transfer'
import { PrismaService } from '../prisma/prisma.service'
import {
  AddBillingExtraSessionsDto,
  CancelLeaveRequestDto,
  CancelStatementDto,
  ClassSessionSlotDto,
  CreateCoachDto,
  CreateLeaveRequestDto,
  CreatePackageDto,
  CreateStudentDto,
  CreateTrainingClassDto,
  EnrollStudentsDto,
  GenerateStatementsDto,
  MarkStatementPaidDto,
  OpenSessionDto,
  RecordTuitionPaymentDetailsDto,
  PRIVATE_PACKAGE_QUOTAS,
  ReviewLeaveRequestDto,
  SaveSessionAttendanceDto,
  TrainingSchedulePreviewDto,
  UpdateCoachDto,
  UpdateClassSessionScheduleDto,
  UpdateEnrollmentDto,
  UpdatePackageDto,
  UpdateStudentDto,
  UpdateTrainingClassDto,
} from './dto/training.dto'

const DEFAULT_KID_MONTHLY_SESSION_PRICE = 120000
const DEFAULT_MONTHLY_SESSION_PRICE = 150000
const DEFAULT_EXTRA_SESSION_FEE = 150000
const DEFAULT_PRIVATE_SESSION_PRICE = 300000
const cancelledSessionSelect = { sessionDate: true, originalSessionDate: true } as const
const makeupOriginSelect = { select: cancelledSessionSelect } as const

function registrationDate(session?: {
  originalSessionDate?: Date | null
  makeupForSession?: { originalSessionDate: Date | null; sessionDate: Date } | null
} | null) {
  return session?.makeupForSession?.originalSessionDate ?? session?.makeupForSession?.sessionDate ?? session?.originalSessionDate
}

function serializeWeekdayHours(slots: WeekdayHours[] = []) {
  return slots.map(({ weekday, timeStart, timeEnd, courtId, coachIds }) => ({
    weekday, timeStart, timeEnd, ...(courtId != null && { courtId }),
    ...(coachIds?.length && { coachIds: [...new Set(coachIds)] }),
  }))
}

function assertWeekdayCoachRoster(slots: WeekdayHours[] | undefined, roster: string[]) {
  if (slots?.some(({ coachIds }) => coachIds?.some((id) => !roster.includes(id)))) {
    throw new BadRequestException('Huấn luyện viên theo ngày phải thuộc danh sách HLV của lớp')
  }
}

function trainingCoachNames(cls: {
  coachId: string
  coach: { fullName: string }
  classCoaches?: { coachId: string; coach: { fullName: string } }[]
}, ids: string[]) {
  return ids.map((id) => id === cls.coachId ? cls.coach.fullName :
    cls.classCoaches?.find((link) => link.coachId === id)?.coach?.fullName).filter(Boolean).join(', ')
}

const cancelledSessionsIn = (gte: Date, lt: Date): Prisma.ClassSessionWhereInput => ({
  overridesRecurring: true,
  status: 'cancelled',
  makeupForSessionId: null,
  OR: [{ sessionDate: { gte, lt } }, { originalSessionDate: { gte, lt } }],
})

const billingEnrollmentSelect = (gte: Date, lt: Date) => ({
  classId: true, registeredWeekdays: true, startDate: true, joinedAt: true, leftAt: true, isActive: true,
  class: { select: { name: true, weekdays: true, sessions: { where: cancelledSessionsIn(gte, lt), select: cancelledSessionSelect } } },
} as const satisfies Prisma.ClassEnrollmentSelect)
const billingAttendanceSelect = {
  id: true, status: true, isExtra: true, isMakeup: true, extraFeePaid: true, amount: true,
} as const satisfies Prisma.AttendanceSelect
const billingInvoiceSelect = {
  id: true, code: true, status: true, totalSnapshot: true,
} as const satisfies Prisma.InvoiceSelect
const billingPackageSelect = { name: true, audience: true } as const

@Injectable()
export class TrainingService {
  constructor(private readonly prisma: PrismaService) { }

  private toNumber(val: any): number {
    if (val == null) return 0
    return Number(val)
  }

  private getVietnamNow(): { dateStr: string; dow: number; minutes: number } {
    const { dateToken, minutes } = getBusinessNowParts()
    return { dateStr: dateToken, dow: this.parseDateOnly(dateToken).getUTCDay(), minutes }
  }

  private todayDateString(): string {
    return this.getVietnamNow().dateStr
  }

  private currentMonthString(): string {
    return this.todayDateString().slice(0, 7)
  }

  private parseDateOnly(dateStr: string): Date {
    return new Date(`${dateStr.slice(0, 10)}T00:00:00.000Z`)
  }

  private toDateString(dateVal: Date | string | null | undefined): string {
    if (!dateVal) return this.todayDateString()
    if (typeof dateVal === 'string') return dateVal.slice(0, 10)
    return dateVal.toISOString().slice(0, 10)
  }

  private parseHhMmToMinutes(hhmm: string): number {
    const [h = 0, m = 0] = String(hhmm || '00:00')
      .split(':')
      .map((x) => parseInt(x, 10))
    return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0)
  }

  /**
   * Kiểm tra xem HLV đã đến giờ được mở sổ điểm danh hay chưa:
   * - Ngày tương lai (`sessionDateStr > todayStr`): chưa đến ngày học -> khóa mở sổ.
   * - Ngày hôm nay (`sessionDateStr === todayStr`) nhưng `nowMinutes < startMinutes`: chưa đến giờ học -> khóa mở sổ.
   * - Đúng từ `timeStart` trở đi (hoặc xem buổi quá khứ): cho phép mở.
   * - Admin luôn có quyền truy cập quản trị.
   */
  public evaluateSessionTimeGate(
    sessionDateStr: string,
    timeStart: string,
    timeEnd: string,
    userRole?: string,
  ): {
    canOpen: boolean
    isBeforeClassTime: boolean
    hasEndedTime: boolean
    lockReason: string | null
    opensAtLabel: string
  } {
    const vn = this.getVietnamNow()
    const startMin = this.parseHhMmToMinutes(timeStart)
    const endMin = this.parseHhMmToMinutes(timeEnd)
    const opensAtLabel = `${timeStart} ngày ${sessionDateStr}`

    const isFutureDay = sessionDateStr > vn.dateStr
    const isBeforeStartToday = sessionDateStr === vn.dateStr && vn.minutes < startMin
    const isBeforeClassTime = isFutureDay || isBeforeStartToday
    const hasEndedTime =
      sessionDateStr < vn.dateStr || (sessionDateStr === vn.dateStr && vn.minutes >= endMin)

    if (userRole !== 'admin' && isBeforeClassTime) {
      const lockReason = isFutureDay
        ? `Chưa đến ngày học (${sessionDateStr}). Chỉ được mở sổ điểm danh khi đến đúng giờ vào lớp (${timeStart}).`
        : `Chưa đến giờ vào lớp (${timeStart} hôm nay). Sổ điểm danh chỉ mở khi đến giờ học.`
      return {
        canOpen: false,
        isBeforeClassTime: true,
        hasEndedTime: false,
        lockReason,
        opensAtLabel,
      }
    }

    return {
      canOpen: true,
      isBeforeClassTime,
      hasEndedTime,
      lockReason: null,
      opensAtLabel,
    }
  }

  private normalizeAttendanceStatus(status: string): 'present' | 'late' | 'absent' {
    if (status === 'present') return 'present'
    if (status === 'late') return 'late'
    return 'absent'
  }

  private monthDateRange(month: string): {
    year: number
    monthNum: number
    start: Date
    endExclusive: Date
    startStr: string
    endStr: string
    daysInMonth: number
  } {
    const [y, m] = String(month || '').split('-').map(Number)
    if (!y || !m || m < 1 || m > 12) {
      throw new BadRequestException('Tháng không hợp lệ (YYYY-MM)')
    }
    const start = new Date(Date.UTC(y, m - 1, 1))
    const endExclusive = new Date(Date.UTC(y, m, 1))
    const lastDay = new Date(Date.UTC(y, m, 0))
    const daysInMonth = lastDay.getUTCDate()
    const mm = String(m).padStart(2, '0')
    return {
      year: y,
      monthNum: m,
      start,
      endExclusive,
      startStr: `${y}-${mm}-01`,
      endStr: `${y}-${mm}-${String(daysInMonth).padStart(2, '0')}`,
      daysInMonth,
    }
  }

  private normalizeWeekdays(days: any): number[] {
    if (!Array.isArray(days)) return []
    const valid = Array.from(
      new Set(
        days
          .map((d) => Number(d))
          .filter((d) => Number.isInteger(d) && d >= 0 && d <= 6),
      ),
    )
    const order = [1, 2, 3, 4, 5, 6, 0]
    return valid.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  }

  public computeScheduledDatesForMonth(
    month: string,
    enrollments: Array<{
      classId: number
      className?: string
      classWeekdays?: any
      registeredWeekdays?: any
      startDate?: Date | string | null
      joinedAt?: Date | string | null
      leftAt?: Date | string | null
      isActive?: boolean
      cancelledDates?: string[]
    }>,
    profileStartDate?: Date | string | null,
  ): {
    scheduledDates: string[]
    scheduledSessions: number
    midMonthApplied: boolean
    effectiveStartDate: string | null
    breakdownByClass: Array<{
      classId: number
      className: string
      registeredWeekdays: number[]
      makeupWeekdays: number[]
      effectiveStart: string
      dates: string[]
    }>
  } {
    const range = this.monthDateRange(month)
    const profileStartStr = profileStartDate ? this.toDateString(profileStartDate) : range.startStr
    const allSlots = new Set<string>()
    const breakdownByClass: Array<{
      classId: number
      className: string
      registeredWeekdays: number[]
      makeupWeekdays: number[]
      effectiveStart: string
      dates: string[]
    }> = []
    let earliestEffectiveStart: string | null = null
    let midMonthApplied = false

    for (const e of enrollments) {
      const classDays = this.normalizeWeekdays(e.classWeekdays)
      const regDaysRaw = this.normalizeWeekdays(e.registeredWeekdays)
      const regDays = regDaysRaw.length > 0 ? regDaysRaw : classDays
      if (regDays.length === 0) continue

      const enrollStartStr = e.startDate
        ? this.toDateString(e.startDate)
        : e.joinedAt
          ? this.toDateString(e.joinedAt)
          : profileStartStr
      const candidateStart =
        enrollStartStr > profileStartStr ? enrollStartStr : profileStartStr
      const effectiveStart =
        candidateStart > range.startStr ? candidateStart : range.startStr
      const leftStr = e.leftAt ? this.toDateString(e.leftAt) : null
      const effectiveEnd =
        leftStr && leftStr < range.endStr ? leftStr : range.endStr

      if (
        effectiveStart > range.endStr ||
        effectiveEnd < range.startStr ||
        effectiveStart > effectiveEnd
      ) {
        continue
      }
      if (!e.isActive && !e.leftAt) continue

      if (effectiveStart > range.startStr) {
        midMonthApplied = true
      }
      if (!earliestEffectiveStart || effectiveStart < earliestEffectiveStart) {
        earliestEffectiveStart = effectiveStart
      }

      const classDates: string[] = []
      const cancelledDates = new Set(e.cancelledDates)
      const mm = String(range.monthNum).padStart(2, '0')
      for (let day = 1; day <= range.daysInMonth; day++) {
        const dd = String(day).padStart(2, '0')
        const dateStr = `${range.year}-${mm}-${dd}`
        if (dateStr < effectiveStart || dateStr > effectiveEnd || cancelledDates.has(dateStr)) continue
        const dt = new Date(Date.UTC(range.year, range.monthNum - 1, day))
        if (regDays.includes(dt.getUTCDay())) {
          classDates.push(dateStr)
          allSlots.add(`${e.classId}:${dateStr}`)
        }
      }

      const makeupDays = classDays.filter((d) => !regDays.includes(d))
      breakdownByClass.push({
        classId: e.classId,
        className: e.className || `Lớp #${e.classId}`,
        registeredWeekdays: regDays,
        makeupWeekdays: makeupDays,
        effectiveStart,
        dates: classDates,
      })
    }

    const scheduledDates = Array.from(allSlots)
      .map((k) => k.split(':')[1])
      .sort()

    return {
      scheduledDates,
      scheduledSessions: allSlots.size,
      midMonthApplied,
      effectiveStartDate: earliestEffectiveStart,
      breakdownByClass,
    }
  }

  /**
   * Tính sĩ số dự kiến của lớp `cls` trong ngày `dateStr`:
   * - `scheduledHeadcount`: tổng học viên có lịch đăng ký cố định rơi vào thứ đó (và đã bắt đầu học).
   * - `approvedLeaveCount`: số học viên thuộc danh sách trên có Phiếu xin nghỉ đã duyệt (`approved`).
   * - `effectiveHeadcount`: `max(0, scheduledHeadcount - approvedLeaveCount)` -> trừ trực tiếp vào sĩ số buổi học!
   */
  private computeClassHeadcountForDate(
    cls: {
      classType?: string
      weekdays: any
      enrollments: Array<{
        studentId: string
        isActive?: boolean
        registeredWeekdays?: any
        startDate?: Date | string | null
        joinedAt?: Date | string | null
      }>
    },
    dateStr: string,
    approvedLeaveStudentIds: Set<string>,
    originalDate?: Date | null,
  ) {
    const dt = originalDate ?? this.parseDateOnly(dateStr)
    const dow = dt.getUTCDay()
    const classDays = this.normalizeWeekdays(cls.weekdays)
    const classType = cls.classType || 'monthly'

    const scheduledStudentIds: string[] = []
    for (const e of cls.enrollments || []) {
      if (e.isActive === false) continue
      const startStr = this.toDateString(e.startDate ?? e.joinedAt)
      if (dateStr < startStr) continue

      const regRaw = this.normalizeWeekdays(e.registeredWeekdays)
      const regDays = regRaw.length > 0 ? regRaw : classDays
      if (classType === 'private' || regDays.includes(dow)) {
        scheduledStudentIds.push(e.studentId)
      }
    }

    const scheduledHeadcount = scheduledStudentIds.length
    const approvedLeaveCount = scheduledStudentIds.filter((id) =>
      approvedLeaveStudentIds.has(id),
    ).length
    const effectiveHeadcount = Math.max(0, scheduledHeadcount - approvedLeaveCount)

    return {
      scheduledStudentIds,
      scheduledHeadcount,
      approvedLeaveCount,
      effectiveHeadcount,
    }
  }

  private generateTempPassword(prefix = 'Hv'): string {
    const digits = Math.floor(1000 + Math.random() * 9000)
    return `${prefix}@${digits}`
  }

  private gaChienTrack(
    mode: TrainingMode, audience: PackageAudience, groupType?: TrainingGroupType | null,
    requested?: boolean, previous = false,
  ) {
    const eligible = mode === 'monthly' && audience === 'kid' && !groupType
    if (requested && !eligible) {
      throw new BadRequestException('Lớp Gà Chiến áp dụng cho học viên nhỏ tuổi học theo tháng')
    }
    return eligible && (requested ?? previous)
  }

  private studentCategory(mode: TrainingMode, audience: PackageAudience, groupType?: TrainingGroupType | null, isGaChien = false) {
    if (groupType) return 'NHOM'
    if (mode === 'private') return 'RIENG'
    if (isGaChien) return 'GA'
    return audience === 'kid' ? 'NHI' : 'LON'
  }

  private async requireTrainingBranch(branchId?: number | null, db: Prisma.TransactionClient = this.prisma) {
    const branch = branchId && await db.branch.findUnique({ where: { id: branchId } })
    if (!branch || !branch.isActive || !branch.code) {
      throw new BadRequestException('Vui lòng chọn cơ sở đào tạo đang hoạt động và có mã cơ sở')
    }
    return { id: branch.id, code: branch.code }
  }

  private async requireClassCourt(db: Prisma.TransactionClient, branchId: number, courtId?: number | null) {
    await this.requireTrainingBranch(branchId, db)
    const court = courtId && await db.court.findUnique({ where: { id: courtId, archivedAt: null } })
    if (!court || court.branchId !== branchId) {
      throw new BadRequestException('Vui lòng chọn sân tập thuộc cơ sở đã chọn')
    }
    return court
  }

  private async weekdayCourtNames(classes: TrainingClass[], db: Prisma.TransactionClient = this.prisma) {
    const ids = [...new Set(classes.flatMap(weekdayCourtIds))]
    if (!ids.length) return new Map<number, string>()
    const courts = await db.court.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } })
    return new Map(courts.map(({ id, name }) => [id, name]))
  }

  private async generateStudentCode(
    tx: Prisma.TransactionClient,
    branch: { id: number; code: string },
    category: string,
  ): Promise<string> {
    const key = { branchId: branch.id, category }
    while (true) {
      const { lastNumber } = await tx.studentCodeSequence.upsert({
        where: { branchId_category: key },
        create: { ...key, lastNumber: 1 },
        update: { lastNumber: { increment: 1 } },
      })
      const code = `${branch.code}-${category}-${String(lastNumber).padStart(4, '0')}`
      const [profile, account] = await Promise.all([
        tx.studentProfile.findUnique({ where: { studentCode: code }, select: { userId: true } }),
        tx.user.findUnique({ where: { username: code }, select: { id: true } }),
      ])
      if (!profile && !account) return code
    }
  }

  private async generateInvoiceCode(tx: any): Promise<string> {
    const datePart = this.todayDateString().replace(/-/g, '')
    for (let attempt = 0; attempt < 15; attempt++) {
      const rand = String(Math.floor(1000 + Math.random() * 9000))
      const code = `HP-${datePart}-${rand}`
      const exists = await tx.invoice.findUnique({ where: { code }, select: { id: true } })
      if (!exists) return code
    }
    return `HP-${datePart}-${String(Date.now()).slice(-4)}`
  }

  private modeLabelVi(
    mode: 'monthly' | 'private',
    audience: 'kid' | 'adult',
    quota?: number | null,
    groupType?: TrainingGroupType | null,
    isGaChien = false,
  ) {
    const groupLabel = groupType ? (groupType === 'family' ? 'Nhóm gia đình' : 'Nhóm bạn bè') : ''
    if (mode === 'private') {
      return ['Lớp kèm riêng', groupLabel, quota ? `Gói ${quota} buổi` : ''].filter(Boolean).join(' · ')
    }
    if (groupLabel) return groupLabel
    if (isGaChien) return 'Lớp Gà Chiến · Học theo tháng'
    return audience === 'kid' ? 'Lớp Nhí · Học theo tháng' : 'Lớp Lớn · Học theo tháng'
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 1. LEGACY PACKAGES
  // ═══════════════════════════════════════════════════════════════════════════

  async listPackages(includeInactive = false) {
    const packages = await this.prisma.trainingPackage.findMany({
      where: { deletedAt: null, ...(includeInactive ? {} : { isActive: true }) },
      include: {
        _count: { select: { students: true, classes: true } },
      },
      orderBy: [{ audience: 'asc' }, { id: 'asc' }],
    })
    return packages.map((p) => ({
      id: p.id,
      code: p.code,
      name: p.name,
      audience: p.audience,
      description: p.description,
      pricePerSession: this.toNumber(p.pricePerSession),
      totalSessions: p.totalSessions,
      isTrial: p.isTrial,
      isActive: p.isActive,
      studentsCount: p._count.students,
      classesCount: p._count.classes,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
    }))
  }

  async createPackage(dto: CreatePackageDto, adminUserId: string) {
    const code = dto.code.trim().toUpperCase()
    const exists = await this.prisma.trainingPackage.findUnique({ where: { code } })
    if (exists) throw new ConflictException(`Mã gói "${code}" đã tồn tại`)

    return this.prisma.$transaction(async (tx) => {
      const pkg = await tx.trainingPackage.create({
        data: {
          code,
          name: dto.name.trim(),
          audience: dto.audience,
          description: dto.description?.trim() || null,
          pricePerSession: dto.pricePerSession,
          totalSessions: dto.totalSessions ?? null,
          isTrial: dto.isTrial ?? false,
          isActive: dto.isActive ?? true,
        },
      })

      await tx.packagePriceHistory.create({
        data: {
          packageId: pkg.id,
          oldPrice: dto.pricePerSession,
          newPrice: dto.pricePerSession,
          note: 'Khởi tạo gói học',
          changedById: adminUserId,
        },
      })

      return {
        ...pkg,
        pricePerSession: this.toNumber(pkg.pricePerSession),
      }
    })
  }

  async updatePackage(id: number, dto: UpdatePackageDto, adminUserId: string) {
    const existing = await this.prisma.trainingPackage.findUnique({ where: { id } })
    if (!existing || existing.deletedAt) throw new NotFoundException('Không tìm thấy gói học')

    const oldPrice = this.toNumber(existing.pricePerSession)
    const newPrice = dto.pricePerSession !== undefined ? Number(dto.pricePerSession) : oldPrice
    const priceChanged = dto.pricePerSession !== undefined && newPrice !== oldPrice

    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.trainingPackage.update({
        where: { id },
        data: {
          ...(dto.name !== undefined && { name: dto.name.trim() }),
          ...(dto.audience !== undefined && { audience: dto.audience }),
          ...(dto.description !== undefined && { description: dto.description?.trim() || null }),
          ...(dto.pricePerSession !== undefined && { pricePerSession: newPrice }),
          ...(dto.isActive !== undefined && { isActive: dto.isActive }),
          ...(dto.totalSessions !== undefined && { totalSessions: dto.totalSessions }),
          ...(dto.isTrial !== undefined && { isTrial: dto.isTrial }),
        },
      })

      if (priceChanged) {
        await tx.packagePriceHistory.create({
          data: {
            packageId: id,
            oldPrice,
            newPrice,
            note: dto.priceChangeNote?.trim() || 'Cập nhật đơn giá niêm yết',
            changedById: adminUserId,
          },
        })
      }

      return {
        ...updated,
        pricePerSession: this.toNumber(updated.pricePerSession),
        priceChanged,
      }
    })
  }

  async deletePackage(id: number) {
    const existing = await this.prisma.trainingPackage.findUnique({ where: { id } })
    if (!existing || existing.deletedAt) throw new NotFoundException('Không tìm thấy gói học')
    await this.prisma.trainingPackage.update({
      where: { id },
      data: { deletedAt: new Date(), isActive: false },
    })
    return { success: true }
  }

  async getPackagePriceHistory(packageId: number) {
    const pkg = await this.prisma.trainingPackage.findUnique({ where: { id: packageId } })
    if (!pkg) throw new NotFoundException('Không tìm thấy gói học')

    const history = await this.prisma.packagePriceHistory.findMany({
      where: { packageId },
      include: {
        changedBy: { select: { id: true, username: true, fullName: true } },
      },
      orderBy: { changedAt: 'desc' },
    })

    return history.map((h) => ({
      id: h.id,
      packageId: h.packageId,
      oldPrice: this.toNumber(h.oldPrice),
      newPrice: this.toNumber(h.newPrice),
      note: h.note,
      changedAt: h.changedAt,
      changedBy: h.changedBy,
    }))
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 2. STUDENTS
  // ═══════════════════════════════════════════════════════════════════════════

  private mapStudentSummary(s: any, hidePricing = false) {
    const rawPhone = s.user?.phone || ''
    const displayPhone = s.guardianPhone || (rawPhone.startsWith('HV') ? '' : rawPhone)
    const trainingMode: 'monthly' | 'private' = s.trainingMode || 'monthly'
    const audience: 'kid' | 'adult' = s.audience || s.package?.audience || 'kid'
    const pendingMakeups = (s.attendances || []).filter(
      (a: any) => a.needsMakeup && !a.isReserved && !a.madeUpBy,
    )
    const activeEnrollments = (s.enrollments || []).filter((e: any) => e.isActive)
    const displayEnrollments =
      activeEnrollments.length > 0 ? activeEnrollments : s.enrollments || []
    const currentMonth = this.currentMonthString()
    const currentMonthSchedule =
      trainingMode === 'monthly' && s.status === 'active'
        ? this.computeScheduledDatesForMonth(
          currentMonth,
          activeEnrollments.map((e: any) => ({
            classId: e.class.id,
            className: e.class.name,
            classWeekdays: e.class.weekdays,
            registeredWeekdays: e.registeredWeekdays,
            startDate: e.startDate,
            joinedAt: e.joinedAt,
            leftAt: e.leftAt,
            isActive: e.isActive,
            cancelledDates: this.cancelledBillingDates(e.class.sessions),
          })),
          s.startDate,
        )
        : null

    const quota = trainingMode === 'private' ? (s.packageTotalSessions ?? 10) : null

    return {
      userId: s.userId,
      studentCode: s.studentCode,
      branchId: s.branchId ?? null,
      groupType: s.groupType ?? null,
      username: s.user?.username ?? s.studentCode,
      fullName: s.user?.fullName ?? '',
      avatarUrl: s.user?.avatar?.id ? `/auth/avatars/${s.user.avatar.id}` : null,
      email: s.user?.email ?? '',
      phone: displayPhone,
      gender: s.user?.gender ?? null,
      dateOfBirth: s.user?.dateOfBirth
        ? new Date(s.user.dateOfBirth).toISOString().slice(0, 10)
        : null,
      trainingMode,
      audience,
      isGaChien: Boolean(s.isGaChien),
      programLabel: this.modeLabelVi(trainingMode, audience, quota, s.groupType, s.isGaChien),
      packageId: s.packageId ?? null,
      package: s.package
        ? {
          id: s.package.id,
          code: s.package.code,
          name: s.package.name,
          audience: s.package.audience,
          currentPricePerSession: hidePricing ? 0 : this.toNumber(s.package.pricePerSession),
          totalSessions: s.package.totalSessions ?? null,
          isTrial: s.package.isTrial ?? false,
        }
        : null,
      lockedPricePerSession: hidePricing ? 0 : this.toNumber(s.lockedPricePerSession),
      priceLockedAt: s.priceLockedAt,
      startDate: this.toDateString(s.startDate ?? s.createdAt),
      reservedCredits: s.reservedCredits ?? 0,
      tuitionCredit: hidePricing ? 0 : this.toNumber(s.tuitionCredit),
      packageTotalSessions: quota,
      priorAttendedSessions: s.priorAttendedSessions ?? 0,
      packageStartedAt: s.packageStartedAt ?? s.priceLockedAt ?? s.createdAt,
      guardianName: s.guardianName,
      guardianPhone: s.guardianPhone,
      note: s.note,
      status: s.status,
      classes: displayEnrollments.map((e: any) => {
        const classDays = this.normalizeWeekdays(e.class.weekdays)
        const regRaw = this.normalizeWeekdays(e.registeredWeekdays)
        const registeredWeekdays = regRaw.length > 0 ? regRaw : classDays
        const makeupWeekdays = classDays.filter((d) => !registeredWeekdays.includes(d))
        return {
          id: e.class.id,
          code: e.class.code,
          name: e.class.name,
          classType: e.class.classType || 'monthly',
          groupType: e.class.groupType ?? null,
          audience: e.class.audience || audience,
          isGaChien: Boolean(e.class.isGaChien),
          weekdays: classDays,
          registeredWeekdays,
          makeupWeekdays,
          startDate: this.toDateString(e.startDate ?? e.joinedAt),
          timeStart: e.class.timeStart,
          timeEnd: e.class.timeEnd,
          weekdayHours: e.class.weekdayHours ?? [],
          extraSessionFee: hidePricing
            ? 0
            : this.toNumber(e.class.extraSessionFee || DEFAULT_EXTRA_SESSION_FEE),
          coachName: e.class.coach?.fullName ?? '',
        }
      }),
      currentMonthSchedule: currentMonthSchedule
        ? {
          month: currentMonth,
          scheduledSessions: currentMonthSchedule.scheduledSessions,
          scheduledDates: currentMonthSchedule.scheduledDates,
          midMonthApplied: currentMonthSchedule.midMonthApplied,
          effectiveStartDate: currentMonthSchedule.effectiveStartDate,
          estimatedMonthlyTuition: hidePricing
            ? 0
            : currentMonthSchedule.scheduledSessions * this.toNumber(s.lockedPricePerSession),
        }
        : null,
      pendingMakeupsCount: pendingMakeups.length,
      monthlyTuition: hidePricing
        ? []
        : (s.statements || [])
          .filter((st: any) => st.status !== 'cancelled' && this.toNumber(st.totalAmount) > 0)
          .map((st: any) => ({
            id: st.id,
            periodMonth: st.periodMonth,
            scheduledSessions: st.scheduledSessions,
            baseTuitionAmount: this.toNumber(st.baseTuitionAmount),
            totalAmount: this.toNumber(st.totalAmount),
            status: st.status === 'paid' ? ('paid' as const) : ('unpaid' as const),
            paymentMethod: st.paymentMethod ?? null,
          })),
      createdAt: s.createdAt,
    }
  }

  private async getStudentProgress(profile: any) {
    const trainingMode: 'monthly' | 'private' = profile.trainingMode || 'monthly'
    const totalSessions: number | null =
      trainingMode === 'private' ? (profile.packageTotalSessions ?? 10) : null
    const startedAt = new Date(profile.packageStartedAt ?? profile.priceLockedAt ?? profile.createdAt)
    const startedDay = this.parseDateOnly(getBusinessNowParts(startedAt).dateToken)
    const today = this.parseDateOnly(this.todayDateString())

    const [recordedAttendedSessions, allTimeAttended, pendingMakeupsCount, reservedSessionsCount] =
      await Promise.all([
        this.prisma.attendance.count({
          where: {
            studentId: profile.userId,
            status: { in: ['present', 'late'] },
            isExtra: false,
            session: {
              sessionDate: { gte: startedDay, lte: today },
              status: { not: 'cancelled' },
            },
          },
        }),
        this.prisma.attendance.count({
          where: {
            studentId: profile.userId,
            status: { in: ['present', 'late'] },
            session: { status: { not: 'cancelled' }, sessionDate: { lte: today } },
          },
        }),
        this.prisma.attendance.count({
          where: {
            studentId: profile.userId,
            needsMakeup: true,
            isReserved: false,
            madeUpBy: null,
            session: { status: { not: 'cancelled' }, sessionDate: { lte: today } },
          },
        }),
        this.prisma.attendance.count({
          where: {
            studentId: profile.userId,
            isReserved: true,
            session: { status: { not: 'cancelled' } },
          },
        }),
      ])

    const priorAttendedSessions = profile.priorAttendedSessions ?? 0
    const attendedSessions = recordedAttendedSessions + priorAttendedSessions
    return {
      trainingMode,
      totalSessions,
      attendedSessions,
      priorAttendedSessions,
      recordedAttendedSessions,
      remainingSessions: totalSessions === null ? null : Math.max(0, totalSessions - attendedSessions),
      extraSessions: totalSessions === null ? 0 : Math.max(0, attendedSessions - totalSessions),
      percentComplete:
        totalSessions === null
          ? null
          : Math.min(100, Math.round((attendedSessions / totalSessions) * 100)),
      allTimeAttended,
      pendingMakeupsCount,
      reservedCredits: profile.reservedCredits ?? reservedSessionsCount,
    }
  }

  async getTrainingPeriods() {
    const [stmtRows, earliestStudent] = await Promise.all([
      this.prisma.tuitionStatement.findMany({
        where: { status: { not: 'cancelled' } },
        select: { periodMonth: true },
        distinct: ['periodMonth'],
        orderBy: { periodMonth: 'asc' },
      }),
      this.prisma.studentProfile.findFirst({
        select: { startDate: true },
        orderBy: { startDate: 'asc' },
      }),
    ])
    const currentMonth = this.currentMonthString()
    const currentYear = Number(currentMonth.slice(0, 4))
    const periods = stmtRows.map((r) => r.periodMonth).filter((m) => /^\d{4}-\d{2}$/.test(m))
    const periodYears = periods.map((m) => Number(m.slice(0, 4)))
    const studentMinYear = earliestStudent?.startDate
      ? earliestStudent.startDate.getUTCFullYear()
      : currentYear
    const minYear = Math.min(currentYear, studentMinYear, ...(periodYears.length ? periodYears : [currentYear]))
    const maxYear = Math.max(currentYear, ...(periodYears.length ? periodYears : [currentYear]))
    const years: number[] = []
    for (let y = minYear; y <= maxYear; y++) years.push(y)
    const latestPeriod = periods.length > 0 ? periods[periods.length - 1] : currentMonth
    return { periods, years, latestPeriod, currentMonth }
  }

  async listStudents(
    filters: {
      trainingMode?: 'monthly' | 'private'
      audience?: 'kid' | 'adult'
      isGaChien?: boolean
      packageId?: number
      classId?: number
      branchId?: number
      status?: string
      periodMonth?: string
      periodYear?: string
      tuitionStatus?: 'paid' | 'unpaid'
      search?: string
    },
    viewer?: any,
  ) {
    const where: any = {}
    if (filters.trainingMode) where.trainingMode = filters.trainingMode
    if (filters.audience) where.audience = filters.audience
    if (filters.isGaChien !== undefined) {
      where.isGaChien = filters.isGaChien
      where.groupType = null
    }
    if (filters.packageId) where.packageId = Number(filters.packageId)
    if (filters.status) where.status = filters.status
    if (filters.classId) {
      where.enrollments = {
        some: {
          classId: Number(filters.classId),
          ...(filters.status || filters.periodMonth ? {} : { isActive: true }),
        },
      }
    }
    if (filters.branchId) where.branchId = filters.branchId
    const andFilters: Prisma.StudentProfileWhereInput[] = []
    const currentMonth = this.currentMonthString()
    const currentYear = Number(currentMonth.slice(0, 4))

    if (filters.periodMonth?.trim()) {
      const pm = filters.periodMonth.trim()
      const stmtMatch: Prisma.TuitionStatementWhereInput = {
        periodMonth: pm,
        ...(filters.tuitionStatus
          ? {
              totalAmount: { gt: 0 },
              status: filters.tuitionStatus === 'paid' ? 'paid' : 'issued',
            }
          : {
              status: { not: 'cancelled' },
            }),
      }
      if (!filters.tuitionStatus && /^\d{4}-\d{2}$/.test(pm) && pm >= currentMonth) {
        const { endExclusive } = this.monthDateRange(pm)
        andFilters.push({
          OR: [
            { statements: { some: stmtMatch } },
            { status: 'active', startDate: { lt: endExclusive } },
          ],
        })
      } else {
        andFilters.push({ statements: { some: stmtMatch } })
      }
    } else if (filters.periodYear?.trim() && /^\d{4}$/.test(filters.periodYear.trim())) {
      const yearNum = Number(filters.periodYear.trim())
      const yearPrefix = `${filters.periodYear.trim()}-`
      const stmtMatch: Prisma.TuitionStatementWhereInput = {
        periodMonth: { startsWith: yearPrefix },
        ...(filters.tuitionStatus
          ? {
              totalAmount: { gt: 0 },
              status: filters.tuitionStatus === 'paid' ? 'paid' : 'issued',
            }
          : {
              status: { not: 'cancelled' },
            }),
      }
      if (!filters.tuitionStatus && yearNum >= currentYear) {
        const nextYearStart = new Date(Date.UTC(yearNum + 1, 0, 1))
        andFilters.push({
          OR: [
            { statements: { some: stmtMatch } },
            { status: 'active', startDate: { lt: nextYearStart } },
          ],
        })
      } else {
        andFilters.push({ statements: { some: stmtMatch } })
      }
    } else if (filters.tuitionStatus) {
      andFilters.push({
        statements: {
          some: {
            totalAmount: { gt: 0 },
            status: filters.tuitionStatus === 'paid' ? 'paid' : 'issued',
          },
        },
      })
    }
    if (filters.search?.trim()) {
      const q = filters.search.trim()
      andFilters.push({
        OR: [
          { studentCode: { contains: q, mode: 'insensitive' } },
          { guardianName: { contains: q, mode: 'insensitive' } },
          { guardianPhone: { contains: q, mode: 'insensitive' } },
          { user: { fullName: { contains: q, mode: 'insensitive' } } },
          { user: { phone: { contains: q, mode: 'insensitive' } } },
        ],
      })
    }
    if (andFilters.length > 0) {
      where.AND = andFilters
    }

    const students = await this.prisma.studentProfile.findMany({
      where,
      include: {
        user: { include: { avatar: { select: { id: true } } } },
        package: true,
        enrollments: {
          include: {
            class: { include: { coach: { select: { fullName: true } } } },
          },
        },
        statements: {
          where: { status: { not: 'cancelled' }, totalAmount: { gt: 0 } },
          orderBy: { periodMonth: 'desc' },
        },
        attendances: {
          where: { needsMakeup: true, isReserved: false },
          include: { madeUpBy: { select: { id: true } } },
        },
      },
      orderBy: { studentCode: 'desc' },
    })

    const hidePricing = viewer?.role === 'coach'
    return students.map((s) => this.mapStudentSummary(s, hidePricing))
  }

  async getStudentDetail(studentId: string, viewer?: any) {
    const { start, endExclusive } = this.monthDateRange(this.currentMonthString())
    const profile = await this.prisma.studentProfile.findUnique({
      where: { userId: studentId },
      include: {
        user: { include: { avatar: { select: { id: true } } } },
        package: true,
        priceHistory: {
          include: { lockedBy: { select: { id: true, fullName: true, username: true } } },
          orderBy: { lockedAt: 'desc' },
        },
        enrollments: {
          include: {
            class: {
              include: {
                coach: { select: { id: true, fullName: true } },
                branch: { select: { id: true, name: true } },
                sessions: { where: cancelledSessionsIn(start, endExclusive), select: cancelledSessionSelect },
              },
            },
          },
          orderBy: { joinedAt: 'desc' },
        },
        attendances: {
          include: {
            session: { include: { class: { select: { id: true, code: true, name: true } } } },
            makeupFor: {
              include: { session: { include: { class: { select: { name: true } } } } },
            },
            madeUpBy: {
              include: { session: { include: { class: { select: { name: true } } } } },
            },
          },
          orderBy: { session: { sessionDate: 'desc' } },
          take: 80,
        },
        statements: {
          include: { invoice: true },
          orderBy: { periodMonth: 'desc' },
        },
      },
    })
    if (!profile) throw new NotFoundException('Không tìm thấy học viên')

    const hidePricing = viewer?.role === 'coach'
    const base = this.mapStudentSummary(profile, hidePricing)
    const progress = await this.getStudentProgress(profile)
    return {
      ...base,
      progress,
      priceHistory: hidePricing
        ? []
        : profile.priceHistory.map((ph) => ({
          id: ph.id,
          packageId: ph.packageId ?? null,
          lockedPrice: this.toNumber(ph.lockedPrice),
          packageTotalSessions: ph.packageTotalSessions ?? null,
          priorAttendedSessions: ph.priorAttendedSessions ?? 0,
          reason: ph.reason,
          lockedAt: ph.lockedAt,
          lockedBy: ph.lockedBy,
        })),
      attendances: profile.attendances.map((a) => ({
        id: a.id,
        sessionId: a.sessionId,
        sessionDate: a.session.sessionDate.toISOString().slice(0, 10),
        timeStart: a.session.timeStart,
        timeEnd: a.session.timeEnd,
        className: a.session.class.name,
        status: this.normalizeAttendanceStatus(a.status),
        isMakeup: a.isMakeup,
        needsMakeup: a.needsMakeup && !a.isReserved,
        isReserved: a.isReserved,
        isExtra: a.isExtra,
        extraFeePaid: a.extraFeePaid,
        isMadeUp: Boolean(a.madeUpBy),
        madeUpOnDate: a.madeUpBy?.session.sessionDate.toISOString().slice(0, 10) ?? null,
        makeupForDate: a.makeupFor?.session.sessionDate.toISOString().slice(0, 10) ?? null,
        chargeable: a.chargeable,
        unitPriceSnapshot: hidePricing ? 0 : this.toNumber(a.unitPriceSnapshot),
        amount: hidePricing ? 0 : this.toNumber(a.amount),
        statementId: a.statementId,
        note: a.note,
      })),
      statements: hidePricing ? [] : profile.statements.map((st) => this.mapStatement({ ...st, student: profile })),
    }
  }

  async createStudent(dto: CreateStudentDto, adminUserId: string) {
    let targetClass: any = null
    if (dto.classId) {
      targetClass = await this.prisma.trainingClass.findUnique({
        where: { id: dto.classId },
        include: { _count: { select: { enrollments: { where: { isActive: true } } } } },
      })
      if (!targetClass || !targetClass.isActive) {
        throw new BadRequestException('Lớp học không tồn tại hoặc đã ngừng hoạt động')
      }
    }

    let legacyPkg: any = null
    if (dto.packageId) {
      legacyPkg = await this.prisma.trainingPackage.findUnique({ where: { id: dto.packageId } })
      if (!legacyPkg || !legacyPkg.isActive) {
        throw new BadRequestException('Gói học không tồn tại hoặc đã ngừng hoạt động')
      }
    }

    const trainingMode: 'monthly' | 'private' =
      dto.trainingMode || targetClass?.classType || 'monthly'
    const audience: 'kid' | 'adult' =
      dto.audience || targetClass?.audience || legacyPkg?.audience || 'kid'
    const groupType = targetClass ? targetClass.groupType ?? null : dto.groupType ?? null
    const isGaChien = this.gaChienTrack(trainingMode, audience, groupType, dto.isGaChien, Boolean(targetClass?.isGaChien))
    const branch = await this.requireTrainingBranch(dto.branchId ?? targetClass?.branchId)

    if (targetClass && (
      branch.id !== targetClass.branchId ||
      (dto.groupType !== undefined && dto.groupType !== groupType) ||
      trainingMode !== targetClass.classType ||
      isGaChien !== Boolean(targetClass.isGaChien) ||
      (!groupType && trainingMode === 'monthly' && audience !== targetClass.audience)
    )) {
      throw new BadRequestException('Học viên và lớp phải cùng cơ sở và loại lớp')
    }

    let packageTotalSessions: number | null = null
    if (trainingMode === 'private') {
      const quota = dto.packageTotalSessions ?? 10
      if (!(PRIVATE_PACKAGE_QUOTAS as readonly number[]).includes(quota)) {
        throw new BadRequestException('Lớp riêng chỉ áp dụng các gói 5, 10, 15 hoặc 20 buổi')
      }
      packageTotalSessions = quota
    }

    let registeredWeekdays: number[] | null = null
    if (targetClass) {
      const classDays = this.normalizeWeekdays(targetClass.weekdays)
      if (trainingMode === 'monthly') {
        const chosen = this.normalizeWeekdays(dto.registeredWeekdays)
        if (chosen.length > 0) {
          const invalidDay = chosen.find((d) => !classDays.includes(d))
          if (invalidDay !== undefined) {
            throw new BadRequestException(
              'Lịch thứ đăng ký của học viên phải nằm trong lịch mở của lớp',
            )
          }
          registeredWeekdays = chosen
        } else {
          registeredWeekdays = classDays
        }
      } else {
        registeredWeekdays = this.normalizeWeekdays(dto.registeredWeekdays).length
          ? this.normalizeWeekdays(dto.registeredWeekdays)
          : classDays
      }
    }

    const defaultPrice = targetClass
      ? this.toNumber(targetClass.pricePerSession)
      : legacyPkg
        ? this.toNumber(legacyPkg.pricePerSession)
        : trainingMode === 'private'
          ? DEFAULT_PRIVATE_SESSION_PRICE
          : audience === 'kid'
            ? DEFAULT_KID_MONTHLY_SESSION_PRICE
            : DEFAULT_MONTHLY_SESSION_PRICE

    const lockedPrice = dto.lockedPricePerSession ?? defaultPrice
    const startDateStr = dto.startDate || this.todayDateString()
    const startDate = this.parseDateOnly(startDateStr)
    const plainPassword = dto.password?.trim() || this.generateTempPassword('Hv')
    const passwordHash = await bcrypt.hash(plainPassword, 10)

    const result = await this.prisma.$transaction(async (tx) => {
      const studentCode = await this.generateStudentCode(tx, branch,
        this.studentCategory(trainingMode, audience, groupType, isGaChien))

      const email =
        dto.email?.trim().toLowerCase() ||
        `${studentCode.toLowerCase()}@student.badmintonhub.local`

      const existingEmail = await tx.user.findUnique({ where: { email } })
      if (existingEmail) {
        throw new ConflictException(`Email "${email}" đã được sử dụng`)
      }

      const contactPhone = (dto.guardianPhone || dto.phone || '').trim()
      let uniqueUserPhone = `HV${randomBytes(6).toString('hex')}`
      if (dto.phone?.trim()) {
        const cleanPhone = dto.phone.trim().slice(0, 15)
        const phoneUsed = await tx.user.findUnique({ where: { phone: cleanPhone } })
        if (!phoneUsed) uniqueUserPhone = cleanPhone
      }

      const user = await tx.user.create({
        data: {
          username: studentCode,
          passwordHash,
          fullName: dto.fullName.trim(),
          email,
          phone: uniqueUserPhone,
          gender: (dto.gender as any) ?? null,
          dateOfBirth: dto.dateOfBirth ? new Date(dto.dateOfBirth) : null,
          role: 'student',
        },
      })

      const now = new Date()
      await tx.studentProfile.create({
        data: {
          userId: user.id,
          studentCode,
          branchId: branch.id,
          groupType,
          trainingMode,
          audience,
          isGaChien,
          packageId: legacyPkg?.id ?? null,
          lockedPricePerSession: lockedPrice,
          priceLockedAt: now,
          startDate,
          packageTotalSessions,
          packageStartedAt: trainingMode === 'private' ? startDate : now,
          priorAttendedSessions: dto.priorAttendedSessions ?? 0,
          guardianName: dto.guardianName?.trim() || null,
          guardianPhone: contactPhone ? contactPhone.slice(0, 15) : null,
          note: dto.note?.trim() || null,
          status: 'active',
        },
      })

      await tx.studentPriceHistory.create({
        data: {
          studentId: user.id,
          packageId: legacyPkg?.id ?? null,
          lockedPrice,
          packageTotalSessions,
          reason: 'account_created',
          priorAttendedSessions: dto.priorAttendedSessions ?? 0,
          lockedById: adminUserId,
        },
      })

      if (targetClass) {
        await tx.classEnrollment.create({
          data: {
            classId: targetClass.id,
            studentId: user.id,
            registeredWeekdays: registeredWeekdays ?? undefined,
            startDate,
            isActive: true,
          },
        })
      }

      return tx.studentProfile.findUnique({
        where: { userId: user.id },
        include: {
          user: true,
          package: true,
          enrollments: {
            where: { isActive: true },
            include: { class: { include: { coach: { select: { fullName: true } } } } },
          },
          attendances: true,
        },
      })
    })

    const programLabel = this.modeLabelVi(trainingMode, audience, packageTotalSessions, groupType, isGaChien)

    return {
      student: this.mapStudentSummary(result),
      issuedCredentials: {
        studentCode: result!.studentCode,
        username: result!.studentCode,
        groupType,
        password: plainPassword,
        trainingMode,
        audience,
        lockedPricePerSession: this.toNumber(result!.lockedPricePerSession),
        packageName: groupType || isGaChien ? programLabel : legacyPkg?.name ?? programLabel,
        packageTotalSessions,
        startDate: startDateStr,
        registeredWeekdays,
        isTrial: false,
      },
    }
  }

  async updateStudent(studentId: string, dto: UpdateStudentDto, adminUserId: string) {
    const profile = await this.prisma.studentProfile.findUnique({
      where: { userId: studentId },
      include: { user: true, package: true },
    })
    if (!profile) throw new NotFoundException('Không tìm thấy học viên')

    const nextMode: 'monthly' | 'private' =
      dto.trainingMode ?? (profile.trainingMode as any) ?? 'monthly'
    const nextAudience: 'kid' | 'adult' =
      dto.audience ?? (profile.audience as any) ?? 'kid'
    const nextGroupType = dto.groupType === undefined ? profile.groupType : dto.groupType
    const isGaChien = this.gaChienTrack(nextMode, nextAudience, nextGroupType, dto.isGaChien, profile.isGaChien)
    const nextBranchId = dto.branchId ?? profile.branchId
    const category = this.studentCategory(nextMode, nextAudience, nextGroupType, isGaChien)
    const needsCode = nextBranchId !== profile.branchId ||
      category !== this.studentCategory(profile.trainingMode, profile.audience, profile.groupType, profile.isGaChien)
    const branch = nextBranchId && (needsCode || dto.branchId !== undefined)
      ? await this.requireTrainingBranch(nextBranchId)
      : null
    if (nextBranchId && (needsCode || nextGroupType !== profile.groupType || nextMode !== profile.trainingMode)) {
      const enrollments = await this.prisma.classEnrollment.findMany({
        where: { studentId, isActive: true, class: { branch: { isActive: true } } },
        include: { class: true },
      })
      if (enrollments.some(({ class: cls }) => cls.branchId !== nextBranchId ||
        cls.classType !== nextMode || cls.groupType !== nextGroupType ||
        Boolean(cls.isGaChien) !== isGaChien ||
        (!nextGroupType && nextMode === 'monthly' && cls.audience !== nextAudience))) {
        throw new BadRequestException('Hãy rời lớp đang học trước khi đổi sang cơ sở hoặc loại lớp khác')
      }
    }
    const modeChanged = nextMode !== profile.trainingMode
    const renewingPrivate = dto.renewPrivateSessions !== undefined
    if (dto.packageStartedAt && nextMode !== 'private') {
      throw new BadRequestException('Ngày bắt đầu gói chỉ áp dụng cho lớp kèm riêng')
    }

    let nextTotal: number | null = profile.packageTotalSessions ?? null
    if (nextMode === 'monthly') {
      nextTotal = null
    } else {
      if (renewingPrivate) {
        nextTotal = dto.renewPrivateSessions!
      } else if (dto.packageTotalSessions !== undefined) {
        if (!(PRIVATE_PACKAGE_QUOTAS as readonly number[]).includes(Number(dto.packageTotalSessions))) {
          throw new BadRequestException('Lớp riêng chỉ áp dụng các gói 5, 10, 15 hoặc 20 buổi')
        }
        nextTotal = Number(dto.packageTotalSessions)
      } else if (nextTotal === null) {
        nextTotal = 10
      }
    }

    const nextPrice =
      dto.lockedPricePerSession !== undefined
        ? Number(dto.lockedPricePerSession)
        : this.toNumber(profile.lockedPricePerSession)
    const priceChanged = nextPrice !== this.toNumber(profile.lockedPricePerSession)
    const sessionsChanged = nextTotal !== profile.packageTotalSessions
    const nextPrior = renewingPrivate
      ? 0
      : (dto.priorAttendedSessions ?? profile.priorAttendedSessions ?? 0)
    const now = new Date()

    let passwordHash: string | undefined
    if (dto.newPassword?.trim()) {
      passwordHash = await bcrypt.hash(dto.newPassword.trim(), 10)
    }

    await this.prisma.$transaction(async (tx) => {
      const studentCode = needsCode && branch
        ? await this.generateStudentCode(tx, branch, category)
        : undefined
      if (
        dto.fullName !== undefined ||
        dto.email !== undefined ||
        dto.gender !== undefined ||
        dto.dateOfBirth !== undefined ||
        passwordHash
      ) {
        await tx.user.update({
          where: { id: studentId },
          data: {
            ...(dto.fullName !== undefined && { fullName: dto.fullName.trim() }),
            ...(dto.email !== undefined && { email: dto.email.trim().toLowerCase() }),
            ...(dto.gender !== undefined && { gender: dto.gender as any }),
            ...(dto.dateOfBirth !== undefined && {
              dateOfBirth: dto.dateOfBirth ? new Date(dto.dateOfBirth) : null,
            }),
            ...(passwordHash && { passwordHash }),
          },
        })
      }

      await tx.studentProfile.update({
        where: { userId: studentId },
        data: {
          trainingMode: nextMode,
          audience: nextAudience,
          isGaChien,
          groupType: nextGroupType,
          branchId: nextBranchId,
          studentCode,
          packageTotalSessions: nextTotal,
          priorAttendedSessions: nextPrior,
          lockedPricePerSession: nextPrice,
          ...(priceChanged && { priceLockedAt: now }),
          ...(dto.packageStartedAt
            ? { packageStartedAt: this.parseDateOnly(dto.packageStartedAt) }
            : (modeChanged || renewingPrivate) && { packageStartedAt: now }),
          ...(dto.startDate !== undefined && { startDate: this.parseDateOnly(dto.startDate) }),
          ...(dto.reservedCredits !== undefined && { reservedCredits: dto.reservedCredits }),
          ...(dto.guardianName !== undefined && {
            guardianName: dto.guardianName?.trim() || null,
          }),
          ...(dto.guardianPhone !== undefined && {
            guardianPhone: dto.guardianPhone?.trim().slice(0, 15) || null,
          }),
          ...(dto.note !== undefined && { note: dto.note?.trim() || null }),
          ...(dto.status !== undefined && { status: dto.status }),
        },
      })

      if (dto.status !== undefined && dto.status !== profile.status) {
        if (dto.status === 'left' || dto.status === 'paused') {
          await tx.classEnrollment.updateMany({
            where: { studentId, isActive: true },
            data: { isActive: false, leftAt: now },
          })
        } else if (dto.status === 'active') {
          await tx.classEnrollment.updateMany({
            where: { studentId },
            data: { isActive: true, leftAt: null },
          })
        }
      }

      if (priceChanged) {
        const unpaidStatements = await tx.tuitionStatement.findMany({
          where: { studentId, status: 'issued' },
          include: { invoice: true },
        })
        for (const st of unpaidStatements) {
          const billableBase = Math.max(0, st.scheduledSessions - st.reservedDeductedCount)
          const newBaseTuition = billableBase * nextPrice
          const newExtraAmount = st.extraSessionsCount * nextPrice
          const creditApplied = this.toNumber(st.tuitionCreditApplied)
          const newTotal = Math.max(0, newBaseTuition + newExtraAmount - creditApplied)
          await tx.tuitionStatement.update({
            where: { id: st.id },
            data: {
              unitPriceSnapshot: nextPrice,
              baseTuitionAmount: newBaseTuition,
              extraSessionsAmount: newExtraAmount,
              totalAmount: newTotal,
            },
          })
          if (st.invoice && st.invoice.status === 'unpaid') {
            await tx.invoice.update({
              where: { id: st.invoice.id },
              data: {
                subtotalSnapshot: newBaseTuition + newExtraAmount,
                totalSnapshot: newTotal,
              },
            })
          }
        }
      }

      if (priceChanged || sessionsChanged || modeChanged || renewingPrivate) {
        await tx.studentPriceHistory.create({
          data: {
            studentId,
            packageId: profile.packageId ?? null,
            lockedPrice: nextPrice,
            packageTotalSessions: nextTotal,
            priorAttendedSessions: nextPrior,
            reason: renewingPrivate
              ? `renew_private_${nextTotal}`
              : modeChanged
                ? `mode_${nextMode}`
                : 'admin_adjusted',
            lockedById: adminUserId,
          },
        })
      }
    })

    return this.getStudentDetail(studentId)
  }

  async deleteStudent(studentId: string, adminUserId: string) {
    const profile = await this.prisma.studentProfile.findUnique({
      where: { userId: studentId },
      include: { user: { select: { id: true, fullName: true } } },
    })
    if (!profile) throw new NotFoundException('Không tìm thấy học viên')

    await this.prisma.$transaction(async (tx) => {
      // Gỡ tham chiếu tự nối makeupForId trên các bản ghi điểm danh của học viên
      await tx.attendance.updateMany({
        where: {
          OR: [{ studentId }, { makeupFor: { studentId } }],
        },
        data: { makeupForId: null },
      })

      // Gỡ khóa ngoại từ hóa đơn (nếu có) sang bảng kê học phí của học viên
      await tx.invoice.updateMany({
        where: { tuitionStatement: { studentId } },
        data: { tuitionStatementId: null },
      })

      // Dọn các tham chiếu phụ trên User trước khi xóa tài khoản học viên
      await tx.attendance.updateMany({
        where: { updatedById: studentId },
        data: { updatedById: adminUserId },
      })
      await tx.studentPriceHistory.updateMany({
        where: { lockedById: studentId },
        data: { lockedById: adminUserId },
      })
      await tx.packagePriceHistory.updateMany({
        where: { changedById: studentId },
        data: { changedById: adminUserId },
      })
      await tx.classSession.updateMany({
        where: { takenById: studentId },
        data: { takenById: null },
      })
      await tx.studentLeaveRequest.updateMany({
        where: { reviewedById: studentId },
        data: { reviewedById: null },
      })
      await tx.studentLeaveRequest.updateMany({
        where: { cancelledById: studentId },
        data: { cancelledById: null },
      })
      await tx.booking.updateMany({
        where: { userId: studentId },
        data: { userId: null },
      })
      await tx.fixedSchedule.updateMany({
        where: { userId: studentId },
        data: { userId: null },
      })
      await tx.order.updateMany({
        where: { userId: studentId },
        data: { userId: null },
      })
      await tx.review.deleteMany({
        where: { userId: studentId },
      })

      await tx.user.delete({ where: { id: studentId } })
    })

    return {
      message: `Đã xóa học viên ${profile.studentCode} - ${profile.user.fullName}`,
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 3. COACHES & WEEKLY TIMETABLE (THỜI KHÓA BIỂU HLV)
  // ═══════════════════════════════════════════════════════════════════════════

  async listCoaches() {
    const coaches = await this.prisma.user.findMany({
      where: { role: 'coach' },
      include: {
        avatar: { select: { id: true } },
        coachedClasses: {
          select: {
            id: true,
            code: true,
            name: true,
            classType: true,
            audience: true,
            weekdays: true,
            weekdayHours: true,
            timeStart: true,
            timeEnd: true,
            isActive: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    })

    return coaches.map((c) => ({
      id: c.id,
      username: c.username,
      fullName: c.fullName,
      avatarUrl: c.avatar?.id ? `/auth/avatars/${c.avatar.id}` : null,
      email: c.email,
      phone: c.phone,
      gender: c.gender,
      classesCount: c.coachedClasses.length,
      classes: c.coachedClasses,
      createdAt: c.createdAt,
    }))
  }

  async createCoach(dto: CreateCoachDto) {
    const username = dto.username.trim()
    const phone = dto.phone.trim().slice(0, 15)
    const email =
      dto.email?.trim().toLowerCase() || `${username.toLowerCase()}@coach.badmintonhub.local`

    const existing = await this.prisma.user.findFirst({
      where: { OR: [{ username }, { email }, { phone }] },
    })
    if (existing) {
      if (existing.username === username) throw new ConflictException('Username HLV đã tồn tại')
      if (existing.email === email) throw new ConflictException('Email HLV đã tồn tại')
      throw new ConflictException('Số điện thoại HLV đã tồn tại')
    }

    const plainPassword = dto.password?.trim() || this.generateTempPassword('Hlv')
    const passwordHash = await bcrypt.hash(plainPassword, 10)

    const coach = await this.prisma.user.create({
      data: {
        username,
        passwordHash,
        fullName: dto.fullName.trim(),
        email,
        phone,
        gender: (dto.gender as any) ?? null,
        role: 'coach',
      },
    })

    return {
      coach: {
        id: coach.id,
        username: coach.username,
        fullName: coach.fullName,
        email: coach.email,
        phone: coach.phone,
        gender: coach.gender,
      },
      issuedCredentials: {
        username: coach.username,
        password: plainPassword,
      },
    }
  }

  async updateCoach(id: string, dto: UpdateCoachDto) {
    const coach = await this.prisma.user.findUnique({ where: { id } })
    if (!coach || coach.role !== 'coach') {
      throw new NotFoundException('Không tìm thấy huấn luyện viên')
    }

    let passwordHash: string | undefined
    if (dto.newPassword?.trim()) {
      passwordHash = await bcrypt.hash(dto.newPassword.trim(), 10)
    }

    const updated = await this.prisma.user.update({
      where: { id },
      data: {
        ...(dto.fullName !== undefined && { fullName: dto.fullName.trim() }),
        ...(dto.email !== undefined && { email: dto.email.trim().toLowerCase() }),
        ...(dto.phone !== undefined && { phone: dto.phone.trim().slice(0, 15) }),
        ...(dto.gender !== undefined && { gender: dto.gender as any }),
        ...(passwordHash && { passwordHash }),
      },
    })

    return {
      id: updated.id,
      username: updated.username,
      fullName: updated.fullName,
      email: updated.email,
      phone: updated.phone,
      gender: updated.gender,
    }
  }

  async deleteCoach(
    id: string,
    options: { transferToCoachId?: string; deleteClasses?: boolean },
    adminUserId: string,
  ) {
    const coach = await this.prisma.user.findUnique({
      where: { id },
      include: { coachedClasses: { select: { id: true, name: true } } },
    })
    if (!coach || coach.role !== 'coach') {
      throw new NotFoundException('Không tìm thấy huấn luyện viên')
    }

    const assignedClassIds = coach.coachedClasses.map((c) => c.id)
    if (assignedClassIds.length > 0) {
      if (options.transferToCoachId) {
        if (options.transferToCoachId === id) {
          throw new BadRequestException('Huấn luyện viên nhận bàn giao phải khác HLV đang xóa')
        }
        const replacement = await this.prisma.user.findUnique({
          where: { id: options.transferToCoachId },
        })
        if (!replacement || replacement.role !== 'coach') {
          throw new BadRequestException('Huấn luyện viên nhận bàn giao không hợp lệ')
        }
      } else if (!options.deleteClasses) {
        throw new BadRequestException(
          `HLV ${coach.fullName} đang phụ trách ${assignedClassIds.length} lớp học. Vui lòng chọn HLV thay thế hoặc xác nhận xóa kèm các lớp đó.`,
        )
      }
    }

    const fallbackUserId = options.transferToCoachId || adminUserId

    await this.prisma.$transaction(async (tx) => {
      if (assignedClassIds.length > 0) {
        if (options.transferToCoachId) {
          const coachId = options.transferToCoachId
          // Follow the same lock order as a single class edit.
          const lockedClasses = await tx.$queryRaw<{ id: number }[]>`
            SELECT id FROM training_classes WHERE coach_id = ${id}::uuid ORDER BY id FOR NO KEY UPDATE
          `
          await lockTrainingResources(tx, { courtId: null, coachId })
          const classes = await tx.trainingClass.findMany({
            where: { id: { in: lockedClasses.map((cls) => cls.id) } },
            orderBy: { id: 'asc' },
          })
          for (const cls of classes) {
            if (cls.isActive) {
              const weekdays = this.normalizeWeekdays(cls.weekdays)
              const weekdayHours = weekdays.map((weekday) => ({ weekday, ...trainingHoursOnDay(cls, weekday) }))
              await assertTrainingScheduleAvailable(tx, { courtId: null, coachId, classId: cls.id }, {
                timeStart: cls.timeStart, timeEnd: cls.timeEnd, weekdays, weekdayHours,
              }, true)
            }
            await this.assertCoachAvailableForClassSessions(tx, cls.id, coachId)
            // The next class must also be checked against those already transferred in this transaction.
            await tx.trainingClass.update({ where: { id: cls.id }, data: { coachId } })
          }
        } else {
          await tx.attendance.updateMany({
            where: { makeupFor: { session: { classId: { in: assignedClassIds } } } },
            data: { makeupForId: null },
          })
          await tx.trainingConsultation.updateMany({
            where: { classId: { in: assignedClassIds } },
            data: { classId: null },
          })
          await tx.trainingClass.deleteMany({
            where: { id: { in: assignedClassIds } },
          })
        }
      }

      // Gỡ / chuyển quyền các khóa ngoại lịch sử thao tác trước khi xóa User HLV
      await tx.classSession.updateMany({
        where: { takenById: id },
        data: { takenById: null },
      })
      await tx.studentLeaveRequest.updateMany({
        where: { reviewedById: id },
        data: { reviewedById: null },
      })
      await tx.studentLeaveRequest.updateMany({
        where: { cancelledById: id },
        data: { cancelledById: null },
      })
      await tx.attendance.updateMany({
        where: { updatedById: id },
        data: { updatedById: fallbackUserId },
      })
      await tx.studentPriceHistory.updateMany({
        where: { lockedById: id },
        data: { lockedById: adminUserId },
      })
      await tx.packagePriceHistory.updateMany({
        where: { changedById: id },
        data: { changedById: adminUserId },
      })
      await tx.booking.updateMany({
        where: { userId: id },
        data: { userId: null },
      })
      await tx.fixedSchedule.updateMany({
        where: { userId: id },
        data: { userId: null },
      })
      await tx.order.updateMany({
        where: { userId: id },
        data: { userId: null },
      })
      await tx.review.deleteMany({
        where: { userId: id },
      })

      await tx.user.delete({ where: { id } })
    })

    return {
      message: `Đã xóa huấn luyện viên ${coach.fullName}`,
    }
  }

  /**
   * Thời khóa biểu tuần của Huấn luyện viên (Thứ 2 -> Chủ nhật):
   * Tính chính xác cho từng ngày trong tuần:
   * - Sĩ số đăng ký gốc (`scheduledHeadcount`)
   * - Số phiếu xin nghỉ đã duyệt (`approvedLeaveCount`) -> trừ trực tiếp vào `effectiveHeadcount`!
   * - Trạng thái mở sổ / đã chốt cuối buổi.
   */
  async getCoachTimetable(
    query: { weekStart?: string; coachId?: string },
    user: any,
  ) {
    const todayStr = this.todayDateString()
    let baseDate = this.parseDateOnly(query.weekStart || todayStr)
    const dow = baseDate.getUTCDay()
    const offsetToMonday = dow === 0 ? -6 : 1 - dow
    const monday = new Date(baseDate.getTime() + offsetToMonday * 86400000)
    const sunday = new Date(monday.getTime() + 6 * 86400000)

    const weekDates: Array<{ date: string; weekday: number; isToday: boolean }> = []
    for (let i = 0; i < 7; i++) {
      const dt = new Date(monday.getTime() + i * 86400000)
      const dStr = dt.toISOString().slice(0, 10)
      weekDates.push({
        date: dStr,
        weekday: dt.getUTCDay(),
        isToday: dStr === todayStr,
      })
    }

    const classWhere: any = { isActive: true }
    if (user.role === 'coach') {
      Object.assign(classWhere, this.coachClassWhere(user.id))
    } else if (query.coachId) {
      Object.assign(classWhere, this.coachClassWhere(query.coachId))
    }

    const [classes, sessions, leaveRequests] = await Promise.all([
      this.prisma.trainingClass.findMany({
        where: classWhere,
        include: {
          coach: { select: { id: true, fullName: true } },
          classCoaches: { include: { coach: { select: { id: true, fullName: true } } } },
          branch: { select: { id: true, name: true } },
          court: { select: { id: true, name: true } },
          classCourts: { include: { court: { select: { id: true, name: true } } } },
          enrollments: {
            where: { isActive: true },
            select: {
              studentId: true,
              isActive: true,
              registeredWeekdays: true,
              startDate: true,
              joinedAt: true,
            },
          },
        },
        orderBy: [{ timeStart: 'asc' }, { id: 'asc' }],
      }),
      this.prisma.classSession.findMany({
        where: {
          OR: [
            { sessionDate: { gte: monday, lte: sunday } },
            { overridesRecurring: true, originalSessionDate: { gte: monday, lte: sunday } },
          ],
          ...(user.role === 'coach' ? { class: this.coachClassWhere(user.id) } : {}),
        },
        include: { attendances: true, court: { select: { name: true } }, makeupForSession: makeupOriginSelect },
      }),
      this.prisma.studentLeaveRequest.findMany({
        where: {
          leaveDate: { gte: monday, lte: sunday },
          status: { in: ['approved', 'pending'] },
          ...(user.role === 'coach' ? { class: this.coachClassWhere(user.id) } : {}),
        },
      }),
    ])

    const weekdayCourtNames = await this.weekdayCourtNames(classes)
    const days = weekDates.map((wd) => {
      const daySessions = sessions.filter((session) => session.sessionDate.toISOString().slice(0, 10) === wd.date)
      const movedSources = new Map(sessions
        .filter((session) => session.originalSessionDate?.toISOString().slice(0, 10) === wd.date)
        .map((session) => [session.classId, session]))
      const overrides = new Map(daySessions
        .filter((session) => session.overridesRecurring)
        .map((session) => [session.classId, session]))
      const slots = classes
        .filter((cls) => overrides.has(cls.id) || movedSources.has(cls.id) || this.normalizeWeekdays(cls.weekdays).includes(wd.weekday))
        .map((cls) => {
          const approvedSet = new Set(
            leaveRequests
              .filter(
                (lr) =>
                  lr.classId === cls.id &&
                  lr.status === 'approved' &&
                  lr.leaveDate.toISOString().slice(0, 10) === wd.date,
              )
              .map((lr) => lr.studentId),
          )
          const pendingLeaveCount = leaveRequests.filter(
            (lr) =>
              lr.classId === cls.id &&
              lr.status === 'pending' &&
              lr.leaveDate.toISOString().slice(0, 10) === wd.date,
          ).length

          const override = overrides.get(cls.id)
          const moved = movedSources.get(cls.id)
          const cancelled = moved?.status === 'cancelled' || override?.status === 'cancelled'
          const unavailable = Boolean(moved) || cancelled
          const sess = override ?? daySessions.find((s) => s.classId === cls.id && s.status !== 'cancelled')
          const coachDay = moved ?? sess
          const assignedCoaches = trainingCoachesOnDay(cls, coachDay ? trainingSessionWeekday(coachDay) : wd.weekday, trainingClassCoachIds(cls))
          const viewedCoach = user.role === 'coach' ? user.id : query.coachId
          if (viewedCoach && !assignedCoaches.includes(viewedCoach)) return null
          const { timeStart, timeEnd } = sess ?? trainingHoursOnDay(cls, wd.weekday)
          const weekdayCourt = trainingCourtOnDay(cls, wd.weekday)
          const hc = this.computeClassHeadcountForDate(cls, wd.date, approvedSet, registrationDate(sess))
          const gate = this.evaluateSessionTimeGate(wd.date, timeStart, timeEnd, user.role)
          const isFinalized = Boolean(sess?.finalizedAt || sess?.status === 'completed')
          const isOpen = sess && (!override || sess.takenAt || sess.attendances.length > 0)
          const sessionStatus = cancelled ? 'cancelled' : moved ? 'moved'
            : isFinalized ? 'finalized' : isOpen ? 'in_progress' : 'not_opened'
          const attendedCount = sess
            ? sess.attendances.filter(
              (a) => a.status === 'present' || a.status === 'late',
            ).length
            : 0

          return {
            classId: cls.id,
            classCode: cls.code,
            className: cls.name,
            classType: cls.classType,
            audience: cls.audience,
            coachName: trainingCoachNames(cls, assignedCoaches),
            branchName: cls.branch.name,
            courtName: override?.court?.name ?? (weekdayCourt == null ? undefined : weekdayCourtNames.get(weekdayCourt)) ?? (
              cls.classCourts?.length > 0
                ? cls.classCourts.map((cc) => cc.court.name).join(', ')
                : (cls.court?.name ?? null)),
            timeStart,
            timeEnd,
            date: wd.date,
            weekday: wd.weekday,
            scheduledHeadcount: unavailable ? 0 : hc.scheduledHeadcount,
            approvedLeaveCount: unavailable ? 0 : hc.approvedLeaveCount,
            pendingLeaveCount: unavailable ? 0 : pendingLeaveCount,
            effectiveHeadcount: unavailable ? 0 : hc.effectiveHeadcount,
            sessionStatus,
            attendedCount,
            movedTo: moved && !cancelled ? this.toDateString(moved.sessionDate) : null,
            canOpenNow: !unavailable && gate.canOpen,
            lockReason: unavailable ? 'Buổi học đã được dời hoặc đã hủy' : gate.lockReason,
          }
        }).filter((slot) => slot !== null).sort((first, second) => first.timeStart.localeCompare(second.timeStart))

      return {
        ...wd,
        slots,
      }
    })

    return {
      weekStart: monday.toISOString().slice(0, 10),
      weekEnd: sunday.toISOString().slice(0, 10),
      today: todayStr,
      days,
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 4. CLASSES & ENROLLMENTS
  // ═══════════════════════════════════════════════════════════════════════════

  private mapClass(c: any, hidePricing = false) {
    const activeEnrollments = (c.enrollments || []).filter((e: any) => e.isActive)
    const classDays = this.normalizeWeekdays(c.weekdays)
    const classType: 'monthly' | 'private' = c.classType || 'monthly'
    const audience: 'kid' | 'adult' = c.audience || c.package?.audience || 'kid'

    return {
      id: c.id,
      code: c.code,
      name: c.name,
      classType,
      groupType: c.groupType ?? null,
      audience,
      isGaChien: Boolean(c.isGaChien),
      pricePerSession: hidePricing
        ? 0
        : this.toNumber(c.pricePerSession || DEFAULT_MONTHLY_SESSION_PRICE),
      extraSessionFee: hidePricing
        ? 0
        : this.toNumber(c.extraSessionFee || DEFAULT_EXTRA_SESSION_FEE),
      packageId: c.packageId ?? null,
      package: c.package
        ? {
          id: c.package.id,
          code: c.package.code,
          name: c.package.name,
          audience: c.package.audience,
          pricePerSession: hidePricing ? 0 : this.toNumber(c.package.pricePerSession),
        }
        : null,
      coachId: c.coachId,
      coach: c.coach
        ? {
          id: c.coach.id,
          username: c.coach.username,
          fullName: c.coach.fullName,
          phone: c.coach.phone,
        }
        : null,
      coachIds:
        Array.isArray(c.classCoaches) && c.classCoaches.length > 0
          ? c.classCoaches.map((cc: any) => cc.coachId)
          : c.coachId
            ? [c.coachId]
            : [],
      coaches:
        Array.isArray(c.classCoaches) && c.classCoaches.length > 0
          ? c.classCoaches
            .filter((cc: any) => cc.coach)
            .map((cc: any) => ({
              id: cc.coach.id,
              username: cc.coach.username,
              fullName: cc.coach.fullName,
              phone: cc.coach.phone,
            }))
          : c.coach
            ? [
              {
                id: c.coach.id,
                username: c.coach.username,
                fullName: c.coach.fullName,
                phone: c.coach.phone,
              },
            ]
            : [],
      branchId: c.branchId,
      branch: c.branch ? { id: c.branch.id, name: c.branch.name, code: c.branch.code } : null,
      courtId: c.courtId,
      court: c.court ? { id: c.court.id, name: c.court.name } : null,
      courtIds:
        Array.isArray(c.classCourts) && c.classCourts.length > 0
          ? c.classCourts.map((cc: any) => cc.courtId)
          : c.courtId != null
            ? [c.courtId]
            : [],
      courts:
        Array.isArray(c.classCourts) && c.classCourts.length > 0
          ? c.classCourts
            .filter((cc: any) => cc.court)
            .map((cc: any) => ({
              id: cc.court.id,
              name: cc.court.name,
            }))
          : c.court
            ? [{ id: c.court.id, name: c.court.name }]
            : [],
      weekdays: classDays,
      timeStart: c.timeStart,
      timeEnd: c.timeEnd,
      weekdayHours: c.weekdayHours ?? [],
      capacity: c.capacity,
      enrolledCount: activeEnrollments.length,
      isActive: c.isActive,
      students: activeEnrollments.map((e: any) => {
        const regRaw = this.normalizeWeekdays(e.registeredWeekdays)
        const registeredWeekdays = regRaw.length > 0 ? regRaw : classDays
        const makeupWeekdays = classDays.filter((d) => !registeredWeekdays.includes(d))
        return {
          userId: e.student.userId,
          studentCode: e.student.studentCode,
          fullName: e.student.user?.fullName ?? '',
          trainingMode: e.student.trainingMode || classType,
          packageTotalSessions: e.student.packageTotalSessions ?? null,
          lockedPricePerSession: hidePricing ? 0 : this.toNumber(e.student.lockedPricePerSession),
          registeredWeekdays,
          makeupWeekdays,
          startDate: this.toDateString(e.startDate ?? e.joinedAt),
          guardianName: e.student.guardianName,
          guardianPhone: e.student.guardianPhone,
          joinedAt: e.joinedAt,
        }
      }),
    }
  }

  async listClasses(
    filters: {
      classType?: 'monthly' | 'private'
      audience?: 'kid' | 'adult'
      packageId?: number
      coachId?: string
      branchId?: number
      courtId?: number
      category?: string
      includeInactive?: boolean
    },
    user: any,
  ) {
    const where: Prisma.TrainingClassWhereInput = {}
    if (!filters.includeInactive) where.isActive = true
    if (filters.classType) where.classType = filters.classType
    if (filters.audience) where.audience = filters.audience
    if (filters.packageId) where.packageId = Number(filters.packageId)
    if (filters.branchId) where.branchId = Number(filters.branchId)
    const andConditions: Prisma.TrainingClassWhereInput[] = []
    if (filters.courtId) {
      andConditions.push({
        OR: [
          { courtId: filters.courtId },
          { classCourts: { some: { courtId: filters.courtId } } },
          { weekdayHours: { array_contains: [{ courtId: filters.courtId }] } },
        ],
      })
    }
    if (filters.category === 'group') where.groupType = { not: null }
    if (filters.category === 'private') Object.assign(where, { groupType: null, classType: 'private' })
    if (filters.category === 'kid' || filters.category === 'adult' || filters.category === 'gachien') {
      Object.assign(where, {
        groupType: null, classType: 'monthly',
        audience: filters.category === 'adult' ? 'adult' : 'kid',
        isGaChien: filters.category === 'gachien',
      })
    }
    if (user.role === 'employee') {
      if (!user.branchId) throw new ForbiddenException('Tài khoản chưa được gán cơ sở đào tạo')
      where.branchId = user.branchId
      where.isActive = true
    }
    if (user.role === 'coach') {
      andConditions.push(this.coachClassWhere(user.id))
    } else if (filters.coachId) {
      andConditions.push(this.coachClassWhere(filters.coachId))
    }
    if (andConditions.length > 0) {
      where.AND = andConditions
    }

    const classes = await this.prisma.trainingClass.findMany({
      where,
      include: {
        package: true,
        coach: true,
        classCoaches: { include: { coach: true } },
        branch: true,
        court: true,
        classCourts: { include: { court: true } },
        enrollments: {
          where: { isActive: true },
          include: { student: { include: { user: true } } },
        },
      },
      orderBy: [{ isActive: 'desc' }, { classType: 'asc' }, { id: 'asc' }],
    })

    const hidePricing = user.role !== 'admin'
    return classes.map((c) => {
      const mapped = this.mapClass(c, hidePricing)
      return user.role === 'employee' ? { ...mapped, students: [] } : mapped
    })
  }

  async getClassDetail(classId: number, user: any) {
    const cls = await this.prisma.trainingClass.findUnique({
      where: { id: classId },
      include: {
        package: true,
        coach: true,
        classCoaches: { include: { coach: true } },
        branch: true,
        court: true,
        classCourts: { include: { court: true } },
        enrollments: {
          where: { isActive: true },
          include: { student: { include: { user: true } } },
          orderBy: { joinedAt: 'asc' },
        },
      },
    })
    if (!cls) throw new NotFoundException('Không tìm thấy lớp học')
    await this.assertCoachOwnsClass(cls, user)
    return this.mapClass(cls, user?.role === 'coach')
  }

  /**
   * Trạng thái buổi học của 1 lớp tại ngày `date` (không tự động mở sổ nếu chưa đến giờ!):
   * Cho phép HLV xem trước:
   * - Sĩ số dự kiến sau khi trừ các phiếu xin nghỉ đã duyệt
   * - Danh sách phiếu xin nghỉ của buổi đó
   * - Cổng thời gian `canOpen` (đã đến giờ vào lớp để mở sổ điểm danh hay chưa)
   * - Nếu sổ điểm danh đã được mở trước đó, trả kèm `existingSessionId`.
   */
  async getClassDayStatus(classId: number, dateParam: string | undefined, user: any) {
    const cls = await this.prisma.trainingClass.findUnique({
      where: { id: classId },
      include: {
        package: true,
        coach: { select: { id: true, fullName: true } },
        classCoaches: { include: { coach: { select: { fullName: true } } } },
        branch: { select: { id: true, name: true } },
        court: { select: { id: true, name: true } },
        enrollments: {
          where: { isActive: true },
          include: { student: { include: { user: true } } },
        },
      },
    })
    if (!cls) throw new NotFoundException('Không tìm thấy lớp học')
    await this.assertCoachOwnsClass(cls, user)

    const dateStr = dateParam?.slice(0, 10) || this.todayDateString()
    const sessionDate = this.parseDateOnly(dateStr)

    const [existingSession, leaveRequests] = await Promise.all([
      this.prisma.classSession.findFirst({
        where: {
          classId,
          OR: [
            { sessionDate, status: { not: 'cancelled' } },
            { overridesRecurring: true, OR: [{ sessionDate }, { originalSessionDate: sessionDate }] },
          ],
        },
        orderBy: [{ overridesRecurring: 'desc' }, { timeStart: 'asc' }],
        select: {
          id: true, status: true, finalizedAt: true, overridesRecurring: true, sessionDate: true, originalSessionDate: true,
          timeStart: true, timeEnd: true, court: { select: { name: true } }, makeupForSession: makeupOriginSelect,
        },
      }),
      this.prisma.studentLeaveRequest.findMany({
        where: { classId, leaveDate: sessionDate, status: { not: 'cancelled' } },
        include: {
          student: { include: { user: { select: { fullName: true } } } },
          reviewedBy: { select: { fullName: true, role: true } },
        },
        orderBy: { createdAt: 'desc' },
      }),
    ])

    const approvedSet = new Set(
      leaveRequests.filter((r) => r.status === 'approved').map((r) => r.studentId),
    )
    const headcount = this.computeClassHeadcountForDate(cls, dateStr, approvedSet, registrationDate(existingSession))
    const { timeStart, timeEnd } = existingSession ?? trainingHoursOnDay(cls, sessionDate.getUTCDay())
    const coachDay = existingSession ? trainingSessionWeekday(existingSession) : sessionDate.getUTCDay()
    const assignedCoaches = trainingCoachesOnDay(cls, coachDay, trainingClassCoachIds(cls))
    const coachAssigned = user.role !== 'coach' || assignedCoaches.includes(user.id)
    const weekdayCourt = trainingCourtOnDay(cls, sessionDate.getUTCDay())
    const weekdayCourtName = weekdayCourt == null ? undefined : (await this.weekdayCourtNames([cls])).get(weekdayCourt)
    const cancelled = existingSession?.status === 'cancelled'
    const movedTo = !cancelled && existingSession?.originalSessionDate?.getTime() === sessionDate.getTime()
      ? this.toDateString(existingSession.sessionDate)
      : null
    const timeGate = this.evaluateSessionTimeGate(dateStr, timeStart, timeEnd, user.role)
    const gate = cancelled || movedTo
      ? { ...timeGate, canOpen: false, lockReason: cancelled ? 'Buổi học đã hủy.' : `Buổi học đã dời sang ngày ${movedTo}.` }
      : !coachAssigned ? { ...timeGate, canOpen: false, lockReason: 'Bạn không được phân công dạy buổi này.' } : timeGate

    return {
      date: dateStr,
      weekday: sessionDate.getUTCDay(),
      class: {
        id: cls.id,
        code: cls.code,
        name: cls.name,
        classType: cls.classType,
        audience: cls.audience,
        weekdays: this.normalizeWeekdays(cls.weekdays),
        timeStart,
        timeEnd,
        coachName: trainingCoachNames(cls, assignedCoaches),
        branchName: cls.branch.name,
        courtName: existingSession?.court?.name ?? weekdayCourtName ?? cls.court?.name ?? null,
        packageName:
          (cls.groupType || cls.isGaChien ? null : cls.package?.name) ??
          this.modeLabelVi(cls.classType, cls.audience, null, cls.groupType, cls.isGaChien),
      },
      headcount: {
        scheduledHeadcount: cancelled || movedTo ? 0 : headcount.scheduledHeadcount,
        approvedLeaveCount: cancelled || movedTo ? 0 : headcount.approvedLeaveCount,
        effectiveHeadcount: cancelled || movedTo ? 0 : headcount.effectiveHeadcount,
      },
      gate,
      existingSession: existingSession && coachAssigned && (gate.canOpen || !existingSession.overridesRecurring)
        ? {
          id: existingSession.id,
          status: existingSession.status,
          isFinalized: Boolean(
            existingSession.finalizedAt || existingSession.status === 'completed',
          ),
          finalizedAt: existingSession.finalizedAt,
        }
        : null,
      leaveRequests: leaveRequests.map((lr) => this.mapLeaveRequest(lr)),
    }
  }

  async previewClassSchedule(dto: TrainingSchedulePreviewDto) {
    const { branchId, courtId, courtIds, coachId, coachIds, classId, trialLessonId } = dto
    const defaultCourtIds = [...new Set([...(courtIds ?? []), ...(courtId == null ? [] : [courtId])])]
    const hours = { timeStart: dto.timeStart, timeEnd: dto.timeEnd }
    const range = dto.date
      ? { ...hours, date: this.parseDateOnly(dto.date) }
      : { ...hours, weekdays: this.normalizeWeekdays(dto.weekdays), weekdayHours: dto.weekdayHours }
    if ('weekdays' in range && range.weekdays) {
      assertWeeklyTrainingTime(range)
      assertWeekdayCoachRoster(range.weekdayHours, [...(coachIds ?? []), ...(coachId ? [coachId] : [])])
      if (!defaultCourtIds.length && (!range.weekdays.length || range.weekdays.some((day) => trainingCourtOnDay(range, day) == null))) {
        throw new BadRequestException('Chọn sân cho mỗi ngày học hoặc chọn sân mặc định')
      }
    } else {
      assertTrainingTime(range)
      if (!defaultCourtIds.length) throw new BadRequestException('Vui lòng chọn sân tập')
    }
    for (const cid of new Set([...defaultCourtIds, ...weekdayCourtIds(range)])) {
      await this.requireClassCourt(this.prisma, branchId, cid)
    }
    const targetDate = 'date' in range ? range.date : undefined
    const sourceDate = dto.originalDate ? this.parseDateOnly(dto.originalDate) : targetDate
    const cls = classId !== undefined && targetDate
      ? await this.prisma.trainingClass.findUnique({
        where: { id: classId },
        include: { classCoaches: { select: { coachId: true } } },
      })
      : null
    const session = cls && sourceDate && !dto.makeupForSessionId
      ? await this.findSessionToReschedule(this.prisma, cls, sourceDate)
      : null
    const cancelled = cls && targetDate && dto.makeupForSessionId
      ? await this.requireClassMakeupSource(this.prisma, cls.id, dto.makeupForSessionId)
      : null
    if (cancelled) {
      await this.assertClassDateAvailable(this.prisma, cls, targetDate, null, cancelled.makeupSession?.id)
    } else if (cls && targetDate && sourceDate && targetDate.getTime() !== sourceDate.getTime()) {
      await this.assertClassDateAvailable(this.prisma, cls, targetDate, session?.originalSessionDate ?? sourceDate, session?.id)
    }
    const assignedCoaches = cls
      ? trainingCoachesOnDay(cls, trainingSessionWeekday(cancelled ?? session ?? { sessionDate: sourceDate }), trainingClassCoachIds(cls))
      : coachIds
    const weekStart = this.parseDateOnly(dto.weekStart)
    const preview = await getTrainingSchedulePreview(
      this.prisma,
      {
        branchId,
        courtId: courtId ?? null, courtIds: defaultCourtIds, coachId: cls ? undefined : coachId,
        coachIds: assignedCoaches,
        classId, trialLessonId, excludeSessionId: session?.id,
      },
      range,
      weekStart,
    )
    if (!classId || targetDate) return preview
    const leaves = await this.prisma.studentLeaveRequest.groupBy({
      by: ['leaveDate', 'status'],
      where: {
        classId, status: { in: ['pending', 'approved'] },
        leaveDate: { gte: weekStart, lt: new Date(weekStart.getTime() + 7 * 86400000) },
      },
      _count: { _all: true },
    })
    return {
      ...preview,
      leaveCounts: leaves.map((row) => ({
        date: this.toDateString(row.leaveDate), status: row.status, count: row._count._all,
      })),
    }
  }

  private findSessionToReschedule(db: Prisma.TransactionClient, cls: TrainingClass, date: Date) {
    return db.classSession.findFirst({
      where: {
        classId: cls.id,
        OR: [
          { overridesRecurring: true, OR: [{ sessionDate: date }, { originalSessionDate: date }] },
          { sessionDate: date, timeStart: trainingHoursOnDay(cls, date.getUTCDay()).timeStart, status: { not: 'cancelled' } },
        ],
      },
      orderBy: { overridesRecurring: 'desc' },
      include: {
        court: { select: { name: true } },
        makeupForSession: makeupOriginSelect,
        attendances: { include: { madeUpBy: { select: { id: true } } } },
      },
    })
  }

  private findClassSessionChange(db: Prisma.TransactionClient, classId: number, date: Date) {
    return db.classSession.findFirst({
      where: {
        classId, overridesRecurring: true, OR: [{ sessionDate: date }, { originalSessionDate: date }],
      },
      include: { makeupForSession: makeupOriginSelect },
    })
  }

  private assertClassSessionCanRun(session: { status: string; sessionDate: Date } | null, date: Date) {
    if (session?.status === 'cancelled') throw new BadRequestException('Buổi học đã hủy')
    if (session && session.sessionDate.getTime() !== date.getTime()) {
      throw new BadRequestException(`Buổi học đã dời sang ngày ${this.toDateString(session.sessionDate)}`)
    }
  }

  private async assertClassDateAvailable(
    db: Prisma.TransactionClient, cls: TrainingClass, target: Date, original: Date | null, sessionId?: string,
  ) {
    const occupied = await db.classSession.findFirst({
      where: {
        classId: cls.id,
        ...(sessionId && { id: { not: sessionId } }),
        OR: [{ sessionDate: target }, { originalSessionDate: target }],
      },
      select: { id: true },
    })
    if (occupied || (target.getTime() !== original?.getTime() && this.normalizeWeekdays(cls.weekdays).includes(target.getUTCDay()))) {
      throw new ConflictException('Lớp đã có lịch vào ngày mới. Vui lòng chọn một ngày trống của lớp.')
    }
  }

  async updateClassSessionSchedule(classId: number, dto: UpdateClassSessionScheduleDto, adminId?: string) {
    assertTrainingTime(dto)
    const { courtId, timeStart, timeEnd } = dto
    const date = dto.newDate ?? dto.date
    await this.changeClassSession(classId, dto.date, adminId, { date, courtId, timeStart, timeEnd })
    return { date, courtId, timeStart, timeEnd }
  }

  async cancelClassSession(classId: number, date: string, adminId: string) {
    await this.changeClassSession(classId, date, adminId)
    return { date, status: 'cancelled' as const }
  }

  private classMakeupQueueWhere(): Prisma.ClassSessionWhereInput {
    return {
      status: 'cancelled', overridesRecurring: true, makeupForSessionId: null,
      class: { isActive: true },
      OR: [{ makeupSession: null }, { makeupSession: { status: 'cancelled' } }],
    }
  }

  async listClassMakeups(take?: number) {
    const sessions = await this.prisma.classSession.findMany({
      where: this.classMakeupQueueWhere(),
      select: {
        id: true, classId: true, sessionDate: true, timeStart: true, timeEnd: true, courtId: true, createdAt: true,
        scheduleCancelledAt: true,
        makeupSession: { select: { scheduleCancelledAt: true } },
        class: { select: { name: true, branchId: true, branch: { select: { name: true } } } },
        court: { select: { name: true } },
      },
      orderBy: [{ scheduleCancelledAt: { sort: 'desc', nulls: 'last' } }, { createdAt: 'desc' }],
      take,
    })
    return sessions.map(({ class: cls, court, sessionDate, scheduleCancelledAt, makeupSession, createdAt, ...session }) => ({
      ...session, className: cls.name, branchId: cls.branchId, branchName: cls.branch.name,
      date: this.toDateString(sessionDate), courtName: court?.name ?? null,
      cancelledAt: makeupSession?.scheduleCancelledAt ?? scheduleCancelledAt ?? createdAt,
    }))
  }

  private async requireClassMakeupSource(db: Prisma.TransactionClient, classId: number, sessionId: string) {
    const canceled = await db.classSession.findFirst({
      where: { id: sessionId, classId, status: 'cancelled', overridesRecurring: true, makeupForSessionId: null, class: { isActive: true } },
      include: { makeupSession: { select: { id: true, status: true } } },
    })
    if (!canceled) throw new NotFoundException('Không tìm thấy buổi đã hủy cần xếp bù')
    if (canceled.makeupSession && canceled.makeupSession.status !== 'cancelled') {
      throw new ConflictException('Buổi này đã có lịch học bù. Vui lòng tải lại.')
    }
    return canceled
  }

  private async notifyClassCoaches(
    tx: Prisma.TransactionClient, sessionId: string, coachIds: string[], title: string, message: string,
  ) {
    await tx.trainingScheduleNotification.createMany({
      data: Array.from(new Set(coachIds)).map((recipientId) => ({ recipientId, sessionId, title, message })),
    })
  }

  async scheduleClassMakeup(classId: number, cancelledSessionId: string, dto: ClassSessionSlotDto) {
    const date = this.parseDateOnly(dto.date)
    assertTrainingTime(dto)
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM training_classes WHERE id = ${classId} FOR NO KEY UPDATE`
      const cls = await tx.trainingClass.findUnique({
        where: { id: classId }, include: { classCoaches: { select: { coachId: true } } },
      })
      if (!cls?.isActive) throw new NotFoundException('Không tìm thấy lớp đang hoạt động')
      const cancelled = await this.requireClassMakeupSource(tx, classId, cancelledSessionId)
      const coachIds = trainingCoachesOnDay(cls, trainingSessionWeekday(cancelled), trainingClassCoachIds(cls))
      const scope = { courtId: dto.courtId, coachIds, classId }
      await lockTrainingResources(tx, scope)
      const { dateStr, minutes } = this.getVietnamNow()
      if (dto.date < dateStr || (dto.date === dateStr && this.parseHhMmToMinutes(dto.timeStart) <= minutes)) {
        throw new BadRequestException('Chọn ngày và giờ học bù trong tương lai')
      }
      const court = await this.requireClassCourt(tx, cls.branchId, dto.courtId)
      await this.assertClassDateAvailable(tx, cls, date, null, cancelled.makeupSession?.id)
      await assertTrainingScheduleAvailable(tx, scope, { ...dto, date }, true)
      const data = {
        classId, sessionDate: date, courtId: dto.courtId, timeStart: dto.timeStart, timeEnd: dto.timeEnd,
        overridesRecurring: true, status: 'scheduled' as const, makeupForSessionId: cancelled.id,
        scheduleCancelledAt: null,
      }
      const session = cancelled.makeupSession
        ? await tx.classSession.update({ where: { id: cancelled.makeupSession.id }, data })
        : await tx.classSession.create({ data })
      await this.notifyClassCoaches(tx, session.id, coachIds, 'Đã xếp lịch học bù',
        `Lớp "${cls.name}" học bù buổi ngày ${formatBusinessDate(cancelled.sessionDate)} vào ${formatBusinessDate(date)}, ${dto.timeStart}–${dto.timeEnd} tại ${court.name}.`)
      return { id: session.id, date: dto.date, timeStart: dto.timeStart, timeEnd: dto.timeEnd, courtId: dto.courtId }
    })
  }

  private lockTuitionMonth(tx: Prisma.TransactionClient, month: string) {
    const key = Number(month.replace('-', ''))
    return tx.$queryRaw`SELECT pg_advisory_xact_lock(31741, ${key}::integer)::text`
  }

  private cancelledBillingDates(sessions: Array<{ sessionDate: Date; originalSessionDate: Date | null }> = []) {
    return sessions.map(({ sessionDate, originalSessionDate }) => this.toDateString(originalSessionDate ?? sessionDate))
  }

  private async deductCancelledSessionTuition(
    tx: Prisma.TransactionClient,
    cls: TrainingClass,
    date: Date,
    attendance: Array<{ studentId: string; statementId: string | null }>,
  ) {
    const dateStr = this.toDateString(date)
    const periodMonth = dateStr.slice(0, 7)
    await this.lockTuitionMonth(tx, periodMonth)
    const enrollments = await tx.classEnrollment.findMany({
      where: { classId: cls.id, startDate: { lte: date }, OR: [{ isActive: true }, { leftAt: { gte: date } }] },
      select: { studentId: true, registeredWeekdays: true, leftAt: true, student: { select: { startDate: true } } },
    })
    const weekday = date.getUTCDay()
    const studentIds = enrollments.filter((enrollment) => {
      const weekdays = this.normalizeWeekdays(enrollment.registeredWeekdays)
      return (weekdays.length ? weekdays : this.normalizeWeekdays(cls.weekdays)).includes(weekday) &&
        (!enrollment.student.startDate || this.toDateString(enrollment.student.startDate) <= dateStr) &&
        (!enrollment.leftAt || this.toDateString(enrollment.leftAt) >= dateStr)
    }).map((enrollment) => enrollment.studentId)
    if (!studentIds.length) return

    const where = {
      studentId: { in: studentIds }, periodMonth, billingType: 'monthly',
      status: { in: ['issued', 'paid'] },
    } satisfies Prisma.TuitionStatementWhereInput
    // Tuition payments and ledger updates both lock invoices before changing a statement.
    await tx.$queryRaw`
      SELECT i.id FROM invoices i
      JOIN tuition_statements t ON t.id = i.tuition_statement_id
      WHERE t.period_month = ${periodMonth}
        AND t.student_id IN (${Prisma.join(studentIds.map((id) => Prisma.sql`${id}::uuid`))})
      ORDER BY i.id FOR NO KEY UPDATE OF i
    `
    const statements = await tx.tuitionStatement.findMany({
      where, include: { invoice: { select: billingInvoiceSelect } }, orderBy: { studentId: 'asc' },
    })
    const billedAbsences = new Set(attendance.map((row) => row.statementId).filter(Boolean))
    for (const statement of statements) {
      const dates = Array.isArray(statement.scheduledDates) ? statement.scheduledDates : null
      const index = dates?.indexOf(dateStr) ?? -1
      if (dates && index === -1) continue
      const scheduled = statement.scheduledSessions
      const reserved = statement.reservedDeductedCount
      const unit = this.toNumber(statement.unitPriceSnapshot)
      const base = this.toNumber(statement.baseTuitionAmount)
      const paidCancellations = statement.cancelledSessionsAfterPayment
      const remaining = scheduled - (statement.status === 'paid' ? paidCancellations : 0)
      if (remaining <= 0) continue
      const releasedReserve = Number(remaining <= reserved)
      if (statement.status === 'paid') {
        const previouslyCredited = Math.min(Math.max(0, scheduled - reserved), paidCancellations)
        const credit = releasedReserve ? 0 : Math.max(0, Math.min(unit, base - previouslyCredited * unit))
        await tx.tuitionStatement.update({
          where: { id: statement.id, status: 'paid' },
          data: { cancelledSessionsAfterPayment: { increment: 1 } },
        })
        if (credit || releasedReserve) {
          await tx.studentProfile.update({
            where: { userId: statement.studentId },
            data: { tuitionCredit: { increment: credit }, reservedCredits: { increment: releasedReserve } },
          })
        }
        continue
      }

      const reduction = releasedReserve ? 0 : Math.min(base, unit)
      const applied = this.toNumber(statement.tuitionCreditApplied)
      const gross = Math.max(0, this.toNumber(statement.totalAmount) + applied - reduction)
      const tuitionCreditApplied = Math.min(applied, gross)
      const totalAmount = gross - tuitionCreditApplied
      const refundCredit = applied - tuitionCreditApplied
      if (statement.invoice) {
        const invoice = await tx.invoice.updateMany({
          where: { id: statement.invoice.id, status: 'unpaid' },
          data: { totalSnapshot: totalAmount, subtotalSnapshot: totalAmount, ...(totalAmount === 0 && { status: 'cancelled' }) },
        })
        if (!invoice.count) throw new ConflictException('Trạng thái hóa đơn đã thay đổi. Vui lòng tải lại.')
        await tx.invoiceItem.deleteMany({ where: { invoiceId: statement.invoice.id } })
        await tx.invoiceItem.create({
          data: {
            invoiceId: statement.invoice.id,
            description: `Học phí tháng ${periodMonth} (${scheduled - 1} buổi theo lịch)`,
            quantity: Math.max(1, scheduled - 1 - reserved + releasedReserve + statement.extraSessionsCount),
            unitPriceSnapshot: unit,
            lineTotalSnapshot: totalAmount,
          },
        })
      }
      await tx.tuitionStatement.update({
        where: { id: statement.id, status: 'issued' },
        data: {
          scheduledSessions: scheduled - 1,
          ...(dates && { scheduledDates: dates.filter((_, i) => i !== index) as Prisma.InputJsonArray }),
          reservedDeductedCount: reserved - releasedReserve,
          tuitionCreditApplied,
          baseTuitionAmount: base - reduction,
          totalAmount,
          ...(billedAbsences.has(statement.id) && statement.absentCount > 0 && { absentCount: { decrement: 1 } }),
          ...(totalAmount === 0 && { status: 'paid', paidAt: new Date() }),
        },
      })
      if (refundCredit || releasedReserve) {
        await tx.studentProfile.update({
          where: { userId: statement.studentId },
          data: { tuitionCredit: { increment: refundCredit }, reservedCredits: { increment: releasedReserve } },
        })
      }
    }
  }

  private async changeClassSession(
    classId: number,
    date: string,
    adminId: string | undefined,
    schedule?: { date: string; courtId: number; timeStart: string; timeEnd: string },
  ) {
    const source = this.parseDateOnly(date)
    const target = schedule ? this.parseDateOnly(schedule.date) : source
    const changingDate = target.getTime() !== source.getTime()
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM training_classes WHERE id = ${classId} FOR NO KEY UPDATE`
      const cls = await tx.trainingClass.findUnique({
        where: { id: classId },
        include: {
          classCoaches: { select: { coachId: true } },
          classCourts: { select: { courtId: true, court: { select: { name: true } } } },
          court: { select: { name: true } },
        },
      })
      if (!cls) throw new NotFoundException('Không tìm thấy lớp học')
      const session = await this.findSessionToReschedule(tx, cls, source)
      if (session?.status === 'cancelled' && !schedule) return
      if (session?.status === 'cancelled' || (session?.overridesRecurring && session.sessionDate.getTime() !== source.getTime())) {
        throw new ConflictException('Buổi học đã được dời hoặc đã hủy. Vui lòng mở lại lịch.')
      }
      const weekday = source.getUTCDay()
      if (!cls.isActive || (!session?.overridesRecurring && !this.normalizeWeekdays(cls.weekdays).includes(weekday))) {
        throw new BadRequestException('Lớp học không có lịch vào ngày đã chọn')
      }
      if (session && (session.status !== 'scheduled' || session.takenAt || session.finalizedAt)) {
        throw new BadRequestException('Buổi học đã điểm danh hoặc đã chốt, không thể đổi lịch hoặc hủy buổi')
      }

      const hours = session ?? trainingHoursOnDay(cls, weekday)
      const weekdayCourt = trainingCourtOnDay(cls, weekday)
      const original = session?.originalSessionDate ?? source
      const replacingDay = target.getTime() === original.getTime()
      const currentCourts = session?.overridesRecurring
        ? [session.courtId]
        : weekdayCourt == null
          ? Array.from(new Set([cls.courtId, ...cls.classCourts.map((link) => link.courtId)].filter((id) => id != null)))
          : [weekdayCourt]
      if (schedule && !changingDate && currentCourts.length === 1 && currentCourts[0] === schedule.courtId &&
        hours.timeStart === schedule.timeStart && hours.timeEnd === schedule.timeEnd) return
      const scope = {
        courtId: schedule?.courtId ?? null,
        coachIds: trainingCoachesOnDay(cls, trainingSessionWeekday(session ?? { sessionDate: source }), trainingClassCoachIds(cls)),
        classId, excludeSessionId: session?.id,
      }
      await lockTrainingResources(tx, {
        ...scope,
        courtIds: [...currentCourts, session?.courtId]
          .filter((id): id is number => id != null),
      })

      let courtName: string | undefined
      if (schedule) {
        const { dateStr, minutes } = this.getVietnamNow()
        if (date < dateStr || (date === dateStr && this.parseHhMmToMinutes(hours.timeStart) <= minutes) ||
          schedule.date < dateStr || (schedule.date === dateStr && this.parseHhMmToMinutes(schedule.timeStart) <= minutes)) {
          throw new BadRequestException('Chỉ có thể dời buổi học trước giờ bắt đầu. Chọn ngày và giờ mới trong tương lai.')
        }
        courtName = (await this.requireClassCourt(tx, cls.branchId, schedule.courtId)).name
        if (changingDate) {
          await this.assertClassDateAvailable(tx, cls, target, original, session?.id)
        }
        const otherSession = await tx.classSession.findUnique({
          where: { classId_sessionDate_timeStart: { classId, sessionDate: target, timeStart: schedule.timeStart } },
          select: { id: true },
        })
        if (otherSession && otherSession.id !== session?.id) {
          throw new ConflictException('Lớp đã có một buổi học bắt đầu vào giờ này')
        }
        await assertTrainingScheduleAvailable(tx, scope, { ...schedule, date: target }, true)
      }

      const attendance = session?.attendances ?? []
      const removeLeaves = !schedule || changingDate
      if (attendance.some((row) => row.status !== 'absent' || row.isExtra || row.isMakeup ||
        !row.note?.startsWith('Nghỉ phép đã duyệt:') || (removeLeaves && row.madeUpBy))) {
        throw new BadRequestException('Buổi học đã có điểm danh hoặc suất học bù đã sử dụng, không thể đổi lịch hoặc hủy buổi')
      }
      if (removeLeaves) {
        if (!schedule && cls.classType === 'monthly' && !session?.makeupForSessionId) {
          await this.deductCancelledSessionTuition(tx, cls, original, attendance)
        }
        for (const row of attendance.filter((item) => item.isReserved)) {
          const result = await tx.studentProfile.updateMany({
            where: { userId: row.studentId, reservedCredits: { gt: 0 } },
            data: { reservedCredits: { decrement: 1 } },
          })
          if (!result.count) {
            throw new ConflictException('Có học viên đã dùng buổi bảo lưu từ buổi học này. Cần xử lý lượt bảo lưu đó trước khi dời hoặc hủy.')
          }
        }
        if (attendance.length) {
          await tx.attendance.deleteMany({ where: { id: { in: attendance.map((row) => row.id) } } })
        }
        await tx.studentLeaveRequest.updateMany({
          where: { classId, leaveDate: source, status: { in: ['pending', 'approved'] } },
          data: {
            status: 'cancelled', cancelledAt: new Date(),
            cancelledById: adminId,
            cancelNote: schedule ? 'Buổi học đã dời sang ngày khác' : 'Buổi học đã được lớp hủy',
          },
        })
      }

      const data = {
        sessionDate: target, originalSessionDate: replacingDay || session?.makeupForSessionId ? null : original,
        timeStart: schedule?.timeStart ?? hours.timeStart,
        timeEnd: schedule?.timeEnd ?? hours.timeEnd,
        courtId: schedule?.courtId ?? session?.courtId ?? weekdayCourt ?? cls.courtId,
        overridesRecurring: true,
        status: schedule ? 'scheduled' as const : 'cancelled' as const,
        ...(!schedule && { scheduleCancelledAt: new Date() }),
      }
      const saved = session
        ? await tx.classSession.update({ where: { id: session.id }, data })
        : await tx.classSession.create({ data: { classId, ...data } })
      if (schedule) {
        const previousCourts = session?.overridesRecurring
          ? session.court?.name
          : weekdayCourt != null
            ? (await this.weekdayCourtNames([cls], tx)).get(weekdayCourt)
            : Array.from(new Set([cls.court?.name, ...cls.classCourts.map((link) => link.court.name)].filter(Boolean))).join(', ')
        await this.notifyClassCoaches(tx, saved.id, scope.coachIds, 'Lịch buổi học đã thay đổi',
          `Lớp "${cls.name}" đổi từ ${formatBusinessDate(source)}, ${hours.timeStart}–${hours.timeEnd}${previousCourts ? ` tại ${previousCourts}` : ''} sang ${formatBusinessDate(target)}, ${schedule.timeStart}–${schedule.timeEnd}${courtName ? ` tại ${courtName}` : ''}.`)
      }
    }, { timeout: 30000 })
  }

  async createClass(dto: CreateTrainingClassDto) {
    const coachIds = Array.from(
      new Set([...(dto.coachIds ?? []), ...(dto.coachId ? [dto.coachId] : [])].filter(Boolean)),
    )
    if (coachIds.length === 0) {
      throw new BadRequestException('Vui lòng chọn ít nhất 1 Huấn luyện viên')
    }
    const coaches = await this.prisma.user.findMany({ where: { id: { in: coachIds } } })
    if (coaches.length !== coachIds.length || coaches.some((c) => c.role !== 'coach')) {
      throw new BadRequestException('Tài khoản được gán không phải là Huấn luyện viên')
    }
    const primaryCoachId = coachIds[0]

    const courtIds = Array.from(
      new Set([...(dto.courtIds ?? []), ...(dto.courtId ? [dto.courtId] : [])].filter((id) => Number.isInteger(id) && id > 0)),
    )
    const primaryCourtId = courtIds[0] ?? null

    const weekdays = this.normalizeWeekdays(dto.weekdays)
    if (weekdays.length === 0) {
      throw new BadRequestException('Vui lòng chọn ít nhất 1 ngày mở lớp trong tuần')
    }

    const classType: 'monthly' | 'private' = dto.classType || 'monthly'
    const audience: 'kid' | 'adult' = dto.audience || 'kid'
    const isGaChien = this.gaChienTrack(classType, audience, dto.groupType, dto.isGaChien)
    const pricePerSession =
      dto.pricePerSession ??
      (classType === 'private'
        ? DEFAULT_PRIVATE_SESSION_PRICE
        : audience === 'kid'
          ? DEFAULT_KID_MONTHLY_SESSION_PRICE
          : DEFAULT_MONTHLY_SESSION_PRICE)
    const extraSessionFee =
      dto.extraSessionFee ??
      (classType === 'private'
        ? DEFAULT_PRIVATE_SESSION_PRICE
        : audience === 'kid'
          ? DEFAULT_KID_MONTHLY_SESSION_PRICE
          : DEFAULT_EXTRA_SESSION_FEE)
    const range = { timeStart: dto.timeStart, timeEnd: dto.timeEnd, weekdays, weekdayHours: dto.weekdayHours }
    assertWeeklyTrainingTime(range)
    assertWeekdayCoachRoster(range.weekdayHours, coachIds)
    if (!courtIds.length && weekdays.some((day) => trainingCourtOnDay(range, day) == null)) {
      throw new BadRequestException('Chọn sân cho mỗi ngày học hoặc chọn sân mặc định')
    }
    const weeklyCourtIds = [...new Set([...courtIds, ...weekdayCourtIds(range)])]

    const created = await this.prisma.$transaction(async (tx) => {
      for (const cid of weeklyCourtIds) {
        await this.requireClassCourt(tx, dto.branchId, cid)
      }
      if (dto.isActive !== false) {
        const scope = { branchId: dto.branchId, courtId: primaryCourtId, courtIds, coachId: primaryCoachId, coachIds }
        await lockTrainingResources(tx, { ...scope, courtIds: weeklyCourtIds })
        await assertTrainingScheduleAvailable(tx, scope, range, true)
      }

      let code = dto.code?.trim().toUpperCase()
      if (!code) {
        const count = await tx.trainingClass.count()
        const classCategory = isGaChien ? 'GACHIEN' : this.studentCategory(classType, audience, dto.groupType)
        const prefix = `LOP-${classCategory}`
        code = `${prefix}-${String(count + 1).padStart(2, '0')}`
      }

      const codeExists = await tx.trainingClass.findUnique({ where: { code } })
      if (codeExists) throw new ConflictException(`Mã lớp "${code}" đã tồn tại`)

      return tx.trainingClass.create({
        data: {
          code,
          name: dto.name.trim(),
          classType,
          groupType: dto.groupType,
          audience,
          isGaChien,
          pricePerSession,
          extraSessionFee,
          packageId: dto.packageId ?? null,
          coachId: primaryCoachId,
          branchId: dto.branchId,
          courtId: primaryCourtId,
          weekdays,
          weekdayHours: serializeWeekdayHours(dto.weekdayHours),
          timeStart: dto.timeStart,
          timeEnd: dto.timeEnd,
          capacity: dto.capacity ?? 999,
          isActive: dto.isActive ?? true,
          classCoaches: {
            create: coachIds.map((id) => ({ coachId: id })),
          },
          classCourts: {
            create: courtIds.map((id) => ({ courtId: id })),
          },
        },
        include: {
          package: true,
          coach: true,
          classCoaches: { include: { coach: true } },
          branch: true,
          court: true,
          classCourts: { include: { court: true } },
          enrollments: {
            where: { isActive: true },
            include: { student: { include: { user: true } } },
          },
        },
      })
    })

    return this.mapClass(created)
  }

  private async assertCoachAvailableForClassSessions(tx: Prisma.TransactionClient, classId: number, coachId: string, weekdays?: number[]) {
    const { dateStr, minutes } = this.getVietnamNow()
    const today = this.parseDateOnly(dateStr)
    const sessions = await tx.classSession.findMany({
      where: { classId, sessionDate: { gte: today }, status: { not: 'cancelled' } },
      select: { sessionDate: true, originalSessionDate: true, makeupForSession: makeupOriginSelect, timeStart: true, timeEnd: true },
      orderBy: [{ sessionDate: 'asc' }, { timeStart: 'asc' }],
    })
    const scope = { courtId: null, coachId, classId, excludeClassSessions: true }
    for (const session of sessions) {
      if (weekdays && !weekdays.includes(trainingSessionWeekday(session))) continue
      const { sessionDate, timeStart, timeEnd } = session
      if (sessionDate.getTime() === today.getTime() && this.parseHhMmToMinutes(timeEnd) <= minutes) continue
      await assertTrainingScheduleAvailable(tx, scope, { date: sessionDate, timeStart, timeEnd }, true)
    }
  }

  async updateClass(classId: number, dto: UpdateTrainingClassDto) {
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM training_classes WHERE id = ${classId} FOR NO KEY UPDATE`
      const existing = await tx.trainingClass.findUnique({
        where: { id: classId },
        include: {
          classCoaches: { select: { coachId: true } },
          classCourts: { select: { courtId: true } },
        },
      })
      if (!existing) throw new NotFoundException('Không tìm thấy lớp học')
      const branchId = dto.branchId ?? existing.branchId
      const existingCourtIds = Array.from(
        new Set([
          ...(existing.courtId != null ? [existing.courtId] : []),
          ...(existing.classCourts ?? []).map((cc) => cc.courtId),
        ]),
      )
      const courtsProvided = dto.courtIds !== undefined || dto.courtId !== undefined
      const nextCourtIds = courtsProvided
        ? Array.from(
          new Set(
            [...(dto.courtIds ?? []), ...(dto.courtId ? [dto.courtId] : [])].filter(
              (id) => Number.isInteger(id) && id > 0,
            ),
          ),
        )
        : existingCourtIds
      const courtId = nextCourtIds[0] ?? null
      const classType = dto.classType ?? existing.classType
      const audience = dto.audience ?? existing.audience
      const groupType = dto.groupType === undefined ? existing.groupType : dto.groupType
      const isGaChien = this.gaChienTrack(classType, audience, groupType, dto.isGaChien, existing.isGaChien)
      if (branchId !== existing.branchId || classType !== existing.classType ||
        audience !== existing.audience || groupType !== existing.groupType || isGaChien !== Boolean(existing.isGaChien)) {
        const enrolled = await tx.classEnrollment.findMany({
          where: { classId, isActive: true },
          include: { student: true },
        })
        if (enrolled.some(({ student }) =>
          student.branchId !== branchId || student.trainingMode !== classType ||
          student.groupType !== groupType ||
          Boolean(student.isGaChien) !== isGaChien ||
          (!groupType && classType === 'monthly' && student.audience !== audience),
        )) {
          throw new BadRequestException('Hãy cập nhật cơ sở và loại lớp của các học viên đang học trước')
        }
      }

      const existingCoachIds = trainingClassCoachIds(existing)
      const coachesProvided = dto.coachIds !== undefined || dto.coachId !== undefined
      const nextCoachIds = coachesProvided
        ? Array.from(
          new Set([...(dto.coachIds ?? []), ...(dto.coachId ? [dto.coachId] : [])].filter(Boolean)),
        )
        : existingCoachIds
      if (coachesProvided) {
        if (nextCoachIds.length === 0) {
          throw new BadRequestException('Vui lòng chọn ít nhất 1 Huấn luyện viên')
        }
        const coaches = await tx.user.findMany({ where: { id: { in: nextCoachIds } } })
        if (coaches.length !== nextCoachIds.length || coaches.some((c) => c.role !== 'coach')) {
          throw new BadRequestException('Tài khoản được gán không phải là Huấn luyện viên')
        }
      }
      const primaryCoachId = nextCoachIds[0] ?? existing.coachId

      const currentWeekdays = this.normalizeWeekdays(existing.weekdays)
      const weekdays = dto.weekdays === undefined ? currentWeekdays : this.normalizeWeekdays(dto.weekdays)
      if (dto.weekdays !== undefined && weekdays.length === 0) {
        throw new BadRequestException('Lớp học phải có ít nhất 1 ngày mở lớp trong tuần')
      }
      const timeStart = dto.timeStart ?? existing.timeStart
      const timeEnd = dto.timeEnd ?? existing.timeEnd
      const oldHours = (Array.isArray(existing.weekdayHours) ? existing.weekdayHours : []) as WeekdayHours[]
      const weekdayHours = dto.weekdayHours ?? oldHours.filter((slot) => weekdays.includes(slot.weekday)).map((slot) => ({
        ...slot, coachIds: slot.coachIds?.filter((id) => nextCoachIds.includes(id)),
      }))
      const range = { timeStart, timeEnd, weekdays, weekdayHours }
      assertWeeklyTrainingTime(range)
      assertWeekdayCoachRoster(weekdayHours, nextCoachIds)
      if ((courtsProvided || dto.weekdays !== undefined || dto.weekdayHours !== undefined || dto.isActive === true) &&
        !nextCourtIds.length && weekdays.some((day) => trainingCourtOnDay(range, day) == null)) {
        throw new BadRequestException('Chọn sân cho mỗi ngày học hoặc chọn sân mặc định')
      }
      const weeklyCourtIds = [...new Set([...nextCourtIds, ...weekdayCourtIds(range)])]
      if (dto.branchId !== undefined || courtsProvided || dto.weekdayHours !== undefined || dto.isActive === true) {
        for (const cid of weeklyCourtIds) await this.requireClassCourt(tx, branchId, cid)
      }
      const coachDays = Array.from({ length: 7 }, (_, weekday) => ({
        weekday,
        before: trainingCoachesOnDay(existing, weekday, existingCoachIds),
        after: trainingCoachesOnDay(range, weekday, nextCoachIds),
      }))
      const weeklyCoachesChanged = coachDays.some(({ weekday, before, after }) => weekdays.includes(weekday) &&
        (before.length !== after.length || before.some((id) => !after.includes(id))))
      const addedAssignments = nextCoachIds.map((id) => ({
        id, weekdays: coachDays.filter(({ before, after }) => !before.includes(id) && after.includes(id)).map(({ weekday }) => weekday),
      })).filter((entry) => entry.weekdays.length > 0)
      const courtsChanged =
        [...nextCourtIds].sort((a, b) => a - b).join(',') !== [...existingCourtIds].sort((a, b) => a - b).join(',')
      const isActive = dto.isActive ?? existing.isActive
      const scheduleChanged = courtsChanged || weeklyCoachesChanged ||
        weekdays.join() !== currentWeekdays.join() || weekdays.some((day) => {
          const before = trainingHoursOnDay(existing, day)
          const after = trainingHoursOnDay(range, day)
          return before.timeStart !== after.timeStart || before.timeEnd !== after.timeEnd ||
            trainingCourtOnDay(existing, day) !== trainingCourtOnDay(range, day)
        })
      const checkWeeklySchedule = isActive && (scheduleChanged || !existing.isActive)
      if (checkWeeklySchedule || addedAssignments.length > 0) {
        const scope = {
          branchId,
          courtId: checkWeeklySchedule ? courtId : null,
          courtIds: checkWeeklySchedule ? nextCourtIds : [],
          coachId: primaryCoachId,
          coachIds: nextCoachIds,
          classId,
        }
        await lockTrainingResources(tx, checkWeeklySchedule ? { ...scope, courtIds: weeklyCourtIds } : scope)
        if (checkWeeklySchedule) await assertTrainingScheduleAvailable(tx, scope, range, true)
        for (const assignment of addedAssignments) {
          await this.assertCoachAvailableForClassSessions(tx, classId, assignment.id, assignment.weekdays)
        }
      }

      return tx.trainingClass.update({
        where: { id: classId },
        data: {
          ...(dto.name !== undefined && { name: dto.name.trim() }),
          ...(dto.classType !== undefined && { classType: dto.classType }),
          ...(dto.groupType !== undefined && { groupType }),
          ...(dto.audience !== undefined && { audience: dto.audience }),
          ...(isGaChien !== Boolean(existing.isGaChien) && { isGaChien }),
          ...(dto.pricePerSession !== undefined && { pricePerSession: dto.pricePerSession }),
          ...(dto.extraSessionFee !== undefined && { extraSessionFee: dto.extraSessionFee }),
          ...(coachesProvided && {
            coachId: primaryCoachId,
            classCoaches: {
              deleteMany: {},
              create: nextCoachIds.map((id) => ({ coachId: id })),
            },
          }),
          ...(dto.branchId !== undefined && { branchId: dto.branchId }),
          ...(courtsProvided && {
            courtId,
            classCourts: {
              deleteMany: {},
              create: nextCourtIds.map((id) => ({ courtId: id })),
            },
          }),
          ...(dto.weekdays !== undefined && { weekdays }),
          ...((dto.weekdays !== undefined || dto.weekdayHours !== undefined || (coachesProvided && oldHours.some((slot) => slot.coachIds?.length))) && {
            weekdayHours: serializeWeekdayHours(weekdayHours),
          }),
          ...(dto.timeStart !== undefined && { timeStart: dto.timeStart }),
          ...(dto.timeEnd !== undefined && { timeEnd: dto.timeEnd }),
          ...(dto.capacity !== undefined && { capacity: dto.capacity }),
          ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        },
        include: {
          package: true,
          coach: true,
          classCoaches: { include: { coach: true } },
          branch: true,
          court: true,
          classCourts: { include: { court: true } },
          enrollments: {
            where: { isActive: true },
            include: { student: { include: { user: true } } },
          },
        },
      })
    })

    return this.mapClass(updated)
  }

  async deleteClass(classId: number) {
    const existing = await this.prisma.trainingClass.findUnique({
      where: { id: classId },
      select: { id: true, code: true, name: true },
    })
    if (!existing) throw new NotFoundException('Không tìm thấy lớp học')

    await this.prisma.$transaction(async (tx) => {
      await tx.attendance.updateMany({
        where: { makeupFor: { session: { classId } } },
        data: { makeupForId: null },
      })
      await tx.trainingConsultation.updateMany({
        where: { classId },
        data: { classId: null },
      })
      await tx.trainingClass.delete({ where: { id: classId } })
    })

    return {
      message: `Đã xóa lớp học ${existing.code} - ${existing.name}`,
    }
  }

  async enrollStudents(classId: number, dto: EnrollStudentsDto) {
    const cls = await this.prisma.trainingClass.findUnique({
      where: { id: classId },
      include: { enrollments: { where: { isActive: true } } },
    })
    if (!cls) throw new NotFoundException('Không tìm thấy lớp học')

    const uniqueIds = Array.from(new Set(dto.studentIds))
    const students = await this.prisma.studentProfile.findMany({
      where: { userId: { in: uniqueIds } },
      include: { user: true },
    })
    if (students.length !== uniqueIds.length) {
      throw new BadRequestException('Một số học viên không tồn tại')
    }

    const wrongMode = students.find((s) => s.branchId !== cls.branchId ||
      s.trainingMode !== cls.classType || s.groupType !== cls.groupType ||
      Boolean(s.isGaChien) !== Boolean(cls.isGaChien) ||
      (!cls.groupType && cls.classType === 'monthly' && s.audience !== cls.audience))
    if (wrongMode) {
      throw new BadRequestException(
        `Học viên ${wrongMode.studentCode} (${wrongMode.user.fullName}) phải cùng cơ sở và loại lớp`,
      )
    }

    const classDays = this.normalizeWeekdays(cls.weekdays)
    const chosenDays = this.normalizeWeekdays(dto.registeredWeekdays)
    const registeredWeekdays = chosenDays.length > 0 ? chosenDays : classDays
    const invalidDay = registeredWeekdays.find((d) => !classDays.includes(d))
    if (invalidDay !== undefined) {
      throw new BadRequestException(
        'Các thứ đăng ký học của học viên phải nằm trong lịch mở của lớp',
      )
    }

    const startDate = dto.startDate
      ? this.parseDateOnly(dto.startDate)
      : this.parseDateOnly(this.todayDateString())

    await this.prisma.$transaction(
      uniqueIds.map((studentId) =>
        this.prisma.classEnrollment.upsert({
          where: { classId_studentId: { classId, studentId } },
          update: {
            isActive: true,
            leftAt: null,
            registeredWeekdays,
            ...(dto.startDate ? { startDate } : {}),
          },
          create: {
            classId,
            studentId,
            isActive: true,
            registeredWeekdays,
            startDate,
          },
        }),
      ),
    )

    return this.getClassDetail(classId, { role: 'admin' })
  }

  async updateStudentEnrollment(classId: number, studentId: string, dto: UpdateEnrollmentDto) {
    const cls = await this.prisma.trainingClass.findUnique({ where: { id: classId } })
    if (!cls) throw new NotFoundException('Không tìm thấy lớp học')

    const enrollment = await this.prisma.classEnrollment.findUnique({
      where: { classId_studentId: { classId, studentId } },
    })
    if (!enrollment) throw new NotFoundException('Học viên chưa được xếp vào lớp này')

    const classDays = this.normalizeWeekdays(cls.weekdays)
    let registeredWeekdays: number[] | undefined
    if (dto.registeredWeekdays !== undefined) {
      const normalized = this.normalizeWeekdays(dto.registeredWeekdays)
      if (normalized.length === 0) {
        throw new BadRequestException('Vui lòng chọn ít nhất 1 thứ đăng ký đi học trong tuần')
      }
      const invalid = normalized.find((d) => !classDays.includes(d))
      if (invalid !== undefined) {
        throw new BadRequestException('Thứ đăng ký phải nằm trong các ngày hoạt động của lớp')
      }
      registeredWeekdays = normalized
    }

    await this.prisma.classEnrollment.update({
      where: { classId_studentId: { classId, studentId } },
      data: {
        ...(registeredWeekdays !== undefined && { registeredWeekdays }),
        ...(dto.startDate !== undefined && { startDate: this.parseDateOnly(dto.startDate) }),
      },
    })

    return this.getClassDetail(classId, { role: 'admin' })
  }

  async removeStudentFromClass(classId: number, studentId: string) {
    await this.prisma.classEnrollment.updateMany({
      where: { classId, studentId, isActive: true },
      data: { isActive: false, leftAt: new Date() },
    })
    return { message: 'Đã xóa học viên khỏi lớp' }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 5. SESSIONS, HEADCOUNT HISTORY, TIME-GATED OPEN & END-OF-SESSION FINALIZE
  // ═══════════════════════════════════════════════════════════════════════════

  private coachClassWhere(coachId: string): Prisma.TrainingClassWhereInput {
    return {
      OR: [{ coachId }, { classCoaches: { some: { coachId } } }],
    }
  }

  private async assertCoachOwnsClass(
    cls: { id?: number; coachId: string; classCoaches?: Array<{ coachId: string }> },
    user: any,
  ) {
    if (user.role !== 'coach') return
    if (cls.coachId === user.id) return
    if (cls.classCoaches?.some((cc) => cc.coachId === user.id)) return
    if (cls.id) {
      const link = await this.prisma.trainingClassCoach.findUnique({
        where: { classId_coachId: { classId: cls.id, coachId: user.id } },
        select: { classId: true },
      })
      if (link) return
    }
    throw new ForbiddenException('Bạn chỉ có quyền thao tác trên lớp mình phụ trách')
  }

  async listClassSessions(classId: number, query: { from?: string; to?: string }, user: any) {
    const cls = await this.prisma.trainingClass.findUnique({
      where: { id: classId },
      include: {
        enrollments: {
          where: { isActive: true },
          select: {
            studentId: true,
            isActive: true,
            registeredWeekdays: true,
            startDate: true,
            joinedAt: true,
          },
        },
      },
    })
    if (!cls) throw new NotFoundException('Không tìm thấy lớp học')
    await this.assertCoachOwnsClass(cls, user)

    const where: any = { classId }
    if (query.from || query.to) {
      where.sessionDate = {}
      if (query.from) where.sessionDate.gte = this.parseDateOnly(query.from)
      if (query.to) where.sessionDate.lte = this.parseDateOnly(query.to)
    }

    const [sessions, approvedLeaves] = await Promise.all([
      this.prisma.classSession.findMany({
        where,
        include: {
          takenBy: { select: { id: true, fullName: true } },
          attendances: true,
          makeupForSession: makeupOriginSelect,
        },
        orderBy: [{ sessionDate: 'desc' }, { timeStart: 'desc' }],
      }),
      this.prisma.studentLeaveRequest.findMany({
        where: { classId, status: 'approved' },
        select: { studentId: true, leaveDate: true },
      }),
    ])

    const hidePricing = user?.role === 'coach'

    return sessions.map((s) => {
      const dateStr = s.sessionDate.toISOString().slice(0, 10)
      const isFinalized = Boolean(s.finalizedAt || s.status === 'completed')

      const approvedSet = new Set(
        approvedLeaves
          .filter((lr) => lr.leaveDate.toISOString().slice(0, 10) === dateStr)
          .map((lr) => lr.studentId),
      )
      const liveHc = s.status === 'cancelled'
        ? { scheduledHeadcount: 0, approvedLeaveCount: 0, effectiveHeadcount: 0 }
        : this.computeClassHeadcountForDate(cls, dateStr, approvedSet, registrationDate(s))

      const scheduledHeadcount =
        isFinalized && s.scheduledHeadcount > 0
          ? s.scheduledHeadcount
          : liveHc.scheduledHeadcount
      const approvedLeaveCount =
        isFinalized && (s.scheduledHeadcount > 0 || s.approvedLeaveCount > 0)
          ? s.approvedLeaveCount
          : liveHc.approvedLeaveCount
      const effectiveHeadcount =
        isFinalized && s.scheduledHeadcount > 0
          ? s.effectiveHeadcount
          : liveHc.effectiveHeadcount

      const presentCount = s.attendances.filter((a) => a.status === 'present').length
      const lateCount = s.attendances.filter((a) => a.status === 'late').length
      const absentCount = s.attendances.filter(
        (a) => a.status === 'absent' || a.status === 'excused',
      ).length
      const makeupCount = s.attendances.filter(
        (a) => a.isMakeup && (a.status === 'present' || a.status === 'late'),
      ).length
      const extraCount = s.attendances.filter(
        (a) => a.isExtra && (a.status === 'present' || a.status === 'late'),
      ).length
      const extraRevenue = hidePricing
        ? 0
        : s.attendances
          .filter((a) => a.isExtra)
          .reduce((sum, a) => sum + this.toNumber(a.amount), 0)

      return {
        id: s.id,
        classId: s.classId,
        sessionDate: dateStr,
        sessionWeekday: s.sessionDate.getUTCDay(),
        timeStart: s.timeStart,
        timeEnd: s.timeEnd,
        status: s.status,
        isFinalized,
        finalizedAt: s.finalizedAt ?? (s.status === 'completed' ? s.takenAt : null),
        note: s.note,
        takenAt: s.takenAt,
        takenBy: s.takenBy,
        summary: {
          scheduledHeadcount,
          approvedLeaveCount,
          effectiveHeadcount,
          totalMarked: s.attendances.length,
          presentCount,
          lateCount,
          absentCount,
          excusedCount: 0,
          makeupCount,
          extraCount,
          totalRevenue: extraRevenue,
        },
      }
    })
  }

  async openOrGetSession(classId: number, dto: OpenSessionDto, user: any) {
    const dateStr = dto.sessionDate?.slice(0, 10) || this.todayDateString()
    const sessionDate = this.parseDateOnly(dateStr)
    const weekday = sessionDate.getUTCDay()
    const session = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM training_classes WHERE id = ${classId} FOR NO KEY UPDATE`
      const cls = await tx.trainingClass.findUnique({
        where: { id: classId }, include: { classCoaches: { select: { coachId: true } } },
      })
      if (!cls) throw new NotFoundException('Không tìm thấy lớp học')
      await this.assertCoachOwnsClass(cls, user)

      const override = await this.findClassSessionChange(tx, classId, sessionDate)
      this.assertClassSessionCanRun(override, sessionDate)
      const coachDay = override ? trainingSessionWeekday(override) : weekday
      const coachIds = trainingCoachesOnDay(cls, coachDay, trainingClassCoachIds(cls))
      if (user.role === 'coach' && !coachIds.includes(user.id)) {
        throw new ForbiddenException('Bạn không được phân công dạy buổi này')
      }
      const hours = trainingHoursOnDay(cls, weekday)
      const timeStart = override?.timeStart ?? (dto.timeStart || hours.timeStart)
      const timeEnd = override?.timeEnd ?? (dto.timeEnd || hours.timeEnd)
      const range = { timeStart, timeEnd, date: sessionDate }
      assertTrainingTime(range)
      const gate = this.evaluateSessionTimeGate(dateStr, timeStart, timeEnd, user.role)
      if (!gate.canOpen) {
        throw new ForbiddenException(gate.lockReason || 'Chưa đến giờ mở sổ điểm danh')
      }

      const existing = override ?? await tx.classSession.findUnique({
        where: { classId_sessionDate_timeStart: { classId, sessionDate, timeStart } },
      })
      if (existing) {
        return dto.note === undefined ? existing : tx.classSession.update({
          where: { id: existing.id },
          data: { note: dto.note },
        })
      }

      const scheduledCourt = trainingCourtOnDay(cls, weekday) ?? cls.courtId
      const courtId = dto.courtId ?? scheduledCourt
      if (dto.courtId) await this.requireClassCourt(tx, cls.branchId, courtId)
      const matchesClass = courtId === scheduledCourt && timeStart === hours.timeStart &&
        timeEnd === hours.timeEnd && this.normalizeWeekdays(cls.weekdays).includes(weekday)
      const scope = { courtId, coachIds, classId: matchesClass ? classId : undefined }
      // A regular attendance record can still be opened for a class that has already taken place.
      if (!matchesClass || !gate.hasEndedTime) {
        await lockTrainingResources(tx, scope)
        await assertTrainingScheduleAvailable(tx, scope, range)
      }
      return tx.classSession.create({
        data: {
          classId, courtId, sessionDate, timeStart, timeEnd,
          status: 'scheduled', note: dto.note ?? null,
        },
      })
    })

    return this.getSessionDetail(session.id, user)
  }

  async getSessionDetail(sessionId: string, user: any) {
    const session = await this.prisma.classSession.findUnique({
      where: { id: sessionId },
      include: {
        court: { select: { name: true } },
        makeupForSession: makeupOriginSelect,
        class: {
          include: {
            package: true,
            coach: { select: { id: true, fullName: true, username: true } },
            branch: { select: { id: true, name: true, code: true } },
            court: { select: { id: true, name: true } },
            enrollments: {
              where: { isActive: true },
              include: {
                student: {
                  include: {
                    user: true,
                    attendances: {
                      include: {
                        session: { select: { status: true, sessionDate: true } },
                        madeUpBy: { select: { id: true } },
                      },
                    },
                  },
                },
              },
              orderBy: { joinedAt: 'asc' },
            },
          },
        },
        takenBy: { select: { id: true, fullName: true } },
        attendances: {
          include: {
            student: { include: { user: true } },
            makeupFor: {
              include: { session: { include: { class: { select: { name: true } } } } },
            },
            madeUpBy: { select: { id: true } },
            statement: { select: { id: true, code: true, status: true } },
          },
        },
      },
    })

    if (!session) throw new NotFoundException('Không tìm thấy buổi học')
    await this.assertCoachOwnsClass(session.class, user)

    const hidePricing = user?.role === 'coach'
    const sessionDateStr = session.sessionDate.toISOString().slice(0, 10)
    const sessionDow = (registrationDate(session) ?? session.sessionDate).getUTCDay()
    const classDays = this.normalizeWeekdays(session.class.weekdays)
    const classType: 'monthly' | 'private' = session.class.classType || 'monthly'
    const audience: 'kid' | 'adult' = session.class.audience || 'kid'
    const extraFeeDefault = this.toNumber(session.class.extraSessionFee || DEFAULT_EXTRA_SESSION_FEE)

    const leaveRequests = await this.prisma.studentLeaveRequest.findMany({
      where: {
        classId: session.classId,
        leaveDate: session.sessionDate,
        status: { not: 'cancelled' },
      },
      include: {
        student: { include: { user: { select: { fullName: true } } } },
        reviewedBy: { select: { fullName: true, role: true } },
      },
      orderBy: { createdAt: 'desc' },
    })
    const approvedLeaveByStudent = new Map(
      leaveRequests.filter((lr) => lr.status === 'approved').map((lr) => [lr.studentId, lr]),
    )
    const pendingLeaveByStudent = new Map(
      leaveRequests.filter((lr) => lr.status === 'pending').map((lr) => [lr.studentId, lr]),
    )

    const attByStudent = new Map(session.attendances.map((a) => [a.studentId, a]))
    const roster: any[] = []
    const regularRosterIds = new Set<string>()

    for (const e of session.class.enrollments) {
      const regRaw = this.normalizeWeekdays(e.registeredWeekdays)
      const registeredWeekdays = regRaw.length > 0 ? regRaw : classDays
      const makeupWeekdays = classDays.filter((d) => !registeredWeekdays.includes(d))
      const enrollStartStr = this.toDateString(e.startDate ?? e.joinedAt)

      const isScheduledToday =
        classType === 'private'
          ? sessionDateStr >= enrollStartStr
          : registeredWeekdays.includes(sessionDow) && sessionDateStr >= enrollStartStr

      const att = attByStudent.get(e.studentId)
      if (!isScheduledToday && (!att || att.isMakeup || att.isExtra)) {
        continue
      }

      regularRosterIds.add(e.studentId)
      const approvedLeave = approvedLeaveByStudent.get(e.studentId)
      const pendingLeave = pendingLeaveByStudent.get(e.studentId)

      const pendingMakeupsCount = e.student.attendances.filter(
        (m) => m.needsMakeup && !m.isReserved && !m.madeUpBy && m.sessionId !== sessionId,
      ).length

      const privateAttended =
        classType === 'private'
          ? e.student.attendances.filter(
            (a) =>
              !a.isExtra &&
              (a.status === 'present' || a.status === 'late') &&
              a.session.status !== 'cancelled',
          ).length + (e.student.priorAttendedSessions ?? 0)
          : 0
      const privateQuota =
        classType === 'private' ? (e.student.packageTotalSessions ?? 10) : null

      const defaultStatus: 'present' | 'late' | 'absent' = approvedLeave
        ? 'absent'
        : att
          ? this.normalizeAttendanceStatus(att.status)
          : 'present'

      roster.push({
        studentId: e.studentId,
        studentCode: e.student.studentCode,
        fullName: e.student.user.fullName,
        guardianName: e.student.guardianName,
        guardianPhone: e.student.guardianPhone,
        trainingMode: e.student.trainingMode || classType,
        registeredWeekdays,
        makeupWeekdays,
        privateQuotaSessions: privateQuota,
        privateAttendedSessions: privateAttended,
        privateRemainingSessions:
          privateQuota !== null ? Math.max(0, privateQuota - privateAttended) : null,
        lockedPricePerSession: hidePricing ? 0 : this.toNumber(e.student.lockedPricePerSession),
        hasApprovedLeave: Boolean(approvedLeave),
        approvedLeaveReason: approvedLeave?.reason ?? null,
        hasPendingLeave: Boolean(pendingLeave),
        pendingLeaveId: pendingLeave?.id ?? null,
        isMakeup: false,
        makeupForId: null,
        makeupForInfo: null,
        isExtra: false,
        extraFeePaid: false,
        isReserved: att?.isReserved ?? (!session.makeupForSessionId && approvedLeave?.preference === 'reserve'),
        status: defaultStatus,
        marked: Boolean(att),
        chargeable: att ? att.chargeable : false,
        amount: hidePricing ? 0 : att ? this.toNumber(att.amount) : 0,
        note: att?.note ?? (approvedLeave ? `Nghỉ có đơn duyệt: ${approvedLeave.reason}` : ''),
        pendingMakeupsCount,
        reservedCredits: e.student.reservedCredits ?? 0,
        isBilled: Boolean(att?.statement && att.statement.status !== 'cancelled'),
        statementCode: att?.statement?.code ?? null,
      })
    }

    for (const att of session.attendances) {
      if (regularRosterIds.has(att.studentId)) continue
      roster.push({
        studentId: att.studentId,
        studentCode: att.student.studentCode,
        fullName: att.student.user.fullName,
        guardianName: att.student.guardianName,
        guardianPhone: att.student.guardianPhone,
        trainingMode: att.student.trainingMode || classType,
        registeredWeekdays: [],
        makeupWeekdays: [],
        privateQuotaSessions: att.student.packageTotalSessions ?? null,
        privateAttendedSessions: 0,
        privateRemainingSessions: null,
        lockedPricePerSession: hidePricing ? 0 : this.toNumber(att.student.lockedPricePerSession),
        hasApprovedLeave: false,
        approvedLeaveReason: null,
        hasPendingLeave: false,
        pendingLeaveId: null,
        isMakeup: att.isMakeup,
        makeupForId: att.makeupForId,
        makeupForInfo: att.makeupFor
          ? {
            id: att.makeupFor.id,
            missedDate: att.makeupFor.session.sessionDate.toISOString().slice(0, 10),
            missedClassName: att.makeupFor.session.class.name,
          }
          : null,
        isExtra: att.isExtra,
        extraFeePaid: att.extraFeePaid,
        isReserved: att.isReserved,
        status: this.normalizeAttendanceStatus(att.status),
        marked: true,
        chargeable: att.chargeable,
        amount: hidePricing ? 0 : this.toNumber(att.amount),
        note: att.note ?? '',
        pendingMakeupsCount: 0,
        reservedCredits: att.student.reservedCredits ?? 0,
        isBilled: Boolean(att.statement && att.statement.status !== 'cancelled'),
        statementCode: att?.statement?.code ?? null,
      })
    }

    const headcount = this.computeClassHeadcountForDate(
      session.class,
      sessionDateStr,
      new Set(approvedLeaveByStudent.keys()),
      registrationDate(session),
    )

    const rosterIds = new Set(roster.map((r) => r.studentId))
    const enrolledStudentIdSet = new Set(session.class.enrollments.map((e) => e.studentId))

    let eligibleMakeups: any[] = []
    let eligibleExtras: any[] = []

    if (classType === 'monthly') {
      const eligibleStudent: Prisma.StudentProfileWhereInput = {
        trainingMode: 'monthly',
        groupType: session.class.groupType,
        ...(!session.class.groupType && { audience }),
        status: 'active',
        ...(session.class.branch?.code && { branchId: session.class.branchId }),
      }
      const missedAttendances = await this.prisma.attendance.findMany({
        where: {
          needsMakeup: true,
          isReserved: false,
          madeUpBy: null,
          sessionId: { not: session.id },
          student: eligibleStudent,
        },
        include: {
          student: { include: { user: true } },
          session: { include: { class: { select: { id: true, code: true, name: true } } } },
        },
        orderBy: { session: { sessionDate: 'asc' } },
      })

      eligibleMakeups = missedAttendances
        .filter((m) => !rosterIds.has(m.studentId))
        .map((m) => ({
          missedAttendanceId: m.id,
          studentId: m.studentId,
          studentCode: m.student.studentCode,
          fullName: m.student.user.fullName,
          isSameClass: enrolledStudentIdSet.has(m.studentId),
          lockedPricePerSession: hidePricing ? 0 : this.toNumber(m.student.lockedPricePerSession),
          missedDate: m.session.sessionDate.toISOString().slice(0, 10),
          missedClassName: m.session.class.name,
          missedStatus: this.normalizeAttendanceStatus(m.status),
        }))
        .sort((a, b) => Number(b.isSameClass) - Number(a.isSameClass))

      const activeMonthlyStudents = await this.prisma.studentProfile.findMany({
        where: eligibleStudent,
        include: {
          user: { select: { fullName: true } },
          enrollments: {
            where: { isActive: true },
            include: { class: { select: { id: true, name: true } } },
          },
        },
        orderBy: { studentCode: 'asc' },
      })

      eligibleExtras = activeMonthlyStudents
        .filter((s) => !rosterIds.has(s.userId))
        .map((s) => {
          const sameClsEnroll = s.enrollments.find((e) => e.classId === session.classId)
          return {
            studentId: s.userId,
            studentCode: s.studentCode,
            fullName: s.user.fullName,
            isSameClass: Boolean(sameClsEnroll),
            registeredWeekdays: sameClsEnroll
              ? this.normalizeWeekdays(sameClsEnroll.registeredWeekdays)
              : [],
            extraFeeAmount: hidePricing ? 0 : extraFeeDefault,
          }
        })
        .sort((a, b) => Number(b.isSameClass) - Number(a.isSameClass))
    }

    const isFinalized = Boolean(session.finalizedAt || session.status === 'completed')
    const timeGate = this.evaluateSessionTimeGate(
      sessionDateStr,
      session.timeStart,
      session.timeEnd,
      user.role,
    )
    const gate = session.status === 'cancelled'
      ? { ...timeGate, canOpen: false, lockReason: 'Buổi học đã hủy.' }
      : timeGate

    return {
      id: session.id,
      classId: session.classId,
      sessionDate: sessionDateStr,
      sessionWeekday: session.sessionDate.getUTCDay(),
      timeStart: session.timeStart,
      timeEnd: session.timeEnd,
      status: session.status,
      isFinalized,
      finalizedAt: session.finalizedAt ?? (session.status === 'completed' ? session.takenAt : null),
      gate,
      headcount: {
        scheduledHeadcount: headcount.scheduledHeadcount,
        approvedLeaveCount: headcount.approvedLeaveCount,
        effectiveHeadcount: headcount.effectiveHeadcount,
      },
      note: session.note,
      takenAt: session.takenAt,
      takenBy: session.takenBy,
      class: {
        id: session.class.id,
        code: session.class.code,
        name: session.class.name,
        classType,
        audience,
        pricePerSession: hidePricing ? 0 : this.toNumber(session.class.pricePerSession),
        extraSessionFee: hidePricing ? 0 : extraFeeDefault,
        weekdays: classDays,
        packageName:
          (session.class.groupType || session.class.isGaChien ? null : session.class.package?.name) ??
          this.modeLabelVi(classType, audience, null, session.class.groupType, session.class.isGaChien),
        coachName: session.class.coach.fullName,
        branchName: session.class.branch.name,
        courtName: session.court?.name ?? session.class.court?.name ?? null,
      },
      roster,
      leaveRequests: leaveRequests.map((lr) => this.mapLeaveRequest(lr)),
      eligibleMakeups,
      eligibleExtras,
    }
  }

  /**
   * Lưu tạm hoặc Chốt điểm danh cuối buổi (`dto.finalize === true`):
   * - Kiểm tra đã đến giờ vào lớp đối với HLV (`evaluateSessionTimeGate`).
   * - Nếu buổi học đã Chốt cuối buổi (`isFinalized === true`), HLV không được sửa nữa (chỉ Admin sửa được).
   * - Cập nhật snapshot sĩ số (`scheduledHeadcount`, `approvedLeaveCount`, `effectiveHeadcount`) vào `ClassSession`.
   */
  async saveSessionAttendance(sessionId: string, dto: SaveSessionAttendanceDto, user: any) {
    const session = await this.prisma.classSession.findUnique({
      where: { id: sessionId },
      include: {
        makeupForSession: makeupOriginSelect,
        class: {
          include: {
            enrollments: {
              where: { isActive: true },
              select: {
                studentId: true,
                isActive: true,
                registeredWeekdays: true,
                startDate: true,
                joinedAt: true,
              },
            },
          },
        },
        attendances: {
          include: {
            statement: { select: { id: true, status: true } },
            madeUpBy: { select: { id: true } },
          },
        },
      },
    })
    if (!session) throw new NotFoundException('Không tìm thấy buổi học')
    await this.assertCoachOwnsClass(session.class, user)
    this.assertClassSessionCanRun(session, session.sessionDate)

    const dateStr = session.sessionDate.toISOString().slice(0, 10)
    const gate = this.evaluateSessionTimeGate(
      dateStr,
      session.timeStart,
      session.timeEnd,
      user.role,
    )
    if (!gate.canOpen) {
      throw new ForbiddenException(gate.lockReason || 'Chưa đến giờ mở sổ điểm danh')
    }

    const alreadyFinalized = Boolean(session.finalizedAt || session.status === 'completed')
    if (user.role === 'coach' && alreadyFinalized) {
      throw new ForbiddenException(
        'Sổ điểm danh của buổi học này đã được chốt cuối buổi. Vui lòng liên hệ Admin nếu cần điều chỉnh.',
      )
    }

    const classType: 'monthly' | 'private' = session.class.classType || 'monthly'
    const extraFeeDefault = this.toNumber(
      session.class.extraSessionFee || DEFAULT_EXTRA_SESSION_FEE,
    )

    const approvedLeaves = await this.prisma.studentLeaveRequest.findMany({
      where: {
        classId: session.classId,
        leaveDate: session.sessionDate,
        status: 'approved',
      },
    })
    const approvedLeaveMap = new Map(approvedLeaves.map((lr) => [lr.studentId, lr]))
    const hc = this.computeClassHeadcountForDate(
      session.class,
      dateStr,
      new Set(approvedLeaveMap.keys()),
      registrationDate(session),
    )

    const studentIds = Array.from(new Set(dto.items.map((i) => i.studentId)))
    const profiles = await this.prisma.studentProfile.findMany({
      where: { userId: { in: studentIds } },
    })
    const profileMap = new Map(profiles.map((p) => [p.userId, p]))
    if (profileMap.size !== studentIds.length) {
      throw new BadRequestException('Một số học viên trong danh sách điểm danh không hợp lệ')
    }

    const existingMap = new Map(session.attendances.map((a) => [a.studentId, a]))
    const shouldFinalize = Boolean(dto.finalize)

    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM training_classes WHERE id = ${session.classId} FOR NO KEY UPDATE`
      const current = await tx.classSession.findFirst({
        where: { id: sessionId, sessionDate: session.sessionDate, timeStart: session.timeStart, status: { not: 'cancelled' } },
        select: { id: true },
      })
      if (!current) throw new ConflictException('Buổi học đã được đổi lịch hoặc đã hủy. Vui lòng tải lại.')
      const incomingSet = new Set(studentIds)
      for (const oldAtt of session.attendances) {
        const isBilled = oldAtt.statement && oldAtt.statement.status !== 'cancelled'
        if ((oldAtt.isMakeup || oldAtt.isExtra) && !incomingSet.has(oldAtt.studentId) && !isBilled) {
          await tx.attendance.delete({ where: { id: oldAtt.id } })
        }
      }

      for (const item of dto.items) {
        const profile = profileMap.get(item.studentId)!
        const existing = existingMap.get(item.studentId)
        const isBilled = Boolean(existing?.statement && existing.statement.status !== 'cancelled')
        if (isBilled) continue

        // Nếu học viên có phiếu xin nghỉ đã duyệt cho buổi này -> giữ cố định trạng thái absent (đã trừ sĩ số)
        const approvedLeave = approvedLeaveMap.get(item.studentId)
        const effectiveStatus: 'present' | 'late' | 'absent' = approvedLeave
          ? 'absent'
          : this.normalizeAttendanceStatus(item.status)

        const isAttended = effectiveStatus === 'present' || effectiveStatus === 'late'
        const isMakeup = Boolean(item.isMakeup) && !item.isExtra
        const isExtra = Boolean(item.isExtra)

        if (existing && existing.madeUpBy && (isAttended || item.isReserved)) {
          throw new BadRequestException(
            `Học viên ${profile.studentCode} đã đi học bù cho buổi vắng này, không thể đổi sang Có mặt hoặc Bảo lưu.`,
          )
        }

        let makeupForId: string | null = null
        if (isMakeup && isAttended && item.makeupForId) {
          const missed = await tx.attendance.findUnique({
            where: { id: item.makeupForId },
            include: { madeUpBy: true },
          })
          if (!missed || missed.studentId !== item.studentId || !missed.needsMakeup || missed.isReserved) {
            throw new BadRequestException(
              `Buổi vắng cần học bù của học viên ${profile.studentCode} không hợp lệ`,
            )
          }
          if (missed.madeUpBy && missed.madeUpBy.id !== existing?.id) {
            throw new BadRequestException(
              `Buổi vắng này của học viên ${profile.studentCode} đã được học bù ở buổi khác`,
            )
          }
          makeupForId = missed.id
        }

        let unitPriceSnapshot = this.toNumber(profile.lockedPricePerSession)
        let amount = 0
        let chargeable = false
        let needsMakeup = false
        let isReserved = false
        let extraFeePaid = false

        if (isExtra) {
          unitPriceSnapshot = existing ? this.toNumber(existing.unitPriceSnapshot) : extraFeeDefault
          chargeable = isAttended
          amount = isAttended ? unitPriceSnapshot : 0
          extraFeePaid = isAttended
            ? user.role === 'coach' && existing
              ? existing.extraFeePaid
              : Boolean(item.extraFeePaid)
            : false
        } else if (classType === 'monthly') {
          if (isAttended) {
            chargeable = false
            amount = 0
            needsMakeup = false
            isReserved = false
          } else if (!isMakeup && !session.makeupForSessionId) {
            chargeable = false
            amount = 0
            isReserved = approvedLeave
              ? approvedLeave.preference === 'reserve'
              : Boolean(item.isReserved)
            needsMakeup = !isReserved
          }
        } else {
          chargeable = isAttended
          amount = 0
          needsMakeup = false
          isReserved = false
        }

        const wasReserved = Boolean(existing?.isReserved)
        if (!wasReserved && isReserved) {
          await tx.studentProfile.update({
            where: { userId: item.studentId },
            data: { reservedCredits: { increment: 1 } },
          })
        } else if (wasReserved && !isReserved) {
          const cur = await tx.studentProfile.findUnique({
            where: { userId: item.studentId },
            select: { reservedCredits: true },
          })
          await tx.studentProfile.update({
            where: { userId: item.studentId },
            data: { reservedCredits: Math.max(0, (cur?.reservedCredits ?? 1) - 1) },
          })
        }

        await tx.attendance.upsert({
          where: {
            sessionId_studentId: {
              sessionId,
              studentId: item.studentId,
            },
          },
          update: {
            status: effectiveStatus,
            isMakeup,
            makeupForId,
            needsMakeup,
            isReserved,
            isExtra,
            extraFeePaid,
            chargeable,
            unitPriceSnapshot,
            amount,
            note: item.note?.trim() || null,
            updatedById: user.id,
          },
          create: {
            sessionId,
            studentId: item.studentId,
            status: effectiveStatus,
            isMakeup,
            makeupForId,
            needsMakeup,
            isReserved,
            isExtra,
            extraFeePaid,
            chargeable,
            unitPriceSnapshot,
            amount,
            note: item.note?.trim() || null,
            updatedById: user.id,
          },
        })
      }

      const now = new Date()
      await tx.classSession.update({
        where: { id: sessionId },
        data: {
          scheduledHeadcount: hc.scheduledHeadcount,
          approvedLeaveCount: hc.approvedLeaveCount,
          effectiveHeadcount: hc.effectiveHeadcount,
          takenById: user.id,
          takenAt: now,
          ...(shouldFinalize && {
            status: 'completed',
            finalizedAt: now,
          }),
          ...(dto.sessionNote !== undefined && { note: dto.sessionNote?.trim() || null }),
        },
      })
    })

    return this.getSessionDetail(sessionId, user)
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 5B. STUDENT LEAVE REQUESTS (PHIẾU XIN NGHỈ PHÉP)
  // - Gửi thông báo về Admin
  // - Duyệt bởi Admin và HLV phụ trách lớp (khi duyệt -> trừ sĩ số buổi học)
  // - Chỉ Admin được hủy phiếu (kể cả đã duyệt); HLV tuyệt đối không được hủy!
  // ═══════════════════════════════════════════════════════════════════════════

  private mapLeaveRequest(lr: any) {
    return {
      id: lr.id,
      studentId: lr.studentId,
      studentCode: lr.student?.studentCode ?? '',
      studentName: lr.student?.user?.fullName ?? '',
      classId: lr.classId,
      className: lr.class?.name ?? '',
      classCode: lr.class?.code ?? '',
      timeStart: lr.class?.timeStart ?? '',
      timeEnd: lr.class?.timeEnd ?? '',
      leaveDate: lr.leaveDate.toISOString().slice(0, 10),
      reason: lr.reason,
      preference: lr.preference as 'makeup' | 'reserve',
      status: lr.status as 'pending' | 'approved' | 'rejected' | 'cancelled',
      reviewedBy: lr.reviewedBy
        ? { fullName: lr.reviewedBy.fullName, role: lr.reviewedBy.role }
        : null,
      reviewedAt: lr.reviewedAt,
      reviewNote: lr.reviewNote,
      cancelledBy: lr.cancelledBy ? { fullName: lr.cancelledBy.fullName } : null,
      cancelledAt: lr.cancelledAt,
      cancelNote: lr.cancelNote,
      createdAt: lr.createdAt,
    }
  }

  async listLeaveRequests(
    filters: { id?: string; classId?: number; status?: string; leaveDate?: string },
    user: any,
  ) {
    const where: any = {}
    if (filters.id) where.id = filters.id
    if (filters.classId) where.classId = Number(filters.classId)
    if (filters.status) where.status = filters.status
    if (filters.leaveDate) where.leaveDate = this.parseDateOnly(filters.leaveDate)

    if (user.role === 'student') {
      where.studentId = user.id
    } else if (user.role === 'coach') {
      where.class = this.coachClassWhere(user.id)
    }

    const list = await this.prisma.studentLeaveRequest.findMany({
      where,
      include: {
        student: { include: { user: { select: { fullName: true } } } },
        class: { select: { id: true, code: true, name: true, timeStart: true, timeEnd: true, coachId: true } },
        reviewedBy: { select: { fullName: true, role: true } },
        cancelledBy: { select: { fullName: true } },
      },
      orderBy: [{ createdAt: 'desc' }],
      take: 100,
    })

    return list.map((lr) => this.mapLeaveRequest(lr))
  }

  async createLeaveRequest(dto: CreateLeaveRequestDto, user: any) {
    const studentId = user.role === 'admin' && dto.studentId ? dto.studentId : user.id
    const enrollment = await this.prisma.classEnrollment.findUnique({
      where: { classId_studentId: { classId: dto.classId, studentId } },
      include: { class: true, student: { include: { user: true } } },
    })
    if (!enrollment || !enrollment.isActive) {
      throw new BadRequestException('Học viên không thuộc lớp học đã chọn')
    }

    const leaveDate = this.parseDateOnly(dto.leaveDate)
    const todayStr = this.todayDateString()
    if (user.role === 'student' && dto.leaveDate < todayStr) {
      throw new BadRequestException('Không thể gửi phiếu xin nghỉ cho ngày đã qua')
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM training_classes WHERE id = ${dto.classId} FOR NO KEY UPDATE`
      const change = await this.findClassSessionChange(tx, dto.classId, leaveDate)
      this.assertClassSessionCanRun(change, leaveDate)
      const dow = (registrationDate(change) ?? leaveDate).getUTCDay()
      const classDays = this.normalizeWeekdays(enrollment.class.weekdays)
      const regRaw = this.normalizeWeekdays(enrollment.registeredWeekdays)
      const regDays = regRaw.length > 0 ? regRaw : classDays
      if (enrollment.class.classType === 'monthly' && !regDays.includes(dow)) {
        throw new BadRequestException(
          'Ngày xin nghỉ không nằm trong lịch đi học cố định hàng tuần của bạn ở lớp này',
        )
      }

      const existingActive = await tx.studentLeaveRequest.findFirst({
        where: {
          studentId,
          classId: dto.classId,
          leaveDate,
          status: { in: ['pending', 'approved'] },
        },
      })
      if (existingActive) {
        throw new ConflictException('Đã có phiếu xin nghỉ cho buổi học ngày này')
      }

      const created = await tx.studentLeaveRequest.create({
        data: {
          studentId,
          classId: dto.classId,
          leaveDate,
          reason: dto.reason.trim(),
          preference: dto.preference || 'makeup',
          status: 'pending',
        },
        include: {
          student: { include: { user: { select: { fullName: true } } } },
          class: { select: { id: true, code: true, name: true, timeStart: true, timeEnd: true } },
          reviewedBy: { select: { fullName: true, role: true } },
          cancelledBy: { select: { fullName: true } },
        },
      })

      return this.mapLeaveRequest(created)
    })
  }

  /**
   * Duyệt hoặc Từ chối phiếu xin nghỉ (cả Admin và HLV phụ trách lớp đều được duyệt).
   * Khi duyệt (`approve`):
   * - Trừ trực tiếp sĩ số buổi học ngày đó (`approvedLeaveCount + 1`, `effectiveHeadcount - 1`).
   * - Nếu buổi học ngày đó đã mở, tự động ghi nhận học viên nghỉ phép (chờ học bù hoặc bảo lưu).
   */
  async reviewLeaveRequest(id: string, dto: ReviewLeaveRequestDto, user: any) {
    const lr = await this.prisma.studentLeaveRequest.findUnique({
      where: { id },
      include: {
        class: {
          include: {
            enrollments: {
              where: { isActive: true },
              select: {
                studentId: true,
                isActive: true,
                registeredWeekdays: true,
                startDate: true,
                joinedAt: true,
              },
            },
          },
        },
        student: true,
      },
    })
    if (!lr) throw new NotFoundException('Không tìm thấy phiếu xin nghỉ')
    await this.assertCoachOwnsClass(lr.class, user)

    if (lr.status !== 'pending') {
      throw new BadRequestException('Chỉ có thể duyệt hoặc từ chối phiếu đang chờ duyệt')
    }

    const nextStatus = dto.action === 'approve' ? 'approved' : 'rejected'
    const dateStr = lr.leaveDate.toISOString().slice(0, 10)

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM training_classes WHERE id = ${lr.classId} FOR NO KEY UPDATE`
      const change = await this.findClassSessionChange(tx, lr.classId, lr.leaveDate)
      this.assertClassSessionCanRun(change, lr.leaveDate)
      const res = await tx.studentLeaveRequest.update({
        where: { id, status: 'pending' },
        data: {
          status: nextStatus,
          reviewedById: user.id,
          reviewedAt: new Date(),
          reviewNote: dto.reviewNote?.trim() || null,
        },
        include: {
          student: { include: { user: { select: { fullName: true } } } },
          class: { select: { id: true, code: true, name: true, timeStart: true, timeEnd: true } },
          reviewedBy: { select: { fullName: true, role: true } },
          cancelledBy: { select: { fullName: true } },
        },
      })

      if (nextStatus === 'approved') {
        const allApproved = await tx.studentLeaveRequest.findMany({
          where: { classId: lr.classId, leaveDate: lr.leaveDate, status: 'approved' },
          select: { studentId: true },
        })
        const hc = this.computeClassHeadcountForDate(
          lr.class,
          dateStr,
          new Set(allApproved.map((x) => x.studentId)),
          registrationDate(change),
        )

        const existingSession = change ?? await tx.classSession.findFirst({
          where: { classId: lr.classId, sessionDate: lr.leaveDate, status: { not: 'cancelled' } },
        })
        if (existingSession) {
          await tx.classSession.update({
            where: { id: existingSession.id },
            data: {
              scheduledHeadcount: hc.scheduledHeadcount,
              approvedLeaveCount: hc.approvedLeaveCount,
              effectiveHeadcount: hc.effectiveHeadcount,
            },
          })

          const existingAtt = await tx.attendance.findUnique({
            where: {
              sessionId_studentId: {
                sessionId: existingSession.id,
                studentId: lr.studentId,
              },
            },
          })
          const isMonthlyLesson = lr.class.classType === 'monthly' && !existingSession.makeupForSessionId
          const isReserve = lr.preference === 'reserve' && isMonthlyLesson
          if (!existingAtt?.statementId) {
            if (!existingAtt?.isReserved && isReserve) {
              await tx.studentProfile.update({
                where: { userId: lr.studentId },
                data: { reservedCredits: { increment: 1 } },
              })
            }
            await tx.attendance.upsert({
              where: {
                sessionId_studentId: {
                  sessionId: existingSession.id,
                  studentId: lr.studentId,
                },
              },
              update: {
                status: 'absent',
                isReserved: isReserve,
                needsMakeup: isMonthlyLesson && !isReserve,
                chargeable: false,
                amount: 0,
                note: `Nghỉ phép đã duyệt: ${lr.reason}`,
                updatedById: user.id,
              },
              create: {
                sessionId: existingSession.id,
                studentId: lr.studentId,
                status: 'absent',
                isReserved: isReserve,
                needsMakeup: isMonthlyLesson && !isReserve,
                chargeable: false,
                unitPriceSnapshot: lr.student.lockedPricePerSession,
                amount: 0,
                note: `Nghỉ phép đã duyệt: ${lr.reason}`,
                updatedById: user.id,
              },
            })
          }
        }
      }

      return res
    })

    return this.mapLeaveRequest(updated)
  }

  /**
   * Hủy phiếu xin nghỉ (kể cả phiếu đã được duyệt `approved`):
   * - CHỈ ADMIN có quyền hủy; Huấn luyện viên gọi vào sẽ bị chặn `ForbiddenException`.
   * - Khi hủy phiếu đã duyệt: hoàn lại sĩ số buổi học hôm đó (`effectiveHeadcount + 1`).
   */
  async cancelLeaveRequest(id: string, dto: CancelLeaveRequestDto, user: any) {
    if (user.role !== 'admin') {
      throw new ForbiddenException(
        'Chỉ Quản trị viên (Admin) mới có quyền hủy phiếu xin nghỉ phép',
      )
    }

    const lr = await this.prisma.studentLeaveRequest.findUnique({
      where: { id },
      include: {
        class: {
          include: {
            enrollments: {
              where: { isActive: true },
              select: {
                studentId: true,
                isActive: true,
                registeredWeekdays: true,
                startDate: true,
                joinedAt: true,
              },
            },
          },
        },
      },
    })
    if (!lr) throw new NotFoundException('Không tìm thấy phiếu xin nghỉ')
    if (lr.status === 'cancelled') {
      throw new BadRequestException('Phiếu xin nghỉ này đã được hủy trước đó')
    }

    const wasApproved = lr.status === 'approved'
    const dateStr = lr.leaveDate.toISOString().slice(0, 10)

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM training_classes WHERE id = ${lr.classId} FOR NO KEY UPDATE`
      const change = await this.findClassSessionChange(tx, lr.classId, lr.leaveDate)
      this.assertClassSessionCanRun(change, lr.leaveDate)
      const res = await tx.studentLeaveRequest.update({
        where: { id, status: lr.status },
        data: {
          status: 'cancelled',
          cancelledById: user.id,
          cancelledAt: new Date(),
          cancelNote: dto.cancelNote?.trim() || 'Admin đã hủy phiếu xin nghỉ',
        },
        include: {
          student: { include: { user: { select: { fullName: true } } } },
          class: { select: { id: true, code: true, name: true, timeStart: true, timeEnd: true } },
          reviewedBy: { select: { fullName: true, role: true } },
          cancelledBy: { select: { fullName: true } },
        },
      })

      if (wasApproved) {
        const remainingApproved = await tx.studentLeaveRequest.findMany({
          where: { classId: lr.classId, leaveDate: lr.leaveDate, status: 'approved' },
          select: { studentId: true },
        })
        const hc = this.computeClassHeadcountForDate(
          lr.class,
          dateStr,
          new Set(remainingApproved.map((x) => x.studentId)),
          registrationDate(change),
        )

        const existingSession = change ?? await tx.classSession.findFirst({
          where: { classId: lr.classId, sessionDate: lr.leaveDate, status: { not: 'cancelled' } },
        })
        if (existingSession) {
          await tx.classSession.update({
            where: { id: existingSession.id },
            data: {
              scheduledHeadcount: hc.scheduledHeadcount,
              approvedLeaveCount: hc.approvedLeaveCount,
              effectiveHeadcount: hc.effectiveHeadcount,
            },
          })

          const existingAtt = await tx.attendance.findUnique({
            where: {
              sessionId_studentId: {
                sessionId: existingSession.id,
                studentId: lr.studentId,
              },
            },
            include: { madeUpBy: true },
          })
          if (existingAtt && !existingAtt.statementId && !existingAtt.madeUpBy) {
            if (existingAtt.isReserved) {
              const cur = await tx.studentProfile.findUnique({
                where: { userId: lr.studentId },
                select: { reservedCredits: true },
              })
              await tx.studentProfile.update({
                where: { userId: lr.studentId },
                data: { reservedCredits: Math.max(0, (cur?.reservedCredits ?? 1) - 1) },
              })
            }
            if (existingSession.status !== 'completed') {
              await tx.attendance.delete({ where: { id: existingAtt.id } })
            }
          }
        }
      }

      return res
    })

    return this.mapLeaveRequest(updated)
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 6. MONTHLY CALENDAR TUITION & PRIVATE PACKAGE BILLING + SEPAY
  // ═══════════════════════════════════════════════════════════════════════════

  private mapStatement(st: any) {
    const mode: 'monthly' | 'private' = st.billingType || st.student?.trainingMode || 'monthly'
    const audience: 'kid' | 'adult' = st.student?.audience || 'kid'
    return {
      id: st.id,
      code: st.code,
      studentId: st.studentId,
      studentCode: st.student?.studentCode ?? '',
      studentName: st.student?.user?.fullName ?? '',
      guardianName: st.student?.guardianName ?? null,
      guardianPhone: st.student?.guardianPhone ?? null,
      billingType: mode,
      packageName:
        (st.student?.isGaChien ? null : st.student?.package?.name) ??
        this.modeLabelVi(mode, audience, st.student?.packageTotalSessions, st.student?.groupType, st.student?.isGaChien),
      periodMonth: st.periodMonth,
      scheduledSessions: st.scheduledSessions ?? 0,
      scheduledDates: Array.isArray(st.scheduledDates) ? st.scheduledDates : [],
      attendedCount: st.attendedCount,
      makeupCount: st.makeupCount,
      absentCount: st.absentCount,
      extraSessionsCount: st.extraSessionsCount ?? 0,
      extraSessionsAmount: this.toNumber(st.extraSessionsAmount),
      reservedDeductedCount: st.reservedDeductedCount ?? 0,
      tuitionCreditApplied: this.toNumber(st.tuitionCreditApplied),
      cancelledSessionsAfterPayment: st.cancelledSessionsAfterPayment ?? 0,
      baseTuitionAmount: this.toNumber(st.baseTuitionAmount ?? st.totalAmount),
      carryoverAmount: this.toNumber(st.carryoverAmount),
      carriedOverToMonth: st.carriedOverToMonth ?? null,
      unitPriceSnapshot: this.toNumber(st.unitPriceSnapshot),
      totalAmount: this.toNumber(st.totalAmount),
      status: st.status,
      paymentMethod: st.paymentMethod,
      note: st.note,
      issuedAt: st.issuedAt,
      paidAt: st.paidAt,
      transferContent: st.transferContent ?? null,
      hasReceipt: Boolean(st.receipt),
      invoice: st.invoice
        ? {
          id: st.invoice.id,
          code: st.invoice.code,
          status: st.invoice.status,
          totalSnapshot: this.toNumber(st.invoice.totalSnapshot),
        }
        : null,
    }
  }

  private buildStudentMonthCalculation(s: any, month: string, applyReserved = true) {
    const mode: 'monthly' | 'private' = s.trainingMode || 'monthly'
    const audience: 'kid' | 'adult' = s.audience || s.package?.audience || 'kid'
    const unitPrice = this.toNumber(s.lockedPricePerSession)
    const tuitionCredit = this.toNumber(s.tuitionCredit)

    const attended = s.attendances.filter(
      (a: any) => !a.isExtra && (a.status === 'present' || a.status === 'late'),
    )
    const makeups = attended.filter((a: any) => a.isMakeup)
    const absents = s.attendances.filter(
      (a: any) => !a.isMakeup && !a.isExtra && (a.status === 'absent' || a.status === 'excused'),
    )
    const extraAttended = s.attendances.filter(
      (a: any) => a.isExtra && (a.status === 'present' || a.status === 'late'),
    )
    const extraPaidAtCourt = extraAttended.filter((a: any) => a.extraFeePaid)
    const extraUnpaid = extraAttended.filter((a: any) => !a.extraFeePaid)
    const extraUnpaidAmount = extraUnpaid.reduce(
      (sum: number, a: any) => sum + this.toNumber(a.amount),
      0,
    )
    const extraPaidAmount = extraPaidAtCourt.reduce(
      (sum: number, a: any) => sum + this.toNumber(a.amount),
      0,
    )

    if (mode === 'monthly') {
      const calc = this.computeScheduledDatesForMonth(
        month,
        (s.enrollments || []).map((e: any) => ({
          classId: e.classId,
          className: e.class?.name,
          classWeekdays: e.class?.weekdays,
          registeredWeekdays: e.registeredWeekdays,
          startDate: e.startDate,
          joinedAt: e.joinedAt,
          leftAt: e.leftAt,
          isActive: e.isActive,
          cancelledDates: this.cancelledBillingDates(e.class?.sessions),
        })),
        s.startDate,
      )
      const reservedDeductedCount = applyReserved
        ? Math.min(s.reservedCredits ?? 0, calc.scheduledSessions)
        : 0
      const billableSessions = Math.max(0, calc.scheduledSessions - reservedDeductedCount)
      const baseTuitionAmount = billableSessions * unitPrice
      const tuitionCreditApplied = Math.min(tuitionCredit, baseTuitionAmount + extraUnpaidAmount)
      const estimatedTotal = baseTuitionAmount + extraUnpaidAmount - tuitionCreditApplied

      return {
        mode,
        audience,
        programLabel: this.modeLabelVi(mode, audience, null, s.groupType, s.isGaChien),
        scheduledSessions: calc.scheduledSessions,
        scheduledDates: calc.scheduledDates,
        scheduleBreakdown: calc.breakdownByClass,
        midMonthApplied: calc.midMonthApplied,
        effectiveStartDate: calc.effectiveStartDate,
        reservedDeductedCount,
        tuitionCreditApplied,
        baseTuitionAmount,
        attendedCount: attended.length,
        makeupCount: makeups.length,
        absentCount: absents.length,
        extraSessionsCount: extraAttended.length,
        extraPaidCount: extraPaidAtCourt.length,
        extraPaidAmount,
        extraUnpaidCount: extraUnpaid.length,
        extraSessionsAmount: extraUnpaidAmount,
        unitPrice,
        estimatedTotal,
      }
    } else {
      const packageStart = getBusinessNowParts(new Date(s.packageStartedAt ?? s.createdAt)).dateToken
      const pkgStartMonth = packageStart.slice(0, 7)
      const quota = s.packageTotalSessions ?? 10
      const shouldBillPackageThisMonth = pkgStartMonth === month
      const scheduledSessions = shouldBillPackageThisMonth ? quota : 0
      const baseTuitionAmount = scheduledSessions * unitPrice
      const tuitionCreditApplied = Math.min(tuitionCredit, baseTuitionAmount + extraUnpaidAmount)
      const estimatedTotal = baseTuitionAmount + extraUnpaidAmount - tuitionCreditApplied

      return {
        mode,
        audience,
        programLabel: this.modeLabelVi(mode, audience, quota),
        scheduledSessions,
        scheduledDates: [] as string[],
        scheduleBreakdown: [],
        midMonthApplied: false,
        effectiveStartDate: packageStart,
        reservedDeductedCount: 0,
        tuitionCreditApplied,
        baseTuitionAmount,
        attendedCount: attended.length,
        makeupCount: 0,
        absentCount: absents.length,
        extraSessionsCount: extraAttended.length,
        extraPaidCount: extraPaidAtCourt.length,
        extraPaidAmount,
        extraUnpaidCount: extraUnpaid.length,
        extraSessionsAmount: extraUnpaidAmount,
        unitPrice,
        estimatedTotal,
      }
    }
  }

  async getDecemberBillingRolloverStatus(fromMonth = '2026-11') {
    const sourceMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(fromMonth) ? fromMonth : '2026-11'
    const targetMonth = this.nextMonthString(sourceMonth)
    const outstanding = await this.prisma.tuitionStatement.aggregate({
      where: {
        periodMonth: sourceMonth,
        totalAmount: { gt: 0 },
        status: { notIn: ['paid', 'cancelled'] },
        carriedOverToMonth: null,
      },
      _count: { _all: true },
      _sum: { totalAmount: true },
    })

    return {
      fromMonth: sourceMonth,
      toMonth: targetMonth,
      unpaidCount: outstanding._count._all,
      unpaidAmount: Number(outstanding._sum.totalAmount ?? 0),
    }
  }

  async confirmDecemberBillingRollover(
    fromMonth = '2026-11',
    toMonth?: string,
    applyReservedCredits = true,
  ) {
    const sourceMonth = /^\d{4}-(0[1-9]|1[0-2])$/.test(fromMonth) ? fromMonth : '2026-11'
    const targetMonth =
      toMonth && /^\d{4}-(0[1-9]|1[0-2])$/.test(toMonth)
        ? toMonth
        : this.nextMonthString(sourceMonth)

    const { start, endExclusive } = this.monthDateRange(targetMonth)

    const students = await this.prisma.studentProfile.findMany({
      where: {
        OR: [
          { status: 'active', startDate: { lt: endExclusive } },
          {
            status: 'active',
            statements: {
              some: { periodMonth: sourceMonth, status: { not: 'cancelled' } },
            },
          },
          {
            statements: {
              some: {
                periodMonth: sourceMonth,
                status: { notIn: ['paid', 'cancelled'] },
                totalAmount: { gt: 0 },
                carriedOverToMonth: null,
              },
            },
          },
        ],
      },
      include: {
        user: { select: { fullName: true, phone: true, email: true } },
        package: { select: billingPackageSelect },
        enrollments: { select: billingEnrollmentSelect(start, endExclusive) },
        attendances: {
          where: { session: { sessionDate: { gte: start, lt: endExclusive }, status: { not: 'cancelled' } } },
          select: billingAttendanceSelect,
        },
        statements: {
          where: { periodMonth: { in: [sourceMonth, targetMonth] } },
          include: { invoice: { select: billingInvoiceSelect } },
        },
        branch: { select: { code: true, name: true } },
      },
      orderBy: { studentCode: 'asc' },
    })

    const codePrefix = `BKHP-${targetMonth.replace('-', '')}-`
    let rolledOverCount = 0
    let carriedOverDebtCount = 0
    let carriedOverDebtAmount = 0

    for (const s of students) {
      const result = await this.prisma.$transaction(async (tx) => {
        await this.lockTuitionMonth(tx, targetMonth)
        await tx.$queryRaw`SELECT user_id FROM student_profiles WHERE user_id = ${s.userId}::uuid FOR NO KEY UPDATE`

        const relevant = await tx.studentProfile.findUnique({
          where: { userId: s.userId },
          select: {
            tuitionCredit: true,
            reservedCredits: true,
            enrollments: { select: billingEnrollmentSelect(start, endExclusive) },
            attendances: {
              where: { session: { sessionDate: { gte: start, lt: endExclusive }, status: { not: 'cancelled' } } },
              select: billingAttendanceSelect,
            },
            statements: {
              where: { periodMonth: { in: [sourceMonth, targetMonth] } },
              include: { invoice: { select: billingInvoiceSelect } },
            },
          },
        })
        const snapshot = { ...s, ...relevant }
        const prevSt = snapshot.statements.find((st) => st.periodMonth === sourceMonth) ?? null
        const targetSt = snapshot.statements.find((st) => st.periodMonth === targetMonth) ?? null

        const prevUnpaid =
          prevSt &&
          prevSt.status !== 'paid' &&
          prevSt.status !== 'cancelled' &&
          !prevSt.carriedOverToMonth &&
          this.toNumber(prevSt.totalAmount) > 0
            ? prevSt
            : null

        const carryoverAmount = prevUnpaid ? this.toNumber(prevUnpaid.totalAmount) : 0

        // Case 1: Target month statement already exists (non-cancelled)
        if (targetSt && targetSt.status !== 'cancelled') {
          if (carryoverAmount > 0 && targetSt.status !== 'paid') {
            const newCarryover = this.toNumber(targetSt.carryoverAmount) + carryoverAmount
            const newTotal = this.toNumber(targetSt.totalAmount) + carryoverAmount
            const debtNote = `Cộng dồn nợ kỳ ${sourceMonth}: ${carryoverAmount.toLocaleString('vi-VN')}đ`
            await tx.tuitionStatement.update({
              where: { id: targetSt.id },
              data: {
                carryoverAmount: newCarryover,
                totalAmount: newTotal,
                note: targetSt.note ? `${targetSt.note} | ${debtNote}` : debtNote,
              },
            })
            if (targetSt.invoice && targetSt.invoice.status === 'unpaid') {
              await tx.invoice.update({
                where: { id: targetSt.invoice.id },
                data: {
                  subtotalSnapshot: newTotal,
                  totalSnapshot: newTotal,
                },
              })
              await tx.invoiceItem.create({
                data: {
                  invoiceId: targetSt.invoice.id,
                  description: `Nợ học phí kỳ ${sourceMonth} chuyển sang`,
                  quantity: 1,
                  unitPriceSnapshot: carryoverAmount,
                  lineTotalSnapshot: carryoverAmount,
                },
              })
            }
            if (prevUnpaid) {
              await tx.tuitionStatement.update({
                where: { id: prevUnpaid.id },
                data: {
                  carriedOverToMonth: targetMonth,
                  note: prevUnpaid.note
                    ? `${prevUnpaid.note} | Đã cộng dồn sang ${targetMonth}`
                    : `Đã cộng dồn sang ${targetMonth}`,
                },
              })
            }
            return { rolled: true, carried: carryoverAmount }
          }
          return { rolled: false, carried: 0 }
        }

        // Case 2: Create/re-issue target month statement
        const calc = this.buildStudentMonthCalculation(snapshot, targetMonth, applyReservedCredits)
        const totalAmount = calc.estimatedTotal + carryoverAmount
        const unitPrice = calc.unitPrice
        const status: 'issued' | 'paid' =
          totalAmount === 0 && calc.scheduledSessions > 0 ? 'paid' : 'issued'
        const paidAt = status === 'paid' ? new Date() : null

        if (calc.reservedDeductedCount > 0 || calc.tuitionCreditApplied > 0) {
          await tx.studentProfile.update({
            where: {
              userId: s.userId,
              ...(calc.reservedDeductedCount > 0 && { reservedCredits: { gte: calc.reservedDeductedCount } }),
              ...(calc.tuitionCreditApplied > 0 && { tuitionCredit: { gte: calc.tuitionCreditApplied } }),
            },
            data: {
              ...(calc.reservedDeductedCount > 0 && { reservedCredits: { decrement: calc.reservedDeductedCount } }),
              ...(calc.tuitionCreditApplied > 0 && { tuitionCredit: { decrement: calc.tuitionCreditApplied } }),
            },
          })
        }

        const studentStatementCode = `${codePrefix}${s.studentCode}`
        const stCode =
          studentStatementCode.length <= 30
            ? studentStatementCode
            : `${codePrefix}${randomBytes(9).toString('hex')}`

        const debtNote =
          carryoverAmount > 0
            ? `Cộng dồn nợ kỳ ${sourceMonth}: ${carryoverAmount.toLocaleString('vi-VN')}đ`
            : null

        const statementData = {
          billingType: calc.mode,
          scheduledSessions: calc.scheduledSessions,
          scheduledDates: calc.scheduledDates,
          attendedCount: calc.attendedCount,
          makeupCount: calc.makeupCount,
          absentCount: calc.absentCount,
          extraSessionsCount: calc.extraSessionsCount,
          extraSessionsAmount: calc.extraSessionsAmount,
          reservedDeductedCount: calc.reservedDeductedCount,
          tuitionCreditApplied: calc.tuitionCreditApplied,
          cancelledSessionsAfterPayment: 0,
          baseTuitionAmount: calc.baseTuitionAmount,
          carryoverAmount,
          unitPriceSnapshot: unitPrice,
          totalAmount,
          status,
          paidAt,
          note: debtNote,
        } satisfies Prisma.TuitionStatementUpdateInput

        const statement = targetSt
          ? await tx.tuitionStatement.update({
              where: { id: targetSt.id, status: 'cancelled' },
              data: {
                ...statementData,
                issuedAt: new Date(),
              },
            })
          : await tx.tuitionStatement.create({
              data: {
                code: stCode,
                studentId: s.userId,
                periodMonth: targetMonth,
                ...statementData,
              },
            })

        if (snapshot.attendances.length > 0) {
          await tx.attendance.updateMany({
            where: { id: { in: snapshot.attendances.map((a) => a.id) } },
            data: { statementId: statement.id },
          })
        }

        if (totalAmount > 0) {
          const customerPhone = (s.guardianPhone || s.user.phone || '0900000000').slice(0, 15)
          const itemDesc =
            calc.mode === 'private'
              ? `Học phí gói lớp riêng ${calc.scheduledSessions} buổi - ${s.studentCode}`
              : `Học phí tháng ${targetMonth} - ${s.studentCode} (${calc.scheduledSessions} buổi theo lịch${calc.reservedDeductedCount > 0 ? `, trừ ${calc.reservedDeductedCount} buổi bảo lưu` : ''}${calc.extraUnpaidCount > 0 ? `, +${calc.extraUnpaidCount} buổi phát sinh` : ''}${carryoverAmount > 0 ? `, +nợ kỳ ${sourceMonth}` : ''})`
          const itemQty = Math.max(
            1,
            calc.scheduledSessions - calc.reservedDeductedCount + calc.extraUnpaidCount,
          )

          if (targetSt?.invoice) {
            await tx.invoice.update({
              where: { id: targetSt.invoice.id },
              data: {
                subtotalSnapshot: totalAmount,
                totalSnapshot: totalAmount,
                status: 'unpaid',
                customerName: s.user.fullName,
                customerPhone,
              },
            })
            await tx.invoiceItem.deleteMany({ where: { invoiceId: targetSt.invoice.id } })
            await tx.invoiceItem.create({
              data: {
                invoiceId: targetSt.invoice.id,
                description: itemDesc,
                quantity: itemQty,
                unitPriceSnapshot: unitPrice,
                lineTotalSnapshot: totalAmount,
              },
            })
          } else {
            const invoiceCode = await this.generateInvoiceCode(tx)
            await tx.invoice.create({
              data: {
                code: invoiceCode,
                tuitionStatementId: statement.id,
                customerName: s.user.fullName,
                customerPhone,
                customerEmail: s.user.email,
                subtotalSnapshot: totalAmount,
                totalSnapshot: totalAmount,
                paymentMethod: 'sepay',
                status: 'unpaid',
                items: {
                  create: [
                    {
                      description: itemDesc,
                      quantity: itemQty,
                      unitPriceSnapshot: unitPrice,
                      lineTotalSnapshot: totalAmount,
                    },
                  ],
                },
              },
            })
          }
        }

        if (prevUnpaid) {
          await tx.tuitionStatement.update({
            where: { id: prevUnpaid.id },
            data: {
              carriedOverToMonth: targetMonth,
              note: prevUnpaid.note
                ? `${prevUnpaid.note} | Đã cộng dồn sang ${targetMonth}`
                : `Đã cộng dồn sang ${targetMonth}`,
            },
          })
        }

        return { rolled: true, carried: carryoverAmount }
      })

      if (result.rolled) rolledOverCount += 1
      if (result.carried > 0) {
        carriedOverDebtCount += 1
        carriedOverDebtAmount += result.carried
      }
    }

    return {
      fromMonth: sourceMonth,
      month: targetMonth,
      rolledOverCount,
      carriedOverDebtCount,
      carriedOverDebtAmount,
    }
  }

  async previewMonthlyBilling(month: string, tableOnly = false) {
    const { start, endExclusive } = this.monthDateRange(month)
    const actualStatement: Prisma.TuitionStatementWhereInput = {
      periodMonth: month, status: { not: 'cancelled' }, totalAmount: { gt: 0 },
    }
    const useActualStatementsOnly = month < this.currentMonthString() ||
      Boolean(await this.prisma.tuitionStatement.findFirst({ where: actualStatement, select: { id: true } }))

    const students = await this.prisma.studentProfile.findMany({
      where: useActualStatementsOnly
        ? {
          statements: {
            some: actualStatement,
          },
        }
        : {
          status: 'active',
          startDate: { lt: endExclusive },
        },
      include: {
        user: { select: { fullName: true } },
        package: { select: billingPackageSelect },
        enrollments: { select: billingEnrollmentSelect(start, endExclusive) },
        attendances: {
          where: { session: { sessionDate: { gte: start, lt: endExclusive } } },
          select: billingAttendanceSelect,
        },
        statements: {
          where: actualStatement,
          omit: { scheduledDates: tableOnly },
          include: { invoice: { select: billingInvoiceSelect }, receipt: { select: { statementId: true } } },
        },
        branch: { select: { code: true, name: true } },
      },
      orderBy: { studentCode: 'asc' },
    })

    const rows = students.map((s) => {
      const existingSt = s.statements[0] ?? null
      const calc = this.buildStudentMonthCalculation(s, month, !existingSt)

      return {
        studentId: s.userId,
        studentCode: s.studentCode,
        fullName: s.user.fullName,
        guardianName: s.guardianName,
        guardianPhone: s.guardianPhone,
        trainingMode: calc.mode,
        audience: s.audience,
        groupType: s.groupType,
        isGaChien: s.isGaChien,
        transferContent: tuitionTransferContent(s, month),
        packageName: calc.programLabel,
        lockedPricePerSession: calc.unitPrice,
        scheduledSessions: existingSt ? existingSt.scheduledSessions : calc.scheduledSessions,
        scheduledDates:
          existingSt && Array.isArray(existingSt.scheduledDates)
            ? (existingSt.scheduledDates as string[])
            : calc.scheduledDates,
        scheduleBreakdown: calc.scheduleBreakdown,
        midMonthApplied: calc.midMonthApplied,
        effectiveStartDate: calc.effectiveStartDate,
        reservedCreditsAvailable: s.reservedCredits ?? 0,
        reservedDeductedCount: existingSt
          ? existingSt.reservedDeductedCount
          : calc.reservedDeductedCount,
        tuitionCreditApplied: existingSt ? this.toNumber(existingSt.tuitionCreditApplied) : calc.tuitionCreditApplied,
        attendedCount: calc.attendedCount,
        makeupCount: calc.makeupCount,
        absentCount: calc.absentCount,
        extraSessionsCount: existingSt
          ? Math.max(existingSt.extraSessionsCount, calc.extraSessionsCount)
          : calc.extraSessionsCount,
        extraPaidCount: calc.extraPaidCount,
        extraPaidAmount: calc.extraPaidAmount,
        extraUnpaidCount: existingSt
          ? Math.max(existingSt.extraSessionsCount - calc.extraPaidCount, calc.extraUnpaidCount)
          : calc.extraUnpaidCount,
        extraSessionsAmount: existingSt
          ? Math.max(this.toNumber(existingSt.extraSessionsAmount), calc.extraSessionsAmount)
          : calc.extraSessionsAmount,
        baseTuitionAmount: existingSt
          ? this.toNumber(existingSt.baseTuitionAmount)
          : calc.baseTuitionAmount,
        estimatedTotal: existingSt ? this.toNumber(existingSt.totalAmount) : calc.estimatedTotal,
        statement: existingSt ? this.mapStatement({ ...existingSt, student: s }) : null,
      }
    })

    const totalAmount = rows.reduce((sum, r) => sum + r.estimatedTotal, 0)
    const paidRows = rows.filter((r) => r.statement?.status === 'paid')
    const unpaidRows = rows.filter((r) => r.statement && r.statement.status !== 'paid')
    const paidAmount = paidRows.reduce((sum, r) => sum + (r.statement?.totalAmount ?? 0), 0)

    const summary = {
      month,
      totalStudents: rows.length,
      paidCount: paidRows.length,
      unpaidCount: unpaidRows.length,
      totalScheduledSessions: rows.reduce((sum, r) => sum + r.scheduledSessions, 0),
      totalAttendedSessions: rows.reduce((sum, r) => sum + r.attendedCount, 0),
      totalMakeupSessions: rows.reduce((sum, r) => sum + r.makeupCount, 0),
      totalAbsentSessions: rows.reduce((sum, r) => sum + r.absentCount, 0),
      totalExtraSessions: rows.reduce((sum, r) => sum + r.extraSessionsCount, 0),
      totalExtraPaidAtCourt: rows.reduce((sum, r) => sum + r.extraPaidAmount, 0),
      totalAmount,
      paidAmount,
      unpaidAmount: Math.max(0, totalAmount - paidAmount),
    }

    return {
      summary,
      items: tableOnly ? rows.map((row) => ({
        studentId: row.studentId,
        studentCode: row.studentCode,
        fullName: row.fullName,
        trainingMode: row.trainingMode,
        audience: row.audience,
        groupType: row.groupType,
        isGaChien: row.isGaChien,
        transferContent: row.transferContent,
        packageName: row.packageName,
        lockedPricePerSession: row.lockedPricePerSession,
        scheduledSessions: row.scheduledSessions,
        scheduleBreakdown: row.scheduleBreakdown.map(({ classId, className, registeredWeekdays }) =>
          ({ classId, className, registeredWeekdays })),
        midMonthApplied: row.midMonthApplied,
        effectiveStartDate: row.effectiveStartDate,
        reservedDeductedCount: row.reservedDeductedCount,
        tuitionCreditApplied: row.tuitionCreditApplied,
        attendedCount: row.attendedCount,
        makeupCount: row.makeupCount,
        absentCount: row.absentCount,
        extraSessionsCount: row.extraSessionsCount,
        extraUnpaidCount: row.extraUnpaidCount,
        estimatedTotal: row.estimatedTotal,
        statement: row.statement && {
          id: row.statement.id,
          studentName: row.statement.studentName,
          studentCode: row.statement.studentCode,
          periodMonth: row.statement.periodMonth,
          totalAmount: row.statement.totalAmount,
          status: row.statement.status,
          paymentMethod: row.statement.paymentMethod,
          paidAt: row.statement.paidAt,
          transferContent: row.statement.transferContent,
          hasReceipt: row.statement.hasReceipt,
          invoice: row.statement.invoice,
        },
      })) : rows,
    }
  }

  async generateStatements(dto: GenerateStatementsDto, includeStatements = true) {
    const { start, endExclusive } = this.monthDateRange(dto.month)
    const students = await this.prisma.studentProfile.findMany({
      where: {
        ...(dto.studentIds?.length ? { userId: { in: dto.studentIds } } : { status: 'active' }),
        statements: { none: { periodMonth: dto.month, status: { not: 'cancelled' } } },
      },
      include: {
        user: { select: { fullName: true, phone: true, email: true } },
        package: { select: billingPackageSelect },
        enrollments: { select: billingEnrollmentSelect(start, endExclusive) },
        attendances: {
          where: { session: { sessionDate: { gte: start, lt: endExclusive } } },
          select: billingAttendanceSelect,
        },
        statements: {
          where: { periodMonth: dto.month },
          select: { id: true, status: true, invoice: { select: billingInvoiceSelect } },
        },
      },
    })

    const generated: ReturnType<TrainingService['mapStatement']>[] = []
    let generatedCount = 0
    const codePrefix = `BKHP-${dto.month.replace('-', '')}-`
    const applyReserved = dto.applyReservedCredits !== false

    for (const s of students) {
      const existing = s.statements[0]
      if (existing && existing.status !== 'cancelled') continue

      const studentStatementCode = `${codePrefix}${s.studentCode}`
      const stCode = studentStatementCode.length <= 30 ? studentStatementCode : `${codePrefix}${randomBytes(9).toString('hex')}`

      const stResult = await this.prisma.$transaction(async (tx) => {
        await this.lockTuitionMonth(tx, dto.month)
        await tx.$queryRaw`SELECT user_id FROM student_profiles WHERE user_id = ${s.userId}::uuid FOR NO KEY UPDATE`
        const relevant = await tx.studentProfile.findUnique({
          where: { userId: s.userId },
          select: {
            tuitionCredit: true, reservedCredits: true,
            enrollments: { select: billingEnrollmentSelect(start, endExclusive) },
            attendances: {
              where: { session: { sessionDate: { gte: start, lt: endExclusive }, status: { not: 'cancelled' } } },
              select: billingAttendanceSelect,
            },
            statements: {
              where: { periodMonth: dto.month },
              select: { id: true, status: true, invoice: { select: billingInvoiceSelect } },
            },
          },
        })
        const snapshot = { ...s, ...relevant }
        const current = snapshot.statements[0]
        if (current && current.status !== 'cancelled') return { created: false } as const
        const calc = this.buildStudentMonthCalculation(snapshot, dto.month, applyReserved)
        if (calc.scheduledSessions === 0 && calc.extraUnpaidCount === 0) return { created: false } as const
        const totalAmount = calc.estimatedTotal
        const unitPrice = calc.unitPrice
        const status = totalAmount > 0 ? 'issued' : 'paid'
        const paidAt = totalAmount === 0 ? new Date() : null

        if (calc.reservedDeductedCount > 0 || calc.tuitionCreditApplied > 0) {
          await tx.studentProfile.update({
            where: {
              userId: s.userId,
              ...(calc.reservedDeductedCount > 0 && { reservedCredits: { gte: calc.reservedDeductedCount } }),
              ...(calc.tuitionCreditApplied > 0 && { tuitionCredit: { gte: calc.tuitionCreditApplied } }),
            },
            data: {
              ...(calc.reservedDeductedCount > 0 && { reservedCredits: { decrement: calc.reservedDeductedCount } }),
              ...(calc.tuitionCreditApplied > 0 && { tuitionCredit: { decrement: calc.tuitionCreditApplied } }),
            },
          })
        }

        const statementData = {
          billingType: calc.mode,
          scheduledSessions: calc.scheduledSessions,
          scheduledDates: calc.scheduledDates,
          attendedCount: calc.attendedCount,
          makeupCount: calc.makeupCount,
          absentCount: calc.absentCount,
          extraSessionsCount: calc.extraSessionsCount,
          extraSessionsAmount: calc.extraSessionsAmount,
          reservedDeductedCount: calc.reservedDeductedCount,
          tuitionCreditApplied: calc.tuitionCreditApplied,
          cancelledSessionsAfterPayment: 0,
          baseTuitionAmount: calc.baseTuitionAmount,
          unitPriceSnapshot: unitPrice,
          totalAmount,
          status,
          paidAt,
        } satisfies Prisma.TuitionStatementUpdateInput

        const statement = current
          ? await tx.tuitionStatement.update({
            where: { id: current.id, status: 'cancelled' },
            data: {
              ...statementData,
              issuedAt: new Date(),
              note: null,
            },
          })
          : await tx.tuitionStatement.create({
            data: {
              code: stCode,
              studentId: s.userId,
              periodMonth: dto.month,
              ...statementData,
            },
          })

        if (snapshot.attendances.length > 0) {
          await tx.attendance.updateMany({
            where: { id: { in: snapshot.attendances.map((a) => a.id) } },
            data: { statementId: statement.id },
          })
        }

        let invoice = current?.invoice ?? null
        if (totalAmount > 0) {
          const customerPhone = (s.guardianPhone || s.user.phone || '0900000000').slice(0, 15)
          const itemDesc =
            calc.mode === 'private'
              ? `Học phí gói lớp riêng ${calc.scheduledSessions} buổi - ${s.studentCode}`
              : `Học phí tháng ${dto.month} - ${s.studentCode} (${calc.scheduledSessions} buổi theo lịch${calc.reservedDeductedCount > 0 ? `, trừ ${calc.reservedDeductedCount} buổi bảo lưu` : ''}${calc.extraUnpaidCount > 0 ? `, +${calc.extraUnpaidCount} buổi phát sinh` : ''})`

          const itemQty = Math.max(
            1,
            calc.scheduledSessions - calc.reservedDeductedCount + calc.extraUnpaidCount,
          )

          if (current?.invoice) {
            invoice = await tx.invoice.update({
              where: { id: current.invoice.id },
              select: billingInvoiceSelect,
              data: {
                subtotalSnapshot: totalAmount,
                totalSnapshot: totalAmount,
                status: 'unpaid',
                customerName: s.user.fullName,
                customerPhone,
              },
            })
            await tx.invoiceItem.deleteMany({ where: { invoiceId: current.invoice.id } })
            await tx.invoiceItem.create({
              data: {
                invoiceId: current.invoice.id,
                description: itemDesc,
                quantity: itemQty,
                unitPriceSnapshot: unitPrice,
                lineTotalSnapshot: totalAmount,
              },
            })
          } else {
            const invoiceCode = await this.generateInvoiceCode(tx)
            invoice = await tx.invoice.create({
              select: billingInvoiceSelect,
              data: {
                code: invoiceCode,
                tuitionStatementId: statement.id,
                customerName: s.user.fullName,
                customerPhone,
                customerEmail: s.user.email,
                subtotalSnapshot: totalAmount,
                totalSnapshot: totalAmount,
                paymentMethod: 'sepay',
                status: 'unpaid',
                items: {
                  create: [
                    {
                      description: itemDesc,
                      quantity: itemQty,
                      unitPriceSnapshot: unitPrice,
                      lineTotalSnapshot: totalAmount,
                    },
                  ],
                },
              },
            })
          }
        }

        return { created: true, statement: includeStatements ? this.mapStatement({ ...statement, student: s, invoice }) : null } as const
      })

      if (stResult.created) {
        generatedCount += 1
        if (stResult.statement) generated.push(stResult.statement)
      }
    }

    return {
      month: dto.month,
      generatedCount,
      statements: generated,
    }
  }

  async listStatements(filters: { month?: string; status?: string; studentId?: string }) {
    const where: any = {}
    if (filters.month) where.periodMonth = filters.month
    if (filters.status) where.status = filters.status
    if (filters.studentId) where.studentId = filters.studentId

    const list = await this.prisma.tuitionStatement.findMany({
      where,
      include: {
        student: { include: { user: true, package: true } },
        invoice: true,
      },
      orderBy: [{ periodMonth: 'desc' }, { createdAt: 'desc' }],
    })

    return list.map((st) => this.mapStatement(st))
  }

  async markStatementPaid(statementId: string, dto: MarkStatementPaidDto) {
    const st = await this.prisma.tuitionStatement.findUnique({
      where: { id: statementId },
      include: { invoice: true },
    })
    if (!st) throw new NotFoundException('Không tìm thấy bảng học phí')
    if (st.status === 'paid') return { message: 'Bảng học phí đã được thanh toán trước đó' }
    if (st.status !== 'issued') throw new BadRequestException('Bảng học phí chưa được chốt hoặc đã hủy')

    const method = dto.paymentMethod?.trim() || 'cash'

    const updated = await this.prisma.$transaction(async (tx) => {
      if (st.invoice) {
        const invoice = await tx.invoice.updateMany({
          where: { id: st.invoice.id, status: 'unpaid' },
          data: { status: 'paid', paymentMethod: method },
        })
        if (!invoice.count) throw new ConflictException('Trạng thái hóa đơn đã thay đổi. Vui lòng tải lại.')
      }
      const res = await tx.tuitionStatement.update({
        where: { id: statementId, status: 'issued' },
        data: {
          status: 'paid',
          paidAt: dto.paidAt ? new Date(dto.paidAt) : new Date(),
          paymentMethod: method,
          transferContent: method === 'cash' ? null : dto.transferContent?.trim() || null,
          ...(dto.note !== undefined && { note: dto.note?.trim() || null }),
        },
        include: {
          student: { include: { user: true, package: true } },
          invoice: true,
        },
      })

      await tx.attendance.updateMany({
        where: { statementId, isExtra: true },
        data: { extraFeePaid: true },
      })

      // Also mark any prior statements whose balance was carried over into this statement as settled
      const carriedStatements = await tx.tuitionStatement.findMany({
        where: {
          studentId: st.studentId,
          carriedOverToMonth: st.periodMonth,
          status: 'issued',
        },
        select: { id: true, note: true, invoice: { select: { id: true, status: true } } },
      })
      for (const prev of carriedStatements) {
        await tx.tuitionStatement.update({
          where: { id: prev.id },
          data: {
            status: 'paid',
            paidAt: dto.paidAt ? new Date(dto.paidAt) : new Date(),
            paymentMethod: method,
            note: prev.note
              ? `${prev.note} | Đã thanh toán gộp trong kỳ ${st.periodMonth}`
              : `Đã thanh toán gộp trong kỳ ${st.periodMonth}`,
          },
        })
        if (prev.invoice && prev.invoice.status === 'unpaid') {
          await tx.invoice.update({
            where: { id: prev.invoice.id },
            data: { status: 'paid', paymentMethod: method },
          })
        }
      }

      return res
    })

    return this.mapStatement(updated)
  }

  async recordTuitionPaymentDetails(statementId: string, dto: RecordTuitionPaymentDetailsDto) {
    const updated = await this.prisma.tuitionStatement.updateMany({
      where: { id: statementId, status: 'paid', paidAt: null },
      data: { paidAt: new Date(dto.paidAt), transferContent: dto.transferContent?.trim() || null },
    })
    if (!updated.count) throw new ConflictException('Bảng học phí đã có thời gian thanh toán hoặc chưa thanh toán')
    return { message: 'Đã lưu thời gian thanh toán' }
  }

  async saveTuitionReceipt(statementId: string, bytes: Buffer) {
    const mimeType =
      bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'image/jpeg'
        : bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) ? 'image/png'
          : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP' ? 'image/webp'
            : null
    if (!mimeType) throw new BadRequestException('Ảnh bill phải là ảnh JPG, PNG hoặc WebP')

    const statement = await this.prisma.tuitionStatement.findUnique({
      where: { id: statementId },
      select: { id: true },
    })
    if (!statement) throw new NotFoundException('Không tìm thấy bảng học phí')
    const data = { mimeType, image: Uint8Array.from(bytes) }
    await this.prisma.tuitionReceipt.upsert({
      where: { statementId },
      create: { statementId, ...data },
      update: data,
    })
    return { hasReceipt: true }
  }

  async getTuitionReceipt(statementId: string) {
    const receipt = await this.prisma.tuitionReceipt.findUnique({ where: { statementId } })
    if (!receipt) throw new NotFoundException('Chưa có ảnh bill')
    return { mimeType: receipt.mimeType, image: Buffer.from(receipt.image).toString('base64') }
  }

  async addBillingExtraSessions(dto: AddBillingExtraSessionsDto) {
    const { month, studentId, extraSessions } = dto
    if (extraSessions === 0) {
      throw new BadRequestException('Số buổi điều chỉnh phải khác 0')
    }
    this.monthDateRange(month)

    const student = await this.prisma.studentProfile.findUnique({
      where: { userId: studentId },
      include: {
        user: true,
        package: true,
        branch: { select: { code: true, name: true } },
        enrollments: { where: { isActive: true }, include: { class: true } },
      },
    })
    if (!student) throw new NotFoundException('Không tìm thấy học viên')

    const unitPrice = this.toNumber(student.lockedPricePerSession)
    if (unitPrice <= 0) {
      throw new BadRequestException('Học viên chưa có đơn giá gói hợp lệ')
    }
    const deltaAmount = extraSessions * unitPrice
    const customNote = dto.note?.trim()
    const sign = extraSessions > 0 ? '+' : ''
    const additionLabel = `${sign}${extraSessions} buổi (${unitPrice.toLocaleString('vi-VN')}đ/buổi = ${sign}${deltaAmount.toLocaleString('vi-VN')}đ)${customNote ? ` - ${customNote}` : ''}`

    const existing = await this.prisma.tuitionStatement.findFirst({
      where: {
        studentId,
        periodMonth: month,
        status: { not: 'cancelled' },
      },
      include: { invoice: true },
    })

    if (existing) {
      let nextScheduled = existing.scheduledSessions
      let nextExtraCount = existing.extraSessionsCount

      if (extraSessions > 0) {
        nextExtraCount = existing.extraSessionsCount + extraSessions
      } else {
        const absRemove = Math.abs(extraSessions)
        const removeFromExtra = Math.min(existing.extraSessionsCount, absRemove)
        const remainingToRemove = absRemove - removeFromExtra
        nextExtraCount = existing.extraSessionsCount - removeFromExtra
        nextScheduled = Math.max(existing.reservedDeductedCount, existing.scheduledSessions - remainingToRemove)
        if (nextScheduled === existing.scheduledSessions && nextExtraCount === existing.extraSessionsCount) {
          throw new BadRequestException('Số buổi tính tiền hiện tại đã bằng 0, không thể trừ thêm')
        }
      }

      const billableBase = Math.max(0, nextScheduled - existing.reservedDeductedCount)
      const nextBaseTuition = billableBase * unitPrice
      const nextExtraAmount = nextExtraCount * unitPrice
      const creditApplied = this.toNumber(existing.tuitionCreditApplied)
      const nextTotal = Math.max(0, nextBaseTuition + nextExtraAmount - creditApplied)
      const nextStatus = existing.status === 'paid' && extraSessions > 0 ? 'issued' : existing.status
      const nextNote = [existing.note, additionLabel].filter(Boolean).join(' | ')

      const updated = await this.prisma.$transaction(async (tx) => {
        const st = await tx.tuitionStatement.update({
          where: { id: existing.id },
          data: {
            scheduledSessions: nextScheduled,
            extraSessionsCount: nextExtraCount,
            extraSessionsAmount: nextExtraAmount,
            baseTuitionAmount: nextBaseTuition,
            unitPriceSnapshot: unitPrice,
            totalAmount: nextTotal,
            status: nextStatus,
            note: nextNote,
          },
          include: {
            student: { include: { user: true, package: true } },
            invoice: true,
            receipt: { select: { statementId: true } },
          },
        })

        if (existing.invoice) {
          await tx.invoice.update({
            where: { id: existing.invoice.id },
            data: {
              subtotalSnapshot: nextBaseTuition + nextExtraAmount,
              totalSnapshot: nextTotal,
              ...(nextStatus === 'issued' ? { status: 'unpaid' } : {}),
            },
          })
          await tx.invoiceItem.create({
            data: {
              invoiceId: existing.invoice.id,
              description: `Điều chỉnh buổi ${month} (${sign}${extraSessions} buổi × ${unitPrice.toLocaleString('vi-VN')}đ)`.slice(0, 255),
              quantity: Math.abs(extraSessions),
              unitPriceSnapshot: unitPrice,
              lineTotalSnapshot: deltaAmount,
            },
          })
        }

        return st
      })

      return {
        message: `Đã điều chỉnh ${sign}${extraSessions} buổi (đơn giá ${unitPrice.toLocaleString('vi-VN')}đ/buổi) — Tổng mới: ${nextTotal.toLocaleString('vi-VN')}đ`,
        addedSessions: extraSessions,
        unitPrice,
        addedAmount: deltaAmount,
        statement: this.mapStatement(updated),
      }
    }

    if (extraSessions < 0) {
      // Chưa có bảng chốt -> chốt trước rồi trừ buổi
      await this.generateStatements(
        { month, studentIds: [studentId], applyReservedCredits: false },
        false,
      )
      const generated = await this.prisma.tuitionStatement.findFirst({
        where: { studentId, periodMonth: month, status: { not: 'cancelled' } },
      })
      if (!generated) {
        throw new BadRequestException('Học viên chưa có buổi học nào trong tháng này để trừ')
      }
      return this.addBillingExtraSessions(dto)
    }

    // Chưa có bảng chốt trong tháng -> tạo bảng chốt cho học viên này rồi cộng luôn buổi phát sinh
    await this.generateStatements(
      { month, studentIds: [studentId], applyReservedCredits: false },
      false,
    )

    const generated = await this.prisma.tuitionStatement.findFirst({
      where: {
        studentId,
        periodMonth: month,
        status: { not: 'cancelled' },
      },
      include: { invoice: true },
    })

    if (generated) {
      return this.addBillingExtraSessions(dto)
    }

    // Học viên có 0 buổi chính khóa trong tháng -> vẫn tạo bảng chốt riêng cho các buổi phát sinh!
    const ymCompact = month.replace('-', '')
    const codeSuffix = String(Date.now()).slice(-4)
    const stmtCode = `BKHP-${ymCompact}-${student.studentCode}`.slice(0, 30)
    const invCode = `INV-${ymCompact}-${student.studentCode}-${codeSuffix}`.slice(0, 30)
    const created = await this.prisma.$transaction(async (tx) => {
      const existingCode = await tx.tuitionStatement.findUnique({ where: { code: stmtCode }, select: { id: true } })
      const finalStmtCode = existingCode ? `${stmtCode.slice(0, 25)}-${codeSuffix}` : stmtCode
      const st = await tx.tuitionStatement.create({
        data: {
          code: finalStmtCode,
          studentId,
          periodMonth: month,
          billingType: student.trainingMode,
          scheduledSessions: 0,
          scheduledDates: [],
          attendedCount: 0,
          makeupCount: 0,
          absentCount: 0,
          extraSessionsCount: extraSessions,
          extraSessionsAmount: deltaAmount,
          reservedDeductedCount: 0,
          baseTuitionAmount: 0,
          unitPriceSnapshot: unitPrice,
          totalAmount: deltaAmount,
          status: 'issued',
          note: additionLabel,
          issuedAt: new Date(),
        },
        include: {
          student: { include: { user: true, package: true } },
          invoice: true,
          receipt: { select: { statementId: true } },
        },
      })
      const inv = await tx.invoice.create({
        data: {
          code: invCode,
          tuitionStatementId: st.id,
          customerName: student.user.fullName.slice(0, 100),
          customerPhone: (student.guardianPhone || student.user.phone).slice(0, 15),
          subtotalSnapshot: deltaAmount,
          totalSnapshot: deltaAmount,
          paymentMethod: 'transfer',
          status: 'unpaid',
        },
      })
      await tx.invoiceItem.create({
        data: {
          invoiceId: inv.id,
          description: `Buổi phát sinh ${month} (+${extraSessions} buổi × ${unitPrice.toLocaleString('vi-VN')}đ)`.slice(0, 255),
          quantity: extraSessions,
          unitPriceSnapshot: unitPrice,
          lineTotalSnapshot: deltaAmount,
        },
      })
      return st
    })

    return {
      message: `Đã tạo bảng học phí ${month} với ${extraSessions} buổi phát sinh (${deltaAmount.toLocaleString('vi-VN')}đ)`,
      addedSessions: extraSessions,
      unitPrice,
      addedAmount: deltaAmount,
      statement: this.mapStatement(created),
    }
  }

  async cancelStatement(statementId: string, dto: CancelStatementDto) {
    const scope = await this.prisma.tuitionStatement.findUnique({
      where: { id: statementId },
      select: { periodMonth: true },
    })
    if (!scope) throw new NotFoundException('Không tìm thấy bảng học phí')

    return this.prisma.$transaction(async (tx) => {
      await this.lockTuitionMonth(tx, scope.periodMonth)
      const st = await tx.tuitionStatement.findUnique({ where: { id: statementId }, include: { invoice: true } })
      if (!st) throw new NotFoundException('Không tìm thấy bảng học phí')
      if (st.status === 'paid') throw new BadRequestException('Không thể hủy bảng học phí đã thanh toán')
      if (st.status === 'cancelled') return { message: 'Bảng học phí đã hủy' }
      if (st.invoice) {
        const invoice = await tx.invoice.updateMany({
          where: { id: st.invoice.id, status: 'unpaid' },
          data: { status: 'cancelled' },
        })
        if (!invoice.count) throw new ConflictException('Trạng thái hóa đơn đã thay đổi. Vui lòng tải lại.')
      }
      const cancelled = await tx.tuitionStatement.updateMany({
        where: { id: statementId, status: 'issued' },
        data: {
          status: 'cancelled',
          note: dto.note?.trim() || 'Đã hủy bảng chốt để cập nhật lại lịch học / điểm danh',
        },
      })
      if (!cancelled.count) throw new ConflictException('Trạng thái bảng học phí đã thay đổi. Vui lòng tải lại.')
      const tuitionCredit = this.toNumber(st.tuitionCreditApplied)
      if (st.reservedDeductedCount > 0 || tuitionCredit > 0) {
        await tx.studentProfile.update({
          where: { userId: st.studentId },
          data: {
            reservedCredits: { increment: st.reservedDeductedCount },
            ...(tuitionCredit > 0 && { tuitionCredit: { increment: tuitionCredit } }),
          },
        })
      }
      await tx.attendance.updateMany({
        where: { statementId },
        data: { statementId: null },
      })
      return { message: 'Đã hủy bảng học phí và hoàn lại số buổi bảo lưu (nếu có)' }
    })
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 7. STUDENT PORTAL SELF-SERVICE
  // ═══════════════════════════════════════════════════════════════════════════

  async getStudentPortal(userId: string) {
    const currentMonth = this.currentMonthString()
    const { start, endExclusive } = this.monthDateRange(currentMonth)
    const today = this.parseDateOnly(this.todayDateString())
    const rawProfile = await this.prisma.studentProfile.findUnique({
      where: { userId },
      include: {
        user: { include: { avatar: { select: { id: true } } } },
        package: true,
        branch: { select: { code: true, name: true } },
        enrollments: {
          include: {
            class: {
              include: {
                sessions: {
                  where: {
                    overridesRecurring: true,
                    OR: [
                      { sessionDate: { gte: today }, status: 'scheduled' },
                      { originalSessionDate: { gte: today }, status: 'scheduled' },
                      cancelledSessionsIn(start, endExclusive),
                      { status: 'cancelled', sessionDate: { gte: today } },
                    ],
                  },
                  orderBy: { sessionDate: 'asc' },
                  select: {
                    ...cancelledSessionSelect, status: true, timeStart: true, timeEnd: true, makeupForSessionId: true,
                    court: { select: { name: true } },
                  },
                },
              },
            },
          },
        },
        attendances: {
          where: { session: { sessionDate: { gte: start, lt: endExclusive } } },
        },
        statements: { include: { invoice: true } },
      },
    })
    if (!rawProfile) throw new NotFoundException('Không tìm thấy hồ sơ học viên')

    const [detail, leaveRequests] = await Promise.all([
      this.getStudentDetail(userId),
      this.listLeaveRequests({}, { id: userId, role: 'student' }),
    ])
    const pendingMakeups = detail.attendances.filter((a) => a.needsMakeup && !a.isMadeUp)
    const reservedAttendances = detail.attendances.filter((a) => a.isReserved)
    const unpaidStatements = detail.statements.filter((s) => s.status === 'issued')

    const hasCurrentMonthStatement = detail.statements.some(
      (s) => s.periodMonth === currentMonth && s.status !== 'cancelled',
    )

    // Không tự động gia hạn khi hết gói hoặc sang tháng mới:
    // Học viên hoặc Admin chủ động bấm gia hạn qua form gia hạn.
    const unbilledByMonth: Array<{
      month: string
      billingType: 'monthly' | 'private'
      scheduledSessions: number
      scheduledDates: string[]
      midMonthApplied: boolean
      effectiveStartDate: string | null
      reservedDeductedCount: number
      tuitionCreditApplied: number
      extraUnpaidCount: number
      amount: number
    }> = []

    const unbilledAmount = 0
    const nextSuggestedMonth = hasCurrentMonthStatement
      ? this.nextMonthString(currentMonth)
      : currentMonth
    const remainingSessions = detail.progress.remainingSessions
    const isExpired =
      detail.trainingMode === 'private'
        ? remainingSessions !== null && remainingSessions <= 0
        : !hasCurrentMonthStatement

    return {
      renewalStatus: {
        mode: detail.trainingMode,
        isExpired,
        currentMonth,
        nextSuggestedMonth,
        hasCurrentMonthRenewed: hasCurrentMonthStatement,
        remainingSessions,
        totalSessions: detail.progress.totalSessions,
        lockedPricePerSession: detail.lockedPricePerSession,
        activeStatus: detail.status,
      },
      profile: {
        userId: detail.userId,
        studentCode: detail.studentCode,
        fullName: detail.fullName,
        email: detail.email,
        phone: detail.phone,
        guardianName: detail.guardianName,
        guardianPhone: detail.guardianPhone,
        status: detail.status,
        trainingMode: detail.trainingMode,
        audience: detail.audience,
        isGaChien: detail.isGaChien,
        programLabel: detail.programLabel,
        package: detail.package,
        lockedPricePerSession: detail.lockedPricePerSession,
        priceLockedAt: detail.priceLockedAt,
        startDate: detail.startDate,
        reservedCredits: detail.reservedCredits,
        tuitionCredit: detail.tuitionCredit,
        packageTotalSessions: detail.packageTotalSessions,
        packageStartedAt: detail.packageStartedAt,
      },
      classes: detail.classes.map((cls) => ({
        ...cls,
        sessionOverrides: (rawProfile.enrollments.find((enrollment) =>
          enrollment.classId === cls.id && enrollment.isActive && enrollment.class.isActive,
        )?.class.sessions ?? []).flatMap(({ sessionDate, originalSessionDate, status, timeStart, timeEnd, court, makeupForSessionId }) => {
          const date = this.toDateString(sessionDate)
          const originalDate = originalSessionDate ? this.toDateString(originalSessionDate) : undefined
          const scheduled = {
            date, timeStart, timeEnd, courtName: court?.name, originalDate,
            isClassMakeup: Boolean(makeupForSessionId),
            status: status === 'cancelled' ? 'cancelled' as const : 'scheduled' as const,
          }
          if (!originalDate) return [scheduled]
          return [
            scheduled,
            { ...scheduled, date: originalDate, status: status === 'cancelled' ? 'cancelled' as const : 'moved' as const, movedTo: date },
          ]
        }),
      })),
      currentMonthSchedule: detail.currentMonthSchedule,
      summary: {
        trainingMode: detail.trainingMode,
        totalAttended: detail.progress.allTimeAttended,
        pendingMakeupsCount: detail.progress.pendingMakeupsCount,
        reservedCredits: detail.progress.reservedCredits,
        packageTotalSessions: detail.progress.totalSessions,
        packageAttendedSessions: detail.progress.attendedSessions,
        packageRemainingSessions: detail.progress.remainingSessions,
        packageExtraSessions: detail.progress.extraSessions,
        packageProgressPercent: detail.progress.percentComplete,
        priorAttendedSessions: detail.progress.priorAttendedSessions,
        recordedAttendedSessions: detail.progress.recordedAttendedSessions,
        unpaidStatementsCount: unpaidStatements.length + unbilledByMonth.length,
        unpaidAmount:
          unpaidStatements.reduce((sum, s) => sum + s.totalAmount, 0) + unbilledAmount,
      },
      unbilledByMonth,
      leaveRequests,
      pendingMakeups,
      reservedAttendances,
      attendances: detail.attendances,
      statements: detail.statements.map((st) => st.status === 'issued'
        ? { ...st, transferContent: tuitionTransferContent(rawProfile, st.periodMonth) }
        : st),
    }
  }

  async studentCheckoutSepay(userId: string, requestedMonth?: string) {
    const profile = await this.prisma.studentProfile.findUnique({
      where: { userId },
      include: { user: true, package: true },
    })
    if (!profile) throw new NotFoundException('Không tìm thấy hồ sơ học viên')

    let month = requestedMonth
    if (!month) {
      const latestUnpaidSt = await this.prisma.tuitionStatement.findFirst({
        where: { studentId: userId, status: 'issued' },
        orderBy: { periodMonth: 'desc' },
      })
      month = latestUnpaidSt?.periodMonth || this.currentMonthString()
    }

    const existing = await this.prisma.tuitionStatement.findUnique({
      where: { studentId_periodMonth: { studentId: userId, periodMonth: month } },
      include: { invoice: true },
    })

    if (existing?.status === 'paid') {
      throw new BadRequestException(`Học phí kỳ ${month} đã được thanh toán đầy đủ`)
    }

    if (!existing || existing.status === 'cancelled') {
      await this.generateStatements({ month, studentIds: [userId], applyReservedCredits: true }, false)
    }

    const ready = await this.prisma.tuitionStatement.findUnique({
      where: { studentId_periodMonth: { studentId: userId, periodMonth: month } },
      include: {
        student: { include: { user: true, package: true } },
        invoice: true,
      },
    })
    if (!ready || !ready.invoice) {
      throw new BadRequestException('Không có khoản học phí cần thanh toán cho kỳ này')
    }

    return this.mapStatement(ready)
  }

  private nextMonthString(ym: string): string {
    const [y, m] = ym.split('-').map(Number)
    const dt = new Date(Date.UTC(y, m, 1))
    return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`
  }

  async renewStudentTraining(
    studentId: string,
    dto: { month?: string; packageTotalSessions?: number; note?: string },
    actor: { id: string; role: string },
  ) {
    const profile = await this.prisma.studentProfile.findUnique({
      where: { userId: studentId },
      include: { user: true, package: true },
    })
    if (!profile) throw new NotFoundException('Không tìm thấy hồ sơ học viên')

    const currentMonth = this.currentMonthString()
    const now = new Date()

    if (profile.trainingMode === 'private') {
      const quota = dto.packageTotalSessions ?? profile.packageTotalSessions ?? 10
      const lockedPrice = this.toNumber(profile.lockedPricePerSession)
      const renewalNote = dto.note?.trim()
        ? `${profile.note ? `${profile.note}\n` : ''}[Gia hạn gói ${quota} buổi]: ${dto.note.trim()}`
        : profile.note

      await this.prisma.$transaction(async (tx) => {
        await tx.studentProfile.update({
          where: { userId: studentId },
          data: {
            packageTotalSessions: quota,
            priorAttendedSessions: 0,
            packageStartedAt: now,
            status: 'active',
            ...(dto.note?.trim() ? { note: renewalNote } : {}),
          },
        })
        await tx.studentPriceHistory.create({
          data: {
            studentId,
            packageId: profile.packageId ?? null,
            lockedPrice,
            packageTotalSessions: quota,
            priorAttendedSessions: 0,
            lockedById: actor.id,
            reason: actor.role === 'student' ? `student_renew_private_${quota}` : `admin_renew_private_${quota}`,
          },
        })
      })

      let targetMonth = dto.month?.trim() || currentMonth
      for (let i = 0; i < 12; i++) {
        const existing = await this.prisma.tuitionStatement.findUnique({
          where: { studentId_periodMonth: { studentId, periodMonth: targetMonth } },
          select: { status: true },
        })
        if (!existing || existing.status === 'cancelled') break
        targetMonth = this.nextMonthString(targetMonth)
      }

      await this.generateStatements(
        { month: targetMonth, studentIds: [studentId], applyReservedCredits: true },
        false,
      )

      const ready = await this.prisma.tuitionStatement.findUnique({
        where: { studentId_periodMonth: { studentId, periodMonth: targetMonth } },
        include: {
          student: { include: { user: true, package: true } },
          invoice: true,
        },
      })

      return {
        renewed: true,
        mode: 'private' as const,
        quota,
        periodMonth: targetMonth,
        statement: ready ? this.mapStatement(ready) : null,
      }
    }

    // Học theo tháng (monthly)
    const targetMonth = dto.month?.trim() || currentMonth
    const existing = await this.prisma.tuitionStatement.findUnique({
      where: { studentId_periodMonth: { studentId, periodMonth: targetMonth } },
      include: {
        student: { include: { user: true, package: true } },
        invoice: true,
      },
    })

    if (existing?.status === 'paid') {
      throw new BadRequestException(`Học phí tháng ${targetMonth} đã được thanh toán đầy đủ`)
    }

    if (profile.status !== 'active' || dto.note?.trim()) {
      const renewalNote = dto.note?.trim()
        ? `${profile.note ? `${profile.note}\n` : ''}[Gia hạn tháng ${targetMonth}]: ${dto.note.trim()}`
        : profile.note
      await this.prisma.studentProfile.update({
        where: { userId: studentId },
        data: {
          status: 'active',
          ...(dto.note?.trim() ? { note: renewalNote } : {}),
        },
      })
    }

    if (!existing || existing.status === 'cancelled') {
      await this.generateStatements(
        { month: targetMonth, studentIds: [studentId], applyReservedCredits: true },
        false,
      )
    }

    const ready = await this.prisma.tuitionStatement.findUnique({
      where: { studentId_periodMonth: { studentId, periodMonth: targetMonth } },
      include: {
        student: { include: { user: true, package: true } },
        invoice: true,
      },
    })

    if (!ready) {
      throw new BadRequestException(
        `Chưa có lịch học đang hoạt động trong tháng ${targetMonth} để lập bảng gia hạn. Vui lòng kiểm tra lớp học của học viên.`,
      )
    }

    return {
      renewed: true,
      mode: 'monthly' as const,
      periodMonth: targetMonth,
      statement: this.mapStatement(ready),
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // 8. NOTIFICATIONS
  // - Phiếu xin nghỉ mới chỉ gửi thông báo về Admin (không gửi chuông cho HLV)
  // - Không hiển thị giá cho HLV trong thông báo điểm danh
  // ═══════════════════════════════════════════════════════════════════════════

  private statusLabelVi(status: string): string {
    switch (status) {
      case 'present':
        return 'Có mặt'
      case 'late':
        return 'Đi muộn'
      default:
        return 'Vắng'
    }
  }

  async getTrainingNotifications(user: any) {
    const vn = this.getVietnamNow()
    const todayStr = vn.dateStr
    const todayDate = this.parseDateOnly(todayStr)
    const todayLabel = formatBusinessDate(todayDate)
    const todayDow = vn.dow
    const nowMinutes = vn.minutes

    const items: Array<{
      id: string
      kind: 'coach_upcoming' | 'coach_due' | 'student_attendance' | 'training_consultation' | 'class_schedule'
      soundType: 'upcoming' | 'due' | 'attendance'
      severity: 'info' | 'warning' | 'critical'
      title: string
      message: string
      timeLabel: string
      createdAt: number
      href: string
    }> = []

    if (user.role === 'admin') {
      const [requests, pendingLeaves, classMakeups] = await Promise.all([
        this.prisma.trainingConsultation.findMany({
          where: { status: 'new' },
          orderBy: { createdAt: 'desc' },
          take: 15,
          select: { id: true, fullName: true, packageName: true, trialTitle: true, createdAt: true },
        }),
        this.prisma.studentLeaveRequest.findMany({
          where: { status: 'pending' },
          include: {
            student: { include: { user: { select: { fullName: true } } } },
            class: { select: { name: true } },
          },
          orderBy: { createdAt: 'desc' },
          take: 20,
        }),
        this.listClassMakeups(20),
      ])

      for (const session of classMakeups) {
        items.push({
          id: `class-makeup-${session.id}-${session.cancelledAt.getTime()}`,
          kind: 'class_schedule', soundType: 'upcoming', severity: 'warning',
          title: 'Buổi học đã hủy, chờ xếp bù',
          message: `${session.className} · ${formatBusinessDate(this.parseDateOnly(session.date))} · ${session.timeStart}–${session.timeEnd}`,
          timeLabel: formatBusinessDateTime(session.cancelledAt), createdAt: session.cancelledAt.getTime(),
          href: '/admin/training/classes#class-makeups',
        })
      }

      for (const lr of pendingLeaves) {
        items.push({
          id: `leave-req-pending-${lr.id}`,
          kind: 'training_consultation',
          soundType: 'upcoming',
          severity: 'warning',
          title: `📝 Phiếu xin nghỉ mới: ${lr.student.studentCode} - ${lr.student.user.fullName}`,
          message: `Xin nghỉ lớp "${lr.class.name}" ngày ${formatBusinessDate(lr.leaveDate)}: "${lr.reason}".`,
          timeLabel: formatBusinessDateTime(lr.createdAt),
          createdAt: lr.createdAt.getTime(),
          href: `/admin/training/leave-requests?id=${lr.id}`,
        })
      }

      for (const request of requests) {
        items.push({
          id: `training-consultation-${request.id}`,
          kind: 'training_consultation',
          soundType: 'attendance',
          severity: 'info',
          title: request.trialTitle ? 'Đăng ký học thử mới' : 'Yêu cầu tư vấn học cầu lông',
          message: `${request.fullName} muốn được tư vấn ${request.trialTitle || request.packageName || 'lịch học phù hợp'}.`,
          timeLabel: formatBusinessDateTime(request.createdAt),
          createdAt: request.createdAt.getTime(),
          href: `/admin/training/consultations?id=${request.id}`,
        })
      }
    }

    if (user.role === 'coach') {
      const changes = await this.prisma.trainingScheduleNotification.findMany({
        where: { recipientId: user.id, session: { status: { not: 'cancelled' }, class: this.coachClassWhere(user.id) } },
        orderBy: { createdAt: 'desc' },
        take: 30,
        select: { id: true, title: true, message: true, createdAt: true, session: { select: { classId: true, sessionDate: true } } },
      })
      for (const change of changes) {
        items.push({
          id: `class-schedule-${change.id}`, kind: 'class_schedule', soundType: 'upcoming', severity: 'warning',
          title: change.title, message: change.message, timeLabel: formatBusinessDateTime(change.createdAt),
          createdAt: change.createdAt.getTime(),
          href: `/coach/classes/${change.session.classId}?date=${this.toDateString(change.session.sessionDate)}`,
        })
      }
    }

    const classWhere: any = { isActive: true }
    if (user.role === 'coach') {
      Object.assign(classWhere, this.coachClassWhere(user.id))
    } else if (user.role === 'student') {
      classWhere.enrollments = { some: { studentId: user.id, isActive: true } }
    }

    const activeClasses = await this.prisma.trainingClass.findMany({
      where: classWhere,
      include: {
        coach: { select: { id: true, fullName: true, username: true } },
        classCoaches: { select: { coachId: true } },
        branch: { select: { id: true, name: true } },
        court: { select: { id: true, name: true } },
        enrollments: {
          where: { isActive: true },
          select: { studentId: true, registeredWeekdays: true },
        },
        sessions: {
          where: {
            OR: [
              { sessionDate: todayDate, status: { not: 'cancelled' } },
              { overridesRecurring: true, OR: [{ sessionDate: todayDate }, { originalSessionDate: todayDate }] },
            ],
          },
          select: {
            id: true, status: true, finalizedAt: true, timeStart: true, timeEnd: true,
            sessionDate: true, originalSessionDate: true, makeupForSession: makeupOriginSelect,
            takenAt: true, overridesRecurring: true, court: { select: { name: true } },
          },
        },
      },
    })

    const weekdayCourtNames = await this.weekdayCourtNames(activeClasses)
    for (const cls of activeClasses) {
      const override = cls.sessions.find((session) => session.overridesRecurring)
      if (override && (override.status === 'cancelled' || override.sessionDate.getTime() !== todayDate.getTime())) continue
      const days = this.normalizeWeekdays(cls.weekdays)
      if (!override && !days.includes(todayDow)) continue
      const coachDay = override ? trainingSessionWeekday(override) : todayDow
      if (user.role === 'coach' && !trainingCoachesOnDay(cls, coachDay, trainingClassCoachIds(cls)).includes(user.id)) continue

      if (user.role === 'student') {
        const myEnroll = cls.enrollments.find((e) => e.studentId === user.id)
        const myDays = this.normalizeWeekdays(myEnroll?.registeredWeekdays)
        const scheduledDay = registrationDate(override)?.getUTCDay() ?? todayDow
        if (myDays.length > 0 && !myDays.includes(scheduledDay)) continue
      }

      const { timeStart, timeEnd } = override ?? trainingHoursOnDay(cls, todayDow)
      const weekdayCourt = trainingCourtOnDay(cls, todayDow)
      const courtName = override?.court?.name ?? (weekdayCourt == null ? undefined : weekdayCourtNames.get(weekdayCourt)) ?? cls.court?.name
      const startMin = this.parseHhMmToMinutes(timeStart)
      const endMin = this.parseHhMmToMinutes(timeEnd)
      const diffToStart = startMin - nowMinutes
      const todaySession =
        override ?? cls.sessions.find((s) => s.timeStart === timeStart) ?? cls.sessions[0]
      const isCompleted = Boolean(
        todaySession?.finalizedAt || todaySession?.status === 'completed',
      )

      if (diffToStart > 0 && diffToStart <= 30) {
        const milestone = diffToStart <= 10 ? '10m' : '30m'
        if (user.role === 'coach') {
          items.push({
            id: `coach-upcoming-${cls.id}-${todayStr}-${milestone}`,
            kind: 'coach_upcoming',
            soundType: 'upcoming',
            severity: diffToStart <= 10 ? 'critical' : 'warning',
            title:
              diffToStart <= 10 ? '⏰ Sắp vào ca dạy (dưới 10 phút)!' : '⏳ Sắp đến giờ lên lớp',
            message: `Còn ${diffToStart} phút nữa bắt đầu "${cls.name}" (${timeStart} – ${timeEnd}) tại ${cls.branch.name}${courtName ? ' · ' + courtName : ''}.`,
            timeLabel: `${todayLabel} · Bắt đầu ${timeStart}`,
            createdAt: Date.now(),
            href: `/coach/classes/${cls.id}?date=${todayStr}`,
          })
        } else if (user.role === 'admin') {
          items.push({
            id: `admin-coach-upcoming-${cls.id}-${todayStr}-${milestone}`,
            kind: 'coach_upcoming',
            soundType: 'upcoming',
            severity: 'info',
            title: '⏳ HLV sắp đến giờ dạy',
            message: `${cls.coach.fullName} sắp vào dạy "${cls.name}" lúc ${timeStart} (còn ${diffToStart} phút) tại ${cls.branch.name}.`,
            timeLabel: `${todayLabel} · ${timeStart} – ${timeEnd}`,
            createdAt: Date.now(),
            href: `/coach/classes/${cls.id}?date=${todayStr}`,
          })
        } else if (user.role === 'student') {
          items.push({
            id: `student-upcoming-${cls.id}-${todayStr}-${milestone}`,
            kind: 'coach_upcoming',
            soundType: 'upcoming',
            severity: 'info',
            title: '🏸 Sắp đến giờ học cầu lông',
            message: `Còn ${diffToStart} phút nữa vào lớp "${cls.name}" (${timeStart} – ${timeEnd}) cùng ${cls.coach.fullName}.`,
            timeLabel: `${todayLabel} · ${timeStart}`,
            createdAt: Date.now(),
            href: `/student#notification-class-${cls.id}`,
          })
        }
      }

      if (diffToStart <= 0 && nowMinutes <= endMin + 180 && !isCompleted) {
        const minutesSinceStart = Math.abs(diffToStart)
        const milestone = minutesSinceStart >= 15 ? 'late15' : 'ontime'
        if (user.role === 'coach') {
          items.push({
            id: `coach-due-${cls.id}-${todayStr}-${milestone}`,
            kind: 'coach_due',
            soundType: 'due',
            severity: 'critical',
            title:
              minutesSinceStart >= 15
                ? '🚨 Đã vào ca dạy – Chưa chốt sổ điểm danh!'
                : '🔔 Đã đến giờ dạy – Sổ điểm danh đã mở',
            message: `Lớp "${cls.name}" (${timeStart} – ${timeEnd}) đã đến giờ. Vui lòng mở sổ điểm danh và chốt vào cuối buổi!`,
            timeLabel: `${todayLabel} · Giờ dạy ${timeStart}`,
            createdAt: Date.now(),
            href: `/coach/classes/${cls.id}?date=${todayStr}`,
          })
        } else if (user.role === 'admin') {
          items.push({
            id: `admin-coach-due-${cls.id}-${todayStr}-${milestone}`,
            kind: 'coach_due',
            soundType: 'due',
            severity: minutesSinceStart >= 15 ? 'critical' : 'warning',
            title:
              minutesSinceStart >= 15
                ? `⚠️ HLV chưa chốt điểm danh (${minutesSinceStart} phút)`
                : '🔔 HLV đã đến giờ lên lớp',
            message: `${cls.coach.fullName} phụ trách "${cls.name}" (${timeStart} – ${timeEnd} · ${cls.branch.name}), hiện chưa chốt sổ cuối buổi.`,
            timeLabel: `${todayLabel} · Ca ${timeStart}`,
            createdAt: Date.now(),
            href: `/coach/classes/${cls.id}?date=${todayStr}`,
          })
        }
      }
    }

    const since48h = new Date(Date.now() - 48 * 60 * 60 * 1000)
    const twoDaysAgo = new Date(todayDate.getTime() - 2 * 24 * 60 * 60 * 1000)
    const attWhere: any = {
      updatedAt: { gte: since48h },
      session: {
        sessionDate: { gte: twoDaysAgo },
        ...(user.role === 'coach' ? { class: this.coachClassWhere(user.id) } : {}),
      },
    }
    if (user.role === 'student') {
      attWhere.studentId = user.id
    }

    const recentAttendances = await this.prisma.attendance.findMany({
      where: attWhere,
      include: {
        student: { include: { user: { select: { fullName: true } } } },
        session: {
          include: {
            class: {
              select: {
                id: true,
                name: true,
                coach: { select: { fullName: true } },
              },
            },
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
      take: user.role === 'student' ? 15 : 20,
    })

    for (const att of recentAttendances) {
      const date = this.toDateString(att.session.sessionDate)
      const dateLabel = formatBusinessDate(att.session.sessionDate)
      const stLabel = this.statusLabelVi(att.status)
      const tagLabel = att.isExtra
        ? user.role === 'coach'
          ? 'Buổi học lẻ phát sinh'
          : `Phát sinh ${this.toNumber(att.amount).toLocaleString('vi-VN')}đ`
        : att.isMakeup
          ? 'Đi học bù'
          : att.isReserved
            ? 'Bảo lưu buổi học'
            : att.needsMakeup
              ? 'Chờ học bù'
              : 'Chính khóa'

      if (user.role === 'student') {
        items.push({
          id: `stu-att-${att.id}-${att.status}`,
          kind: 'student_attendance',
          soundType: 'attendance',
          severity: att.status === 'present' || att.status === 'late' ? 'info' : 'warning',
          title: `📋 Điểm danh: ${stLabel}`,
          message: `Lớp "${att.session.class.name}" ngày ${dateLabel} (${att.session.timeStart}): ${stLabel} · ${tagLabel}.`,
          timeLabel: formatBusinessDateTime(att.updatedAt),
          createdAt: new Date(att.updatedAt).getTime(),
          href: `/student#notification-attendance-${att.id}`,
        })
      } else {
        items.push({
          id: `staff-att-${att.id}-${att.status}`,
          kind: 'student_attendance',
          soundType: 'attendance',
          severity: 'info',
          title: `📋 Điểm danh HV: ${att.student.studentCode} - ${att.student.user.fullName}`,
          message: `${att.session.class.name} (${dateLabel} ${att.session.timeStart}) · HLV ${att.session.class.coach.fullName}: ${stLabel} · ${tagLabel}.`,
          timeLabel: formatBusinessDateTime(att.updatedAt),
          createdAt: new Date(att.updatedAt).getTime(),
          href: `/coach/classes/${att.session.class.id}?date=${date}#notification-student-${att.studentId}`,
        })
      }
    }

    return items.sort((a, b) => {
      const sevOrder = { critical: 0, warning: 1, info: 2 }
      if (sevOrder[a.severity] !== sevOrder[b.severity]) {
        return sevOrder[a.severity] - sevOrder[b.severity]
      }
      return b.createdAt - a.createdAt
    })
  }
}
