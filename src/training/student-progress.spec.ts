import 'reflect-metadata'
import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'
import { TrainingService } from './training.service'
import { TrainingController } from './training.controller'
import { ROLES_KEY } from '../auth/decorators'
import { CreatePackageDto, CreateStudentDto, UpdatePackageDto, UpdateStudentDto } from './dto/training.dto'

describe('Student package progress and individual settings', () => {
  let prisma: any
  let service: TrainingService
  const profile = { userId: 'student-1', packageId: 1, packageTotalSessions: 12, packageStartedAt: new Date('2026-01-01T01:00:00Z'), priceLockedAt: new Date('2026-01-01T01:00:00Z'), lockedPricePerSession: 120000, package: { totalSessions: 12, pricePerSession: 120000 } }
  beforeEach(() => {
    prisma = {
      attendance: { count: jest.fn(), upsert: jest.fn(), findUnique: jest.fn() },
      trainingPackage: { findUnique: jest.fn(), update: jest.fn() },
      packagePriceHistory: { create: jest.fn() },
      studentProfile: { findUnique: jest.fn().mockResolvedValue(profile), update: jest.fn(), updateMany: jest.fn(), findMany: jest.fn() },
      studentPriceHistory: { create: jest.fn() }, user: { update: jest.fn() }, classEnrollment: { updateMany: jest.fn() },
      classSession: { findUnique: jest.fn(), update: jest.fn() },
    }
    prisma.$transaction = jest.fn(work => work(prisma))
    service = new TrainingService(prisma)
  })
  const progress = () => (service as any).getStudentProgress(profile)

  it('reports current package total, attended, remaining and lifetime attendance separately', async () => {
    prisma.attendance.count.mockResolvedValueOnce(5).mockResolvedValueOnce(30).mockResolvedValueOnce(2)
    expect(await progress()).toEqual({ totalSessions: 12, attendedSessions: 5, priorAttendedSessions: 0, recordedAttendedSessions: 5, remainingSessions: 7, extraSessions: 0, percentComplete: 42, allTimeAttended: 30, pendingMakeupsCount: 2 })
  })

  it('combines earlier unrecorded lessons with attendance without creating tuition', async () => {
    prisma.attendance.count.mockResolvedValueOnce(2).mockResolvedValueOnce(2).mockResolvedValueOnce(0)
    const result = await (service as any).getStudentProgress({ ...profile, priorAttendedSessions: 4 })
    expect(result).toEqual(expect.objectContaining({ attendedSessions: 6, priorAttendedSessions: 4, recordedAttendedSessions: 2, remainingSessions: 6, percentComplete: 50 }))
    expect(prisma.attendance.upsert).not.toHaveBeenCalled()
  })

  it('replaces the earlier lesson count, keeps the package period, and audits it', async () => {
    prisma.studentProfile.findUnique.mockResolvedValue({ ...profile, priorAttendedSessions: 4 })
    jest.spyOn(service, 'getStudentDetail').mockResolvedValue({} as any)
    await service.updateStudent('student-1', { priorAttendedSessions: 3 }, 'admin-1')
    const data = prisma.studentProfile.update.mock.calls[0][0].data
    expect(data.priorAttendedSessions).toBe(3)
    expect(data).not.toHaveProperty('packageStartedAt')
    expect(prisma.attendance.upsert).not.toHaveBeenCalled()
    expect(prisma.studentPriceHistory.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ priorAttendedSessions: 3, reason: 'admin_adjusted' }) }))
  })

  it('does not add earlier lessons again when saving an unchanged count', async () => {
    prisma.studentProfile.findUnique.mockResolvedValue({ ...profile, priorAttendedSessions: 4 })
    jest.spyOn(service, 'getStudentDetail').mockResolvedValue({} as any)
    await service.updateStudent('student-1', { priorAttendedSessions: 4 }, 'admin-1')
    expect(prisma.studentProfile.update.mock.calls[0][0].data.priorAttendedSessions).toBe(4)
    expect(prisma.studentPriceHistory.create).not.toHaveBeenCalled()
  })

  it('clears earlier lessons from the previous package when moving courses', async () => {
    prisma.studentProfile.findUnique.mockResolvedValue({ ...profile, priorAttendedSessions: 4 })
    prisma.trainingPackage.findUnique.mockResolvedValue({ id: 2, isActive: true, totalSessions: 24, pricePerSession: 150000 })
    jest.spyOn(service, 'getStudentDetail').mockResolvedValue({} as any)
    await service.updateStudent('student-1', { packageId: 2 }, 'admin-1')
    expect(prisma.studentProfile.update.mock.calls[0][0].data.priorAttendedSessions).toBe(0)
  })

  it.each([-1, 1.5, null, 100001])('rejects invalid earlier lesson counts %s', async value => {
    expect((await validate(plainToInstance(UpdateStudentDto, { priorAttendedSessions: value }))).length).toBeGreaterThan(0)
  })

  it('allows resetting earlier lessons to zero', async () => {
    expect(await validate(plainToInstance(UpdateStudentDto, { priorAttendedSessions: 0 }))).toHaveLength(0)
  })

  it('counts the complete attendance history rather than the last 50 rows', async () => {
    prisma.attendance.count.mockResolvedValueOnce(73).mockResolvedValueOnce(123).mockResolvedValueOnce(1)
    const result = await (service as any).getStudentProgress({ ...profile, packageTotalSessions: 100 })
    expect(result.remainingSessions).toBe(27)
    expect(result.attendedSessions).toBe(73)
  })

  it('does not count absences or count both an absence and its attended makeup', async () => {
    prisma.attendance.count.mockResolvedValue(0)
    await progress()
    const where = prisma.attendance.count.mock.calls[0][0].where
    expect(where.status.in).toEqual(['present', 'late'])
    expect(where.studentId).toBe(profile.userId)
    expect(where.OR[0]).toEqual(expect.objectContaining({ isMakeup: false }))
    expect(where.OR[2]).toEqual(expect.objectContaining({ isMakeup: true, makeupFor: { session: expect.objectContaining({ class: { packageId: 1 }, sessionDate: expect.objectContaining({ gte: expect.any(Date) }) }) } }))
  })

  it('preserves student-specific totals when the catalogue quota differs', async () => {
    prisma.attendance.count.mockResolvedValue(2)
    const result = await (service as any).getStudentProgress({ ...profile, package: { totalSessions: 30 } })
    expect(result.totalSessions).toBe(12)
  })

  it('shows an unset balance honestly when admin has not configured a quota', async () => {
    prisma.attendance.count.mockResolvedValue(3)
    const result = await (service as any).getStudentProgress({ ...profile, packageTotalSessions: null, package: { totalSessions: null } })
    expect(result.totalSessions).toBeNull(); expect(result.remainingSessions).toBeNull(); expect(result.percentComplete).toBeNull()
    expect(result.attendedSessions).toBe(3)
  })

  it('never displays a negative remaining balance when attendance exceeds the quota', async () => {
    prisma.attendance.count.mockResolvedValue(15)
    const result = await progress()
    expect(result.remainingSessions).toBe(0); expect(result.extraSessions).toBe(3); expect(result.percentComplete).toBe(100)
  })

  it('uses the Vietnam calendar date for the active package boundary', async () => {
    prisma.attendance.count.mockResolvedValue(0)
    await (service as any).getStudentProgress({ ...profile, packageStartedAt: new Date('2026-10-31T18:00:00Z') })
    const session = prisma.attendance.count.mock.calls[0][0].where.OR[0].session
    expect(session.sessionDate.gte.toISOString()).toBe('2026-11-01T00:00:00.000Z')
    expect(session.status.not).toBe('cancelled')
  })

  it('configures only previously unset student quotas when admin changes the course quota', async () => {
    prisma.trainingPackage.findUnique.mockResolvedValue({ id: 1, pricePerSession: 120000 })
    prisma.trainingPackage.update.mockResolvedValue({ id: 1, pricePerSession: 120000, totalSessions: 24 })
    await service.updatePackage(1, { totalSessions: 24 }, 'admin-1')
    expect(prisma.studentProfile.updateMany).toHaveBeenCalledWith({ where: { packageId: 1, packageTotalSessions: null }, data: { packageTotalSessions: 24 } })
  })

  it('allows individual quota and price adjustments without resetting progress or leaving classes', async () => {
    jest.spyOn(service, 'getStudentDetail').mockResolvedValue({} as any)
    await service.updateStudent('student-1', { packageTotalSessions: 20, lockedPricePerSession: 90000 }, 'admin-1')
    const data = prisma.studentProfile.update.mock.calls[0][0].data
    expect(data.packageTotalSessions).toBe(20); expect(data.lockedPricePerSession).toBe(90000)
    expect(data).not.toHaveProperty('packageStartedAt')
    expect(prisma.classEnrollment.updateMany).not.toHaveBeenCalled()
    expect(prisma.studentPriceHistory.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ reason: 'admin_adjusted', lockedPrice: 90000, packageTotalSessions: 20, lockedById: 'admin-1' }) }))
  })

  it('starts a fresh package period only when moving to another course', async () => {
    prisma.trainingPackage.findUnique.mockResolvedValue({ id: 2, isActive: true, totalSessions: 24, pricePerSession: 150000 })
    jest.spyOn(service, 'getStudentDetail').mockResolvedValue({} as any)
    await service.updateStudent('student-1', { packageId: 2 }, 'admin-1')
    expect(prisma.studentProfile.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ packageId: 2, packageStartedAt: expect.any(Date), packageTotalSessions: 24, lockedPricePerSession: 150000 }) }))
    expect(prisma.classEnrollment.updateMany).toHaveBeenCalled()
  })

  it('keeps original attendance prices when editing an unbilled older attendance after repricing', async () => {
    prisma.classSession.findUnique.mockResolvedValue({ id: 'session-1', status: 'scheduled', class: { id: 10, coachId: 'coach-1' }, attendances: [{ studentId: 'student-1', unitPriceSnapshot: 120000, statement: null, madeUpBy: null }] })
    prisma.studentProfile.findMany.mockResolvedValue([{ userId: 'student-1', studentCode: 'HV-TEST', lockedPricePerSession: 200000 }])
    jest.spyOn(service, 'getSessionDetail').mockResolvedValue({} as any)
    await service.saveSessionAttendance('session-1', { items: [{ studentId: 'student-1', status: 'present' }] }, { id: 'coach-1', role: 'coach' })
    expect(prisma.attendance.upsert).toHaveBeenCalledWith(expect.objectContaining({ update: expect.objectContaining({ unitPriceSnapshot: 120000, amount: 120000 }) }))
  })

  it.each([0, -1, 1.5, null])('rejects invalid student session allowance %s', async value => {
    const dto = plainToInstance(UpdateStudentDto, { packageTotalSessions: value })
    expect((await validate(dto)).length).toBeGreaterThan(0)
  })

  it.each([CreatePackageDto, UpdatePackageDto])('validates configurable course totals in %p', async Dto => {
    const dto = plainToInstance(Dto, { code: 'TEST', name: 'Course A', audience: 'adult', pricePerSession: 120000, totalSessions: -1 })
    expect((await validate(dto)).some(error => error.property === 'totalSessions')).toBe(true)
  })

  it('accepts an individual free rate but rejects negative prices', async () => {
    expect(await validate(plainToInstance(UpdateStudentDto, { lockedPricePerSession: 0 }))).toHaveLength(0)
    expect((await validate(plainToInstance(UpdateStudentDto, { lockedPricePerSession: -1 }))).length).toBeGreaterThan(0)
    expect((await validate(plainToInstance(CreateStudentDto, { fullName: 'Student', packageId: 1, packageTotalSessions: 8, lockedPricePerSession: 90000 }))).length).toBe(0)
  })

  it('keeps per-student price and quota mutations restricted to admins', () => {
    expect(Reflect.getMetadata(ROLES_KEY, TrainingController.prototype.createStudent)).toEqual(['admin'])
    expect(Reflect.getMetadata(ROLES_KEY, TrainingController.prototype.updateStudent)).toEqual(['admin'])
  })
})
