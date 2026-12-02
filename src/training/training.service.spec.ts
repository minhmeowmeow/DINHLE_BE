import { BadRequestException, ConflictException, ForbiddenException } from '@nestjs/common'
import { TrainingService } from './training.service'

describe('TrainingService (Monthly Schedule, Private 5/10/15/20, Timetable, Leave Requests & Finalize)', () => {
  let service: TrainingService
  let prisma: any

  beforeEach(() => {
    prisma = {
      branch: {
        findUnique: jest.fn().mockResolvedValue({ id: 1, code: 'CS1', isActive: true }),
      },
      studentCodeSequence: {
        upsert: jest.fn().mockResolvedValue({ lastNumber: 1 }),
      },
      trainingPackage: {
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      trainingClass: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
        deleteMany: jest.fn(),
      },
      trainingConsultation: {
        findMany: jest.fn(),
        updateMany: jest.fn(),
      },
      packagePriceHistory: {
        create: jest.fn(),
        updateMany: jest.fn(),
      },
      studentProfile: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      studentPriceHistory: {
        create: jest.fn(),
        updateMany: jest.fn(),
      },
      studentLeaveRequest: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      user: {
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        delete: jest.fn(),
      },
      classEnrollment: {
        findUnique: jest.fn(),
        create: jest.fn(),
        updateMany: jest.fn(),
      },
      classSession: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn().mockResolvedValue({ id: 'new-session' }),
        update: jest.fn().mockImplementation(async ({ where }) => ({ id: where.id })),
        updateMany: jest.fn(),
      },
      trainingScheduleNotification: {
        createMany: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
      },
      attendance: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        upsert: jest.fn(),
        delete: jest.fn(),
        updateMany: jest.fn(),
      },
      tuitionStatement: {
        aggregate: jest.fn(),
        create: jest.fn(),
        findUnique: jest.fn(),
        findFirst: jest.fn(),
      },
      invoice: {
        findUnique: jest.fn(),
        create: jest.fn(),
        updateMany: jest.fn(),
      },
      booking: {
        updateMany: jest.fn(),
      },
      fixedSchedule: {
        updateMany: jest.fn(),
      },
      order: {
        updateMany: jest.fn(),
      },
      review: {
        deleteMany: jest.fn(),
      },
      trainingTrialLesson: { findMany: jest.fn().mockResolvedValue([]) },
      $queryRaw: jest.fn().mockResolvedValue([]),
    }
    prisma.$transaction = jest.fn(async (cb: any) => {
      if (typeof cb === 'function') return cb(prisma)
      return Promise.all(cb)
    })
    service = new TrainingService(prisma)
  })

  it('counts exact calendar weekdays (8 sessions vs 9 sessions) and handles mid-month start date', () => {
    const feb = service.computeScheduledDatesForMonth(
      '2026-02',
      [
        {
          classId: 1,
          className: 'Lớp Lớn',
          classWeekdays: [1, 3, 5, 0],
          registeredWeekdays: [1, 3],
          startDate: '2026-02-01',
          isActive: true,
        },
      ],
      '2026-02-01',
    )
    expect(feb.scheduledSessions).toBe(8)
    expect(feb.scheduledSessions * 150000).toBe(1200000)
    expect(feb.breakdownByClass[0].makeupWeekdays).toEqual([5, 0])

    const novFull = service.computeScheduledDatesForMonth(
      '2026-11',
      [
        {
          classId: 1,
          className: 'Lớp Lớn',
          classWeekdays: [1, 3, 5, 0],
          registeredWeekdays: [1, 3],
          startDate: '2026-11-01',
          isActive: true,
        },
      ],
      '2026-11-01',
    )
    expect(novFull.scheduledSessions).toBe(9)

    const novMid = service.computeScheduledDatesForMonth(
      '2026-11',
      [
        {
          classId: 1,
          className: 'Lớp Lớn',
          classWeekdays: [1, 3, 5, 0],
          registeredWeekdays: [1, 3],
          startDate: '2026-11-18',
          isActive: true,
        },
      ],
      '2026-11-18',
    )
    expect(novMid.midMonthApplied).toBe(true)
    expect(novMid.scheduledSessions).toBe(4)
  })

  it('validates private class quotas (only 5, 10, 15, 20 sessions)', async () => {
    await expect(
      service.createStudent(
        {
          fullName: 'Học viên Kèm riêng',
          branchId: 1,
          trainingMode: 'private',
          packageTotalSessions: 12,
        },
        'admin-uuid',
      ),
    ).rejects.toThrow('Lớp riêng chỉ áp dụng các gói 5, 10, 15 hoặc 20 buổi')
  })

  it('keeps historical billing totals and receipt details when loading the smaller table view', async () => {
    const dates = ['2026-11-03', '2026-11-05']
    prisma.studentProfile.findMany.mockResolvedValue([{
      userId: 'student-1', studentCode: 'V1-NHI-0001', trainingMode: 'monthly', audience: 'kid',
      user: { fullName: 'Học viên thử' }, branch: { code: 'V1', name: 'Vin 1' },
      startDate: '2026-11-01', lockedPricePerSession: 120000, reservedCredits: 1,
      enrollments: [{ classId: 5, isActive: true, registeredWeekdays: [2, 4], class: { name: 'Lớp Nhí', weekdays: [2, 4] } }],
      attendances: [{ status: 'present', isExtra: false, isMakeup: false }],
      statements: [{
        id: 'statement-1', status: 'paid', periodMonth: '2026-11', totalAmount: 240000,
        scheduledSessions: 2, scheduledDates: dates, reservedDeductedCount: 0,
        receipt: { statementId: 'statement-1' }, invoice: { id: 'invoice-1', totalSnapshot: 240000 },
      }],
    }])
    jest.spyOn(service as any, 'currentMonthString').mockReturnValue('2026-12')

    const full = await service.previewMonthlyBilling('2026-11')
    const table = await service.previewMonthlyBilling('2026-11', true)

    expect(prisma.tuitionStatement.findFirst).not.toHaveBeenCalled()
    expect(table.summary).toEqual(full.summary)
    expect(table.summary).toMatchObject({ paidAmount: 240000, totalScheduledSessions: 2, totalAttendedSessions: 1 })
    expect(full.items[0]).toHaveProperty('scheduledDates', dates)
    expect(table.items[0]).not.toHaveProperty('scheduledDates')
    expect(table.items[0].statement).toMatchObject({ id: 'statement-1', hasReceipt: true, invoice: { id: 'invoice-1' } })
    expect(table.items[0].scheduleBreakdown).toEqual([{ classId: 5, className: 'Lớp Nhí', registeredWeekdays: [2, 4] }])
    expect(JSON.stringify(table).length).toBeLessThan(JSON.stringify(full).length)
  })

  it('blocks the December rollover until November balances are paid', async () => {
    prisma.tuitionStatement.aggregate.mockResolvedValue({
      _count: { _all: 2 },
      _sum: { totalAmount: '360000' },
    })

    await expect(service.getDecemberBillingRolloverStatus()).resolves.toEqual({
      unpaidCount: 2, unpaidAmount: 360000,
    })
    expect(prisma.tuitionStatement.aggregate).toHaveBeenCalledWith({
      where: {
        periodMonth: '2026-11',
        totalAmount: { gt: 0 },
        status: { notIn: ['paid', 'cancelled'] },
      },
      _count: { _all: true },
      _sum: { totalAmount: true },
    })
    await expect(service.confirmDecemberBillingRollover()).rejects.toMatchObject({ status: 409 })

    prisma.tuitionStatement.aggregate.mockResolvedValue({
      _count: { _all: 0 },
      _sum: { totalAmount: null },
    })
    await expect(service.confirmDecemberBillingRollover()).resolves.toEqual({ month: '2026-12' })
  })

  it('generates distinct statements across class prefixes and returns a count without rereading the new invoices', async () => {
    prisma.studentProfile.findMany.mockResolvedValue(['V1-NHI-0001', 'V1-GA-0001'].map((studentCode, index) => ({
      userId: `student-${index}`, studentCode, trainingMode: 'monthly', audience: 'kid',
      user: { fullName: 'Học viên thử' }, startDate: '2026-12-01', lockedPricePerSession: 120000,
      reservedCredits: 1, attendances: [], statements: [],
      enrollments: [{ classId: index + 1, isActive: true, registeredWeekdays: [2, 4], class: { weekdays: [2, 4] } }],
    })))
    prisma.tuitionStatement.create.mockImplementation(async ({ data }) => ({ id: data.code, ...data }))
    prisma.invoice.create.mockImplementation(async ({ data }) => ({ id: data.code, ...data }))

    const result = await service.generateStatements({ month: '2026-12' }, false)

    expect(result).toEqual({ month: '2026-12', generatedCount: 2, statements: [] })
    expect(prisma.studentProfile.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { status: 'active', statements: { none: { periodMonth: '2026-12', status: { not: 'cancelled' } } } },
    }))
    expect(prisma.studentProfile.update).toHaveBeenCalledWith({
      where: { userId: 'student-0', reservedCredits: { gte: 1 } }, data: { reservedCredits: { decrement: 1 } },
    })
    expect(prisma.tuitionStatement.create.mock.calls.map(([input]: any) => input.data.code)).toEqual([
      'BKHP-202612-V1-NHI-0001', 'BKHP-202612-V1-GA-0001',
    ])
    expect(prisma.invoice.create).toHaveBeenCalledTimes(2)
    expect(prisma.tuitionStatement.findUnique).not.toHaveBeenCalled()
  })

  it('excludes an unbilled cancelled class date and applies monetary credit to the next statement', async () => {
    const date = new Date('2026-12-07')
    const snapshot = {
      userId: 'student-a', studentCode: 'V1-NHI-0002', trainingMode: 'monthly',
      user: { fullName: 'Học viên' }, startDate: '2026-12-01', lockedPricePerSession: 120000,
      reservedCredits: 0, tuitionCredit: 120000, attendances: [], statements: [],
      enrollments: [
        {
          classId: 2, isActive: true, registeredWeekdays: [1],
          class: { weekdays: [1], sessions: [{ sessionDate: date }] },
        },
        { classId: 3, isActive: true, registeredWeekdays: [1], class: { weekdays: [1] } },
      ],
    }
    prisma.studentProfile.findMany.mockResolvedValue([snapshot])
    prisma.studentProfile.findUnique.mockResolvedValue(snapshot)
    prisma.tuitionStatement.create.mockResolvedValue({ id: 'new-statement' })
    await expect(service.generateStatements({ month: '2026-12' }, false)).resolves.toMatchObject({ generatedCount: 1 })
    expect(prisma.tuitionStatement.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({
        scheduledSessions: 7, baseTuitionAmount: 840000, totalAmount: 720000, tuitionCreditApplied: 120000,
        scheduledDates: ['2026-12-07', '2026-12-14', '2026-12-14', '2026-12-21', '2026-12-21', '2026-12-28', '2026-12-28'],
      }),
    }))
    expect(prisma.studentProfile.update).toHaveBeenCalledWith({
      where: { userId: 'student-a', tuitionCredit: { gte: 120000 } },
      data: { tuitionCredit: { decrement: 120000 } },
    })
  })

  it.each([
    ['family', 'Lớp kèm riêng · Nhóm gia đình · Gói 15 buổi'],
    ['friends', 'Lớp kèm riêng · Nhóm bạn bè · Gói 15 buổi'],
    [null, 'Lớp kèm riêng · Gói 15 buổi'],
  ] as const)('saves a private package for group %s without an age selection', async (groupType, packageName) => {
    prisma.user.create.mockResolvedValue({ id: 'student-1' })
    prisma.studentProfile.findUnique.mockImplementation(async ({ where }) =>
      where.userId ? prisma.studentProfile.create.mock.calls[0][0].data : null,
    )

    const result = await service.createStudent({
      fullName: 'Học viên Kèm riêng',
      branchId: 1,
      trainingMode: 'private',
      groupType,
      packageTotalSessions: 15,
    }, 'admin-uuid')

    expect(result.student).toMatchObject({ trainingMode: 'private', groupType, packageTotalSessions: 15 })
    expect(result.issuedCredentials.packageName).toBe(packageName)
  })

  it('issues a Gà Chiến student code using the branch GA sequence', async () => {
    prisma.branch.findUnique.mockResolvedValue({ id: 1, code: 'V1', isActive: true })
    prisma.studentCodeSequence.upsert.mockResolvedValue({ lastNumber: 7 })
    prisma.user.create.mockResolvedValue({ id: 'student-1' })
    prisma.studentProfile.findUnique.mockImplementation(async ({ where }) =>
      where.userId ? prisma.studentProfile.create.mock.calls[0][0].data : null,
    )

    const result = await service.createStudent({
      fullName: 'Học viên Gà Chiến', branchId: 1, trainingMode: 'monthly', audience: 'kid', isGaChien: true,
    }, 'admin-uuid')

    expect(result.student).toMatchObject({ studentCode: 'V1-GA-0007', isGaChien: true })
    expect(prisma.studentCodeSequence.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { branchId_category: { branchId: 1, category: 'GA' } },
    }))
  })

  it('rejects a private group class when the student explicitly registers alone', async () => {
    prisma.trainingClass.findUnique.mockResolvedValue({
      isActive: true,
      branchId: 1,
      classType: 'private',
      groupType: 'family',
      capacity: 4,
      _count: { enrollments: 0 },
    })

    await expect(service.createStudent({
      fullName: 'Học viên Kèm riêng',
      classId: 1,
      trainingMode: 'private',
      groupType: null,
    }, 'admin-uuid')).rejects.toThrow('Học viên và lớp phải cùng cơ sở và loại lớp')
    expect(prisma.user.create).not.toHaveBeenCalled()
  })

  it('creates and updates one date-specific session that the coach opens at the changed time', async () => {
    const date = '2099-03-14'
    const weekday = new Date(date).getUTCDay()
    const saved = { date, courtId: 4, timeStart: '16:00', timeEnd: '18:00' }
    const data = {
      courtId: 4, timeStart: '16:00', timeEnd: '18:00', overridesRecurring: true,
      sessionDate: new Date(date), originalSessionDate: null, status: 'scheduled',
    }
    const coach = { id: 'coach-owner', role: 'coach' }
    prisma.trainingClass.findUnique.mockResolvedValue({
      id: 2, branchId: 1, isActive: true, coachId: coach.id, courtId: 3,
      weekdays: [weekday], timeStart: '14:00', timeEnd: '16:00', classCoaches: [], classCourts: [],
    })
    prisma.trainingClass.findMany.mockResolvedValue([])
    prisma.court = { findUnique: jest.fn().mockResolvedValue({ branchId: 1 }) }
    prisma.courtSlot = { findMany: jest.fn().mockResolvedValue([]) }
    prisma.booking.findMany = jest.fn().mockResolvedValue([])
    prisma.fixedScheduleOccurrence = { findMany: jest.fn().mockResolvedValue([]) }
    const clock = jest.spyOn(service as any, 'getVietnamNow')
      .mockReturnValue({ dateStr: '2099-03-13', dow: (weekday + 6) % 7, minutes: 9 * 60 })

    prisma.booking.findMany.mockResolvedValueOnce([
      { bookingDate: new Date(date), timeStart: '16:30', timeEnd: '17:30' },
    ])
    await expect(service.updateClassSessionSchedule(2, saved)).rejects.toThrow(ConflictException)
    expect(prisma.classSession.create).not.toHaveBeenCalled()

    await expect(service.updateClassSessionSchedule(2, saved)).resolves.toEqual(saved)
    expect(prisma.classSession.create).toHaveBeenCalledWith({
      data: { ...data, classId: 2 },
    })
    const session = { id: 'moved', ...data, attendances: [] }
    prisma.classSession.findFirst.mockResolvedValue(session)
    const updated = { ...saved, timeStart: '17:00', timeEnd: '19:00' }
    await expect(service.updateClassSessionSchedule(2, updated)).resolves.toEqual(updated)
    expect(prisma.classSession.update).toHaveBeenCalledWith({
      where: { id: session.id }, data: { ...data, timeStart: '17:00', timeEnd: '19:00' },
    })
    expect(prisma.classSession.create).toHaveBeenCalledTimes(1)
    prisma.classSession.findFirst.mockResolvedValue({ ...session, timeStart: '17:00', timeEnd: '19:00' })

    clock.mockReturnValue({ dateStr: date, dow: weekday, minutes: 15 * 60 })
    await expect(service.openOrGetSession(2, { sessionDate: date }, coach)).rejects.toThrow(ForbiddenException)
    clock.mockReturnValue({ dateStr: date, dow: weekday, minutes: 17 * 60 })
    const detail = jest.spyOn(service, 'getSessionDetail').mockResolvedValue({ id: session.id } as any)
    await expect(service.openOrGetSession(2, { sessionDate: date }, coach)).resolves.toEqual({ id: session.id })
    expect(detail).toHaveBeenCalledWith(session.id, coach)
    expect(prisma.classSession.create).toHaveBeenCalledTimes(1)
  })

  it('moves a lesson to a free date and prevents opening attendance on its original date', async () => {
    const date = '2099-03-14'
    const newDate = '2099-03-15'
    const sessionDate = new Date(date)
    const coach = { id: 'coach-owner', role: 'coach' }
    const schedule = { date, newDate, courtId: 4, timeStart: '15:00', timeEnd: '17:00' }
    prisma.trainingClass.findUnique.mockResolvedValue({
      id: 2, name: 'Lớp Nhí', branchId: 1, isActive: true, coachId: coach.id, courtId: 3, court: { name: 'Sân 3' },
      weekdays: [sessionDate.getUTCDay()], timeStart: '14:00', timeEnd: '16:00',
      classCoaches: [{ coachId: coach.id }, { coachId: 'assistant-coach' }], classCourts: [],
    })
    prisma.trainingClass.findMany.mockResolvedValue([])
    prisma.court = { findUnique: jest.fn().mockResolvedValue({ branchId: 1, name: 'Sân 4' }) }
    prisma.courtSlot = { findMany: jest.fn().mockResolvedValue([]) }
    prisma.booking.findMany = jest.fn().mockResolvedValue([])
    prisma.fixedScheduleOccurrence = { findMany: jest.fn().mockResolvedValue([]) }

    await expect(service.updateClassSessionSchedule(2, schedule, 'admin')).resolves.toMatchObject({ date: newDate })
    const data = {
      classId: 2, sessionDate: new Date(newDate), originalSessionDate: sessionDate,
      overridesRecurring: true, status: 'scheduled', courtId: 4, timeStart: '15:00', timeEnd: '17:00',
    }
    expect(prisma.classSession.create).toHaveBeenCalledWith({ data })
    expect(prisma.trainingScheduleNotification.createMany).toHaveBeenCalledWith({
      data: [coach.id, 'assistant-coach'].map((recipientId) => ({
        recipientId, sessionId: 'new-session', title: 'Lịch buổi học đã thay đổi',
        message: expect.stringContaining('14:00–16:00 tại Sân 3 sang 15/03/2099, 15:00–17:00 tại Sân 4'),
      })),
    })
    expect(prisma.studentLeaveRequest.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { classId: 2, leaveDate: sessionDate, status: { in: ['pending', 'approved'] } },
      data: expect.objectContaining({ status: 'cancelled', cancelledById: 'admin' }),
    }))
    prisma.classSession.findFirst.mockResolvedValue(data)
    await expect(service.openOrGetSession(2, { sessionDate: date }, coach)).rejects.toThrow('Buổi học đã dời')
    await expect(service.updateClassSessionSchedule(2, { ...schedule, date: newDate }, 'admin')).resolves.toMatchObject({ date: newDate })
    expect(prisma.trainingScheduleNotification.createMany).toHaveBeenCalledTimes(1)
  })

  it('queues cancelled classes for the admin and schedules one makeup on a free date', async () => {
    const sessionDate = new Date('2099-03-14')
    const scheduledDate = '2099-03-15'
    const cancelled = {
      id: 'cancelled-session', classId: 2, sessionDate, timeStart: '14:00', timeEnd: '16:00', courtId: 3,
      createdAt: new Date('2099-02-01'), scheduleCancelledAt: new Date('2099-03-12'), makeupSession: null,
      court: { name: 'Sân 3' }, class: { name: 'Lớp Nhí', branchId: 1, branch: { name: 'Cơ sở chính' } },
    }
    prisma.classSession.findMany.mockResolvedValueOnce([cancelled])
    await expect(service.listClassMakeups()).resolves.toEqual([{
      id: cancelled.id, classId: 2, date: '2099-03-14', className: 'Lớp Nhí', branchId: 1, branchName: 'Cơ sở chính',
      timeStart: '14:00', timeEnd: '16:00', courtId: 3, courtName: 'Sân 3', cancelledAt: cancelled.scheduleCancelledAt,
    }])
    expect(prisma.classSession.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        status: 'cancelled', makeupForSessionId: null,
        OR: [{ makeupSession: null }, { makeupSession: { status: 'cancelled' } }],
      }),
    }))
    prisma.trainingClass.findUnique.mockResolvedValue({
      id: 2, isActive: true, branchId: 1, coachId: 'coach-primary', classCoaches: [{ coachId: 'coach-second' }], weekdays: [6],
    })
    prisma.trainingClass.findMany.mockResolvedValue([])
    prisma.court = { findUnique: jest.fn().mockResolvedValue({ branchId: 1, name: 'Sân 4' }) }
    prisma.courtSlot = { findMany: jest.fn().mockResolvedValue([]) }
    prisma.booking.findMany = jest.fn().mockResolvedValue([])
    prisma.fixedScheduleOccurrence = { findMany: jest.fn().mockResolvedValue([]) }
    prisma.classSession.findFirst.mockResolvedValueOnce(cancelled).mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ ...cancelled, makeupSession: { id: 'new-session', status: 'scheduled' } })
    const slot = { date: scheduledDate, timeStart: '16:00', timeEnd: '18:00', courtId: 4 }
    await expect(service.scheduleClassMakeup(2, cancelled.id, slot)).resolves.toMatchObject({ date: scheduledDate })
    expect(prisma.classSession.create).toHaveBeenCalledWith({
      data: expect.objectContaining({ classId: 2, sessionDate: new Date(scheduledDate), status: 'scheduled', makeupForSessionId: cancelled.id }),
    })
    expect(prisma.trainingScheduleNotification.createMany).toHaveBeenCalledWith({
      data: ['coach-primary', 'coach-second'].map((recipientId) => ({
        recipientId, sessionId: 'new-session', title: 'Đã xếp lịch học bù', message: expect.stringContaining('16:00–18:00 tại Sân 4'),
      })),
    })
    expect(prisma.tuitionStatement.update).toBeUndefined()
    await expect(service.scheduleClassMakeup(2, cancelled.id, slot)).rejects.toThrow(ConflictException)
    expect(prisma.classSession.create).toHaveBeenCalledTimes(1)
  })

  it('cancels one lesson, reduces an unpaid invoice and credits a paid student exactly once', async () => {
    const date = '2026-12-07'
    const sessionDate = new Date(date)
    prisma.trainingClass.findUnique.mockResolvedValue({
      id: 2, classType: 'monthly', isActive: true, coachId: 'coach-owner', courtId: 3,
      weekdays: [1], timeStart: '14:00', timeEnd: '16:00', classCoaches: [], classCourts: [],
    })
    const session = {
      id: 'existing', sessionDate, status: 'scheduled', courtId: 3, timeStart: '14:00', timeEnd: '16:00',
      attendances: [{
        id: 'leave-attendance', studentId: 'student-a', status: 'absent', statementId: 'issued',
        note: 'Nghỉ phép đã duyệt: Bận học', isReserved: false,
      }],
    }
    prisma.classSession.findFirst.mockResolvedValueOnce(session).mockResolvedValue({ ...session, status: 'cancelled' })
    prisma.classEnrollment.findMany = jest.fn().mockResolvedValue(
      ['student-a', 'student-b'].map((studentId) => ({ studentId, registeredWeekdays: [1], student: { startDate: '2026-12-01' } })),
    )
    prisma.attendance.deleteMany = jest.fn()
    prisma.invoice.updateMany.mockResolvedValue({ count: 1 })
    prisma.invoiceItem = { deleteMany: jest.fn(), create: jest.fn() }
    const snapshot = {
      scheduledDates: [date, '2026-12-14'], scheduledSessions: 2, reservedDeductedCount: 0,
      tuitionCreditApplied: 0, unitPriceSnapshot: 120000, baseTuitionAmount: 240000,
      totalAmount: 240000, cancelledSessionsAfterPayment: 0, extraSessionsCount: 0, absentCount: 1,
    }
    prisma.tuitionStatement.findMany = jest.fn().mockResolvedValue([
      { ...snapshot, id: 'issued', status: 'issued', studentId: 'student-a', invoice: { id: 'invoice' } },
      { ...snapshot, id: 'paid', status: 'paid', studentId: 'student-b' },
    ])
    prisma.tuitionStatement.update = jest.fn()

    await expect(service.cancelClassSession(2, date, 'admin')).resolves.toEqual({ date, status: 'cancelled' })
    await expect(service.cancelClassSession(2, date, 'admin')).resolves.toEqual({ date, status: 'cancelled' })
    expect(prisma.classSession.update).toHaveBeenCalledTimes(1)
    expect(prisma.classSession.update).toHaveBeenCalledWith({
      where: { id: session.id },
      data: expect.objectContaining({ sessionDate, overridesRecurring: true, status: 'cancelled' }),
    })
    expect(prisma.tuitionStatement.update).toHaveBeenCalledWith({
      where: { id: 'issued', status: 'issued' },
      data: expect.objectContaining({
        totalAmount: 120000, baseTuitionAmount: 120000, scheduledSessions: 1,
        scheduledDates: ['2026-12-14'], absentCount: { decrement: 1 },
      }),
    })
    expect(prisma.invoice.updateMany).toHaveBeenCalledWith({
      where: { id: 'invoice', status: 'unpaid' },
      data: { totalSnapshot: 120000, subtotalSnapshot: 120000 },
    })
    expect(prisma.tuitionStatement.update).toHaveBeenCalledWith({
      where: { id: 'paid', status: 'paid' },
      data: { cancelledSessionsAfterPayment: { increment: 1 } },
    })
    expect(prisma.studentProfile.update).toHaveBeenCalledTimes(1)
    expect(prisma.studentProfile.update).toHaveBeenCalledWith({
      where: { userId: 'student-b' }, data: { tuitionCredit: { increment: 120000 }, reservedCredits: { increment: 0 } },
    })
    expect(prisma.attendance.deleteMany).toHaveBeenCalledWith({ where: { id: { in: ['leave-attendance'] } } })
    expect(prisma.studentLeaveRequest.updateMany).toHaveBeenCalledTimes(1)
  })

  it('enforces class-start time gate for Coach and locks Coach edits after end-of-session finalize', async () => {
    // Giả lập đồng hồ VN hiện tại là 07:30 ngày 2026-11-28 (ca học bắt đầu lúc 08:00)
    jest.spyOn(service as any, 'getVietnamNow').mockReturnValue({
      dateStr: '2026-11-28',
      dow: 6,
      minutes: 7 * 60 + 30,
    })

    prisma.trainingClass.findUnique.mockResolvedValue({
      id: 2,
      coachId: 'coach-owner',
      timeStart: '08:00',
      timeEnd: '09:30',
      courtId: 1,
    })

    // HLV mở sổ lúc 07:30 (trước 08:00) -> bị chặn ForbiddenException
    await expect(
      service.openOrGetSession(
        2,
        { sessionDate: '2026-11-28' },
        { id: 'coach-owner', role: 'coach' },
      ),
    ).rejects.toThrow(ForbiddenException)

    // Đúng 08:05 (đã đến giờ vào lớp) -> HLV được phép mở sổ và chốt điểm danh cuối buổi
    ;(service as any).getVietnamNow.mockReturnValue({
      dateStr: '2026-11-28',
      dow: 6,
      minutes: 8 * 60 + 5,
    })

    prisma.classSession.findUnique.mockResolvedValue({
      id: 'sess-1',
      classId: 2,
      status: 'scheduled',
      finalizedAt: null,
      sessionDate: new Date('2026-11-28T00:00:00.000Z'),
      timeStart: '08:00',
      timeEnd: '09:30',
      class: {
        id: 2,
        coachId: 'coach-owner',
        classType: 'monthly',
        weekdays: [6, 0],
        extraSessionFee: 150000,
        enrollments: [
          {
            studentId: 'stu-1',
            isActive: true,
            registeredWeekdays: [6, 0],
            startDate: new Date('2026-11-01T00:00:00.000Z'),
          },
          {
            studentId: 'stu-2',
            isActive: true,
            registeredWeekdays: [6, 0],
            startDate: new Date('2026-11-01T00:00:00.000Z'),
          },
        ],
      },
      attendances: [],
    })
    prisma.classSession.findFirst.mockResolvedValue({ id: 'sess-1' })
    prisma.studentLeaveRequest.findMany.mockResolvedValue([])
    prisma.studentProfile.findMany.mockResolvedValue([
      { userId: 'stu-1', studentCode: 'HV-01', lockedPricePerSession: 150000 },
      { userId: 'stu-2', studentCode: 'HV-02', lockedPricePerSession: 150000 },
    ])
    jest.spyOn(service, 'getSessionDetail').mockResolvedValue({ id: 'sess-1', isFinalized: true } as any)

    // Chốt điểm danh cuối buổi (finalize = true) với 3 trạng thái chuẩn (present, late, absent)
    await service.saveSessionAttendance(
      'sess-1',
      {
        items: [
          { studentId: 'stu-1', status: 'present' },
          { studentId: 'stu-2', status: 'late' },
        ],
        finalize: true,
      },
      { id: 'coach-owner', role: 'coach' },
    )

    expect(prisma.classSession.update).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'sess-1' },
        data: expect.objectContaining({
          status: 'completed',
          scheduledHeadcount: 2,
          approvedLeaveCount: 0,
          effectiveHeadcount: 2,
          finalizedAt: expect.any(Date),
        }),
      }),
    )

    // Sau khi đã chốt cuối buổi, HLV không được phép sửa lại nữa -> ForbiddenException
    prisma.classSession.findUnique.mockResolvedValueOnce({
      id: 'sess-1',
      classId: 2,
      status: 'completed',
      finalizedAt: new Date(),
      sessionDate: new Date('2026-11-28T00:00:00.000Z'),
      timeStart: '08:00',
      timeEnd: '09:30',
      class: { id: 2, coachId: 'coach-owner', classType: 'monthly', enrollments: [] },
      attendances: [],
    })
    await expect(
      service.saveSessionAttendance(
        'sess-1',
        { items: [] },
        { id: 'coach-owner', role: 'coach' },
      ),
    ).rejects.toThrow(ForbiddenException)
  })

  it('deducts headcount when leave request is approved, notifies only Admin, and allows ONLY Admin to cancel approved leave', async () => {
    const classWith3Students = {
      id: 5,
      code: 'LOP-NHI-01',
      name: 'Lớp Nhí T3-T5-T7-CN',
      coachId: 'coach-1',
      classType: 'monthly',
      weekdays: [2, 4, 6, 0],
      enrollments: [
        { studentId: 's1', isActive: true, registeredWeekdays: [6, 0], startDate: new Date('2026-11-01T00:00:00.000Z') },
        { studentId: 's2', isActive: true, registeredWeekdays: [6, 0], startDate: new Date('2026-11-01T00:00:00.000Z') },
        { studentId: 's3', isActive: true, registeredWeekdays: [6, 0], startDate: new Date('2026-11-01T00:00:00.000Z') },
      ],
    }

    // 1. HLV duyệt phiếu xin nghỉ -> sĩ số buổi từ 3 giảm còn 2
    prisma.studentLeaveRequest.findUnique.mockResolvedValue({
      id: 'lr-1',
      studentId: 's1',
      classId: 5,
      leaveDate: new Date('2026-11-28T00:00:00.000Z'),
      reason: 'Bận thi học kỳ',
      preference: 'makeup',
      status: 'pending',
      class: classWith3Students,
      student: { lockedPricePerSession: 150000 },
    })
    prisma.studentLeaveRequest.update.mockResolvedValue({
      id: 'lr-1',
      studentId: 's1',
      classId: 5,
      leaveDate: new Date('2026-11-28T00:00:00.000Z'),
      reason: 'Bận thi học kỳ',
      preference: 'makeup',
      status: 'approved',
      student: { studentCode: 'HV-01', user: { fullName: 'Bé An' } },
      class: { id: 5, code: 'LOP-NHI-01', name: 'Lớp Nhí', timeStart: '08:00', timeEnd: '09:30' },
      reviewedBy: { fullName: 'HLV Hà', role: 'coach' },
    })
    prisma.studentLeaveRequest.findMany.mockResolvedValue([{ studentId: 's1' }])
    prisma.classSession.findFirst.mockResolvedValue({
      id: 'sess-5',
      classId: 5,
      status: 'scheduled',
      sessionDate: new Date('2026-11-28'),
    })
    prisma.attendance.findUnique.mockResolvedValue(null)

    const reviewed = await service.reviewLeaveRequest(
      'lr-1',
      { action: 'approve' },
      { id: 'coach-1', role: 'coach' },
    )
    expect(reviewed.status).toBe('approved')
    expect(prisma.classSession.update).toHaveBeenCalledWith({
      where: { id: 'sess-5' },
      data: {
        scheduledHeadcount: 3,
        approvedLeaveCount: 1,
        effectiveHeadcount: 2,
      },
    })

    // 2. HLV cố tình gọi hủy phiếu nghỉ -> bị chặn tuyệt đối (ForbiddenException)
    await expect(
      service.cancelLeaveRequest('lr-1', {}, { id: 'coach-1', role: 'coach' }),
    ).rejects.toThrow(ForbiddenException)

    // 3. Admin hủy phiếu ĐÃ DUYỆT -> thành công và hoàn lại sĩ số buổi học từ 2 lên 3!
    prisma.studentLeaveRequest.findUnique.mockResolvedValue({
      id: 'lr-1',
      studentId: 's1',
      classId: 5,
      leaveDate: new Date('2026-11-28T00:00:00.000Z'),
      status: 'approved',
      class: classWith3Students,
    })
    prisma.studentLeaveRequest.update.mockResolvedValue({
      id: 'lr-1',
      studentId: 's1',
      classId: 5,
      leaveDate: new Date('2026-11-28T00:00:00.000Z'),
      reason: 'Bận thi học kỳ',
      preference: 'makeup',
      status: 'cancelled',
      student: { studentCode: 'HV-01', user: { fullName: 'Bé An' } },
      class: { id: 5, code: 'LOP-NHI-01', name: 'Lớp Nhí', timeStart: '08:00', timeEnd: '09:30' },
      cancelledBy: { fullName: 'Admin' },
    })
    prisma.studentLeaveRequest.findMany.mockResolvedValue([]) // không còn phiếu approved nào

    const cancelled = await service.cancelLeaveRequest(
      'lr-1',
      { cancelNote: 'Học viên đi học lại' },
      { id: 'admin-1', role: 'admin' },
    )
    expect(cancelled.status).toBe('cancelled')
    expect(prisma.classSession.update).toHaveBeenLastCalledWith({
      where: { id: 'sess-5' },
      data: {
        scheduledHeadcount: 3,
        approvedLeaveCount: 0,
        effectiveHeadcount: 3,
      },
    })

    // 4. Thông báo phiếu xin nghỉ mới chỉ gửi cho Admin, KHÔNG gửi cho HLV
    prisma.trainingConsultation.findMany.mockResolvedValue([])
    prisma.studentLeaveRequest.findMany.mockResolvedValue([
      {
        id: 'lr-pending-99',
        leaveDate: new Date('2026-11-29T00:00:00.000Z'),
        reason: 'Nghỉ ốm',
        createdAt: new Date(),
        student: { studentCode: 'HV-02', user: { fullName: 'Minh' } },
        class: { name: 'Lớp Nhí' },
      },
    ])
    prisma.trainingClass.findMany.mockResolvedValue([])
    prisma.attendance.findMany.mockResolvedValue([])

    const adminNotifs = await service.getTrainingNotifications({ id: 'admin-1', role: 'admin' })
    const coachNotifs = await service.getTrainingNotifications({ id: 'coach-1', role: 'coach' })
    expect(adminNotifs.some((n) => n.id === 'leave-req-pending-lr-pending-99')).toBe(true)
    expect(coachNotifs.some((n) => n.id.startsWith('leave-req-pending-'))).toBe(false)
  })

  it('hides all pricing fields when viewer role is coach', async () => {
    prisma.trainingClass.findMany.mockResolvedValue([
      {
        id: 1,
        code: 'LOP-LON-01',
        name: 'Lớp Lớn',
        classType: 'monthly',
        audience: 'adult',
        pricePerSession: 150000,
        extraSessionFee: 150000,
        coachId: 'coach-1',
        branchId: 1,
        weekdays: [1, 3, 5],
        timeStart: '18:00',
        timeEnd: '19:30',
        capacity: 14,
        isActive: true,
        enrollments: [
          {
            isActive: true,
            registeredWeekdays: [1, 3],
            joinedAt: new Date(),
            student: {
              userId: 's1',
              studentCode: 'HV-01',
              lockedPricePerSession: 150000,
              user: { fullName: 'Học viên A' },
            },
          },
        ],
      },
    ])

    const coachView = await service.listClasses({}, { id: 'coach-1', role: 'coach' })
    expect(coachView[0].pricePerSession).toBe(0)
    expect(coachView[0].extraSessionFee).toBe(0)
    expect(coachView[0].students[0].lockedPricePerSession).toBe(0)

    const adminView = await service.listClasses({}, { id: 'admin-1', role: 'admin' })
    expect(adminView[0].pricePerSession).toBe(150000)
    expect(adminView[0].extraSessionFee).toBe(150000)
    expect(adminView[0].students[0].lockedPricePerSession).toBe(150000)
  })

  it.each([['kid', false], ['gachien', true]])('filters %s students and classes by their own track', async (category, isGaChien) => {
    prisma.trainingClass.findMany.mockResolvedValue([])
    prisma.studentProfile.findMany.mockResolvedValue([])
    const admin = { id: 'admin-1', role: 'admin' }

    await service.listClasses({ category }, admin)
    await service.listStudents({ trainingMode: 'monthly', audience: 'kid', isGaChien }, admin)

    expect(prisma.trainingClass.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ classType: 'monthly', audience: 'kid', isGaChien }),
    }))
    expect(prisma.studentProfile.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ trainingMode: 'monthly', audience: 'kid', isGaChien }),
    }))
  })

  it('rejects assigning a Nhí student to the Gà Chiến class', async () => {
    const profile = {
      userId: 'student-1', branchId: 1, trainingMode: 'monthly', groupType: null,
      audience: 'kid', isGaChien: false, studentCode: 'V1-NHI-0001', user: { fullName: 'Học viên thử' },
    }
    prisma.trainingClass.findUnique.mockResolvedValue({
      id: 1, branchId: 1, classType: 'monthly', groupType: null, audience: 'kid', isGaChien: true,
      enrollments: [], weekdays: [0, 6], capacity: 20,
    })
    prisma.studentProfile.findMany.mockResolvedValue([profile])
    await expect(service.enrollStudents(1, { studentIds: [profile.userId] })).rejects.toThrow('loại lớp')
  })

  it('rejects changing coaches when a dated session conflicts outside the weekly class schedule', async () => {
    const sessionDate = new Date('2099-03-14')
    const weekday = sessionDate.getUTCDay()
    prisma.user.findMany = jest.fn().mockResolvedValue([{ id: 'coach-target', role: 'coach' }])
    prisma.trainingClass.findUnique.mockResolvedValue({
      id: 10, coachId: 'coach-old', courtId: null, isActive: true,
      weekdays: [(weekday + 1) % 7], timeStart: '17:00', timeEnd: '18:00',
    })
    prisma.trainingClass.findMany.mockResolvedValue([{
      name: 'Lớp ở cơ sở khác', coachId: 'coach-target', courtId: 31,
      weekdays: [weekday], timeStart: '17:00', timeEnd: '18:00',
    }])
    prisma.classSession.findMany.mockImplementation(async ({ where }: any) => where.classId === 10
      ? [{ sessionDate, timeStart: '17:30', timeEnd: '18:30' }]
      : [])

    await expect(service.updateClass(10, { coachId: 'coach-target' })).rejects.toThrow(
      'Huấn luyện viên bị trùng với Lịch học · Lớp ở cơ sở khác',
    )
    expect(prisma.classSession.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        classId: { not: 10 },
        OR: [{
          class: {
            OR: [
              { coachId: { in: ['coach-target'] } },
              { classCoaches: { some: { coachId: { in: ['coach-target'] } } } },
            ],
          },
        }],
      }),
    }))
    expect(prisma.trainingClass.update).not.toHaveBeenCalled()
  })

  it('rejects transferring classes to a coach with an overlapping weekly schedule at another court', async () => {
    const cls = {
      id: 10, name: 'Lớp 10', coachId: 'coach-del', courtId: 30, isActive: true,
      weekdays: [1], timeStart: '08:00', timeEnd: '09:00',
      weekdayHours: [{ weekday: 1, timeStart: '17:00', timeEnd: '18:00' }],
    }
    prisma.user.findUnique.mockResolvedValueOnce({
      id: 'coach-del', role: 'coach', fullName: 'HLV A', coachedClasses: [cls],
    }).mockResolvedValueOnce({ id: 'coach-target', role: 'coach' })
    prisma.$queryRaw.mockResolvedValueOnce([{ id: cls.id }])
    prisma.trainingClass.findMany.mockResolvedValueOnce([cls]).mockResolvedValueOnce([{
      name: 'Lớp 11', coachId: 'coach-target', courtId: 31,
      weekdays: [1], timeStart: '17:30', timeEnd: '18:30',
    }])

    await expect(service.deleteCoach('coach-del', { transferToCoachId: 'coach-target' }, 'admin-1'))
      .rejects.toThrow(ConflictException)
    expect(prisma.trainingClass.findMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        isActive: true,
        OR: [
          { coachId: { in: ['coach-target'] } },
          { classCoaches: { some: { coachId: { in: ['coach-target'] } } } },
        ],
      }),
    }))
    expect(prisma.trainingClass.update).not.toHaveBeenCalled()
    expect(prisma.user.delete).not.toHaveBeenCalled()
  })

  it('deletes classes, coaches (with transfer or cascade), and students safely', async () => {
    // 1. Delete Class
    prisma.trainingClass.findUnique.mockResolvedValue({
      id: 9,
      code: 'LOP-NHI-09',
      name: 'Lớp Nhí 09',
    })
    const delClassRes = await service.deleteClass(9)
    expect(delClassRes.message).toContain('LOP-NHI-09')
    expect(prisma.trainingClass.delete).toHaveBeenCalledWith({ where: { id: 9 } })

    // 2. Delete Coach with assigned classes: rejects without option, succeeds when transferring to another coach
    prisma.user.findUnique.mockImplementation(async ({ where }: any) => {
      if (where.id === 'coach-del') {
        return {
          id: 'coach-del',
          role: 'coach',
          fullName: 'HLV A',
          coachedClasses: [{ id: 10, name: 'Lớp 10' }],
        }
      }
      if (where.id === 'coach-target') {
        return { id: 'coach-target', role: 'coach', fullName: 'HLV B' }
      }
      return null
    })

    await expect(service.deleteCoach('coach-del', {}, 'admin-1')).rejects.toThrow(
      BadRequestException,
    )

    prisma.$queryRaw.mockResolvedValueOnce([{ id: 10 }])
    prisma.trainingClass.findMany.mockResolvedValueOnce([{
      id: 10, isActive: true, weekdays: [1], timeStart: '17:00', timeEnd: '18:00',
    }]).mockResolvedValueOnce([{
      name: 'Lớp liền giờ', coachId: 'coach-target', courtId: 31,
      weekdays: [1], timeStart: '18:00', timeEnd: '19:00',
    }])
    const delCoachRes = await service.deleteCoach(
      'coach-del',
      { transferToCoachId: 'coach-target' },
      'admin-1',
    )
    expect(delCoachRes.message).toContain('HLV A')
    expect(prisma.trainingClass.update).toHaveBeenCalledWith({
      where: { id: 10 },
      data: { coachId: 'coach-target' },
    })
    expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 'coach-del' } })

    // 3. Delete Student: unlinks invoice & makeupForId, then deletes user
    prisma.studentProfile.findUnique.mockResolvedValue({
      userId: 'stu-del',
      studentCode: 'CS1-NHI-0001',
      user: { id: 'stu-del', fullName: 'Nguyễn An' },
    })
    const delStuRes = await service.deleteStudent('stu-del', 'admin-1')
    expect(delStuRes.message).toContain('CS1-NHI-0001')
    expect(prisma.invoice.updateMany).toHaveBeenCalledWith({
      where: { tuitionStatement: { studentId: 'stu-del' } },
      data: { tuitionStatementId: null },
    })
    expect(prisma.user.delete).toHaveBeenCalledWith({ where: { id: 'stu-del' } })
  })
})
