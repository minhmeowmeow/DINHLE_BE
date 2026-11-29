import 'reflect-metadata'
import { BadRequestException, NotFoundException } from '@nestjs/common'
import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'
import { TrialLessonService } from './trial-lesson.service'
import { TrainingService } from './training.service'
import { CreateTrialLessonDto, UpdateTrialLessonDto } from './dto/trial-lesson.dto'

describe('Trial lesson management', () => {
  let prisma: any
  let service: TrialLessonService
  const nextDay = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10)
  const startsAt = `${nextDay}T10:00:00.000Z`
  const endsAt = `${nextDay}T11:00:00.000Z`
  const input = { packageId: 1, title: 'Trial lesson', startsAt, endsAt, location: 'Test court', courtId: 2, fee: 0, capacity: 12, isPublished: true }
  const existing = { id: 3, ...input, startsAt: new Date(startsAt), endsAt: new Date(endsAt) }
  beforeEach(() => {
    prisma = {
      trainingPackage: { findFirst: jest.fn().mockResolvedValue({ id: 1 }), findUnique: jest.fn().mockResolvedValue({ id: 1 }), update: jest.fn() },
      trainingTrialLesson: {
        findFirst: jest.fn().mockResolvedValue(existing), findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(async ({ data }) => ({ id: 3, ...data })),
        update: jest.fn(async ({ data }) => ({ ...existing, ...data })), delete: jest.fn(),
      },
      studentProfile: { update: jest.fn(), updateMany: jest.fn() },
      trainingConsultation: { deleteMany: jest.fn() },
      court: { findFirst: jest.fn().mockResolvedValue({ id: 2 }) },
      courtSlot: { findMany: jest.fn().mockResolvedValue([]) },
      booking: { findMany: jest.fn().mockResolvedValue([]) },
      fixedScheduleOccurrence: { findMany: jest.fn().mockResolvedValue([]) },
      trainingClass: { findMany: jest.fn().mockResolvedValue([]) },
      classSession: { findMany: jest.fn().mockResolvedValue([]) },
      $transaction: jest.fn((write) => write(prisma)),
      $queryRaw: jest.fn(),
    }
    service = new TrialLessonService(prisma)
  })

  it('creates a future trial with correctly parsed dates and a free fee', async () => {
    const result = await service.create(input)
    expect(result.id).toBe(3)
    expect(result.fee).toBe(0)
    expect(prisma.trainingTrialLesson.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ startsAt: new Date(startsAt), endsAt: new Date(endsAt), title: input.title, isPublished: true }) }))
  })

  it('rejects a trial before the current time', async () => {
    await expect(service.create({ ...input, startsAt: '2020-01-01T00:00:00Z', endsAt: '2020-01-01T01:00:00Z' })).rejects.toBeInstanceOf(BadRequestException)
    expect(prisma.trainingTrialLesson.create).not.toHaveBeenCalled()
  })

  it('rejects a published trial on a reserved court but allows a draft', async () => {
    prisma.booking.findMany.mockResolvedValue([{
      bookingDate: new Date(nextDay), timeStart: '17:30', timeEnd: '18:30', status: 'confirmed',
    }])
    await expect(service.create(input)).rejects.toThrow('Đặt sân lẻ')
    expect(prisma.trainingTrialLesson.create).not.toHaveBeenCalled()
    await expect(service.create({ ...input, isPublished: false })).resolves.toMatchObject({ isPublished: false })
  })

  it.each([startsAt, '2020-01-01T00:00:00Z'])('rejects an end time before or equal to the start (%s)', async end => {
    await expect(service.create({ ...input, endsAt: end })).rejects.toBeInstanceOf(BadRequestException)
  })

  it('rejects courses removed from recruitment', async () => {
    prisma.trainingPackage.findFirst.mockResolvedValue(null)
    await expect(service.create(input)).rejects.toBeInstanceOf(BadRequestException)
  })

  it('updates trial details, fee and publication status', async () => {
    const result = await service.update(3, { title: 'Updated lesson', fee: 50000, isPublished: false })
    expect(result.title).toBe('Updated lesson')
    expect(result.fee).toBe(50000)
    expect(result.isPublished).toBe(false)
  })

  it('validates a changed end time against the existing start', async () => {
    await expect(service.update(3, { endsAt: startsAt })).rejects.toBeInstanceOf(BadRequestException)
    expect(prisma.trainingTrialLesson.update).not.toHaveBeenCalled()
  })

  it('deletes a trial from recruitment while retaining consultation references', async () => {
    await service.remove(3)
    expect(prisma.trainingTrialLesson.update).toHaveBeenCalledWith({ where: { id: 3 }, data: { deletedAt: expect.any(Date), isPublished: false } })
    expect(prisma.trainingTrialLesson.delete).not.toHaveBeenCalled()
    expect(prisma.trainingConsultation.deleteMany).not.toHaveBeenCalled()
  })

  it('rejects editing or removing a missing trial', async () => {
    prisma.trainingTrialLesson.findFirst.mockResolvedValue(null)
    await expect(service.update(3, { title: 'Missing' })).rejects.toBeInstanceOf(NotFoundException)
    await expect(service.remove(3)).rejects.toBeInstanceOf(NotFoundException)
  })

  it('deletes a course without changing student prices or consultation data', async () => {
    await new TrainingService(prisma).deletePackage(1)
    expect(prisma.trainingPackage.update).toHaveBeenCalledWith({ where: { id: 1 }, data: { deletedAt: expect.any(Date), isActive: false } })
    expect(prisma.studentProfile.update).not.toHaveBeenCalled()
    expect(prisma.studentProfile.updateMany).not.toHaveBeenCalled()
    expect(prisma.trainingConsultation.deleteMany).not.toHaveBeenCalled()
  })

  it.each([{ title: ' ' }, { location: ' ' }, { capacity: 0 }, { capacity: 1.5 }, { fee: -1 }, { fee: 1.5 }, { startsAt: '2026-12-01T17:00' }, { packageId: null }])('validates trial input %o', async changes => {
    expect((await validate(plainToInstance(CreateTrialLessonDto, { ...input, ...changes }))).length).toBeGreaterThan(0)
  })

  it('rejects null required fields on partial updates', async () => {
    expect((await validate(plainToInstance(UpdateTrialLessonDto, { title: null, capacity: null }))).length).toBeGreaterThan(0)
  })
})
