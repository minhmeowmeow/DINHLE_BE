import 'reflect-metadata'
import { BadRequestException, NotFoundException } from '@nestjs/common'
import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'
import { ConsultationService } from './consultation.service'
import { ConsultationController } from './consultation.controller'
import { CreateConsultationDto, UpdateConsultationDto } from './dto/consultation.dto'
import { IS_PUBLIC_KEY, ROLES_KEY } from '../auth/decorators'

describe('Training consultations', () => {
  let service: ConsultationService
  let prisma: any
  const input = { requestId: 'a9757e60-38d1-490f-9380-fb945cff82df', fullName: 'Test Contact', studentName: 'Test Student', phone: '0909123456', consent: true }
  beforeEach(() => {
    prisma = {
      trainingPackage: { findFirst: jest.fn(), findMany: jest.fn() },
      trainingClass: { findFirst: jest.fn(), findMany: jest.fn() },
      trainingTrialLesson: { findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
      trainingConsultation: { findUnique: jest.fn(), upsert: jest.fn(), findMany: jest.fn(), count: jest.fn(), update: jest.fn() },
    }
    service = new ConsultationService(prisma)
  })

  it('accepts a consultation without choosing a package or class and returns only a receipt', async () => {
    const result = await service.create(input)
    expect(result).toEqual({ receiptId: input.requestId, message: expect.any(String) })
    expect(prisma.trainingConsultation.upsert).toHaveBeenCalledWith(expect.objectContaining({
      create: expect.objectContaining({ fullName: input.fullName, phone: input.phone, packageId: null, classId: null }),
    }))
    expect(result).not.toHaveProperty('phone')
    expect(result).not.toHaveProperty('internalNote')
  })

  it('reuses the same receipt when a client retries an already stored request', async () => {
    prisma.trainingConsultation.findUnique.mockResolvedValue({ id: input.requestId })
    expect((await service.create(input)).receiptId).toBe(input.requestId)
    expect(prisma.trainingConsultation.upsert).not.toHaveBeenCalled()
  })

  it('uses an atomic upsert keyed by request UUID to prevent concurrent duplicates', async () => {
    await Promise.all([service.create(input), service.create(input)])
    for (const [query] of prisma.trainingConsultation.upsert.mock.calls) {
      expect(query.where).toEqual({ id: input.requestId })
      expect(query.update).toEqual({})
    }
  })

  it('stores package and class names so later catalogue edits preserve the request', async () => {
    prisma.trainingPackage.findFirst.mockResolvedValue({ id: 1, name: 'Package A' })
    prisma.trainingClass.findFirst.mockResolvedValue({ id: 2, name: 'Class A', packageId: 1, package: { name: 'Package A' } })
    await service.create({ ...input, packageId: 1, classId: 2 })
    expect(prisma.trainingConsultation.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ packageId: 1, classId: 2, packageName: 'Package A', className: 'Class A' }) }))
  })

  it('rejects a class belonging to another package', async () => {
    prisma.trainingPackage.findFirst.mockResolvedValue({ id: 1, name: 'Package A' })
    prisma.trainingClass.findFirst.mockResolvedValue({ id: 2, name: 'Class B', packageId: 3 })
    await expect(service.create({ ...input, packageId: 1, classId: 2 })).rejects.toBeInstanceOf(BadRequestException)
    expect(prisma.trainingConsultation.upsert).not.toHaveBeenCalled()
  })

  it.each([{ packageId: 1 }, { classId: 2 }])('rejects unavailable selection %o', async selection => {
    await expect(service.create({ ...input, ...selection })).rejects.toBeInstanceOf(BadRequestException)
    expect(prisma.trainingConsultation.upsert).not.toHaveBeenCalled()
  })

  it('publishes only safe catalogue fields and remaining seats', async () => {
    prisma.trainingPackage.findMany.mockResolvedValue([{ id: 1, name: 'Package A', pricePerSession: '120000' }])
    prisma.trainingClass.findMany.mockResolvedValue([{ id: 2, name: 'Class A', capacity: 10, _count: { enrollments: 8 } }])
    const result = await service.getCatalog()
    expect(result.packages[0].pricePerSession).toBe(120000)
    expect(result.classes[0].seatsLeft).toBe(2)
    const query = prisma.trainingClass.findMany.mock.calls[0][0]
    expect(query.select).not.toHaveProperty('students')
    expect(query.select).not.toHaveProperty('coach')
    expect(query.where).toEqual({ isActive: true, package: { isActive: true, deletedAt: null }, branch: { isActive: true } })
    expect(prisma.trainingTrialLesson.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ deletedAt: null, isPublished: true, startsAt: { gt: expect.any(Date) }, package: { isActive: true, deletedAt: null } }) }))
  })

  it('paginates and filters the admin queue', async () => {
    prisma.trainingConsultation.findMany.mockResolvedValue([])
    prisma.trainingConsultation.count.mockResolvedValue(21)
    const result = await service.list({ page: 2, status: 'new' })
    expect(result).toEqual({ items: [], total: 21, page: 2, pageSize: 20 })
    expect(prisma.trainingConsultation.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { status: 'new' }, skip: 20, take: 20 }))
  })

  it('saves follow-up status and internal notes', async () => {
    prisma.trainingConsultation.findUnique.mockResolvedValue({ id: input.requestId })
    await service.update(input.requestId, { status: 'contacted', internalNote: 'Follow up tomorrow' })
    expect(prisma.trainingConsultation.update).toHaveBeenCalledWith({ where: { id: input.requestId }, data: { status: 'contacted', internalNote: 'Follow up tomorrow' } })
  })

  it('reports a missing request rather than silently succeeding', async () => {
    await expect(service.update(input.requestId, { status: 'closed' })).rejects.toBeInstanceOf(NotFoundException)
  })

  it('normalizes phone and contact details before validation', async () => {
    const dto = plainToInstance(CreateConsultationDto, { ...input, fullName: '  Test Contact  ', phone: '+84 909 123 456' })
    expect(await validate(dto)).toHaveLength(0)
    expect(dto.phone).toBe('0909123456')
    expect(dto.fullName).toBe('Test Contact')
  })

  it.each([{ fullName: ' ' }, { phone: 'invalid' }, { consent: false }, { consent: 'true' }, { requestId: 'invalid' }, { email: 'invalid' }, { message: 'x'.repeat(1001) }, { packageId: -1 }])('rejects invalid submission %o', async change => {
    expect((await validate(plainToInstance(CreateConsultationDto, { ...input, ...change }))).length).toBeGreaterThan(0)
  })

  it('rejects an invalid admin status', async () => {
    expect((await validate(plainToInstance(UpdateConsultationDto, { status: 'arbitrary' }))).length).toBeGreaterThan(0)
  })

  it('saves an immutable snapshot of the requested trial schedule', async () => {
    const startsAt = new Date(Date.now() + 86400000)
    prisma.trainingTrialLesson.findFirst.mockResolvedValue({ id: 5, title: 'Trial A', startsAt, packageId: 1, package: { name: 'Course A' } })
    await service.create({ ...input, trialLessonId: 5 })
    expect(prisma.trainingConsultation.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ trialLessonId: 5, trialTitle: 'Trial A', trialStartsAt: startsAt, packageId: 1, packageName: 'Course A' }) }))
  })

  it('rejects past, unpublished or deleted trial selections', async () => {
    await expect(service.create({ ...input, trialLessonId: 5 })).rejects.toBeInstanceOf(BadRequestException)
    expect(prisma.trainingConsultation.upsert).not.toHaveBeenCalled()
    expect(prisma.trainingTrialLesson.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ startsAt: { gt: expect.any(Date) }, isPublished: true, deletedAt: null }) }))
  })

  it('rejects a trial attached to another selected course', async () => {
    prisma.trainingPackage.findFirst.mockResolvedValue({ id: 1, name: 'Course A' })
    prisma.trainingTrialLesson.findFirst.mockResolvedValue({ id: 5, packageId: 2 })
    await expect(service.create({ ...input, packageId: 1, trialLessonId: 5 })).rejects.toBeInstanceOf(BadRequestException)
  })

  it('rejects ambiguous requests for both a regular class and a trial', async () => {
    await expect(service.create({ ...input, classId: 2, trialLessonId: 5 })).rejects.toBeInstanceOf(BadRequestException)
    expect(prisma.trainingConsultation.upsert).not.toHaveBeenCalled()
  })

  it('keeps personal information behind admin authorization while allowing public submission', () => {
    for (const method of ['list', 'update']) {
      expect(Reflect.getMetadata(ROLES_KEY, ConsultationController.prototype[method])).toEqual(['admin'])
      expect(Reflect.getMetadata(IS_PUBLIC_KEY, ConsultationController.prototype[method])).not.toBe(true)
    }
    for (const method of ['catalog', 'create']) expect(Reflect.getMetadata(IS_PUBLIC_KEY, ConsultationController.prototype[method])).toBe(true)
  })

  it('saves a trial package request with student, parent and verified account snapshots', async () => {
    prisma.trainingPackage.findFirst.mockResolvedValue({ id: 9, name: 'Trial package', isTrial: true })
    await service.create({ ...input, packageId: 9, studentDateOfBirth: '2017-10-07', contactRelationship: 'parent' }, { id: 'verified-account', username: 'HV-2026-0001' })
    expect(prisma.trainingConsultation.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ isTrial: true, studentName: input.studentName, studentDateOfBirth: new Date('2017-10-07'), fullName: input.fullName, phone: input.phone, contactRelationship: 'parent', accountId: 'verified-account', accountUsername: 'HV-2026-0001', source: 'website' }) }))
  })

  it('accepts anonymous trial registration and never invents an account association', async () => {
    prisma.trainingPackage.findFirst.mockResolvedValue({ id: 9, name: 'Trial package', isTrial: true })
    await service.create({ ...input, packageId: 9 })
    expect(prisma.trainingConsultation.upsert).toHaveBeenCalledWith(expect.objectContaining({ create: expect.objectContaining({ isTrial: true, accountId: null, accountUsername: null }) }))
  })

  it('requires an explicit student name when registering for a trial package', async () => {
    prisma.trainingPackage.findFirst.mockResolvedValue({ id: 9, name: 'Trial package', isTrial: true })
    await expect(service.create({ ...input, studentName: undefined, packageId: 9 })).rejects.toBeInstanceOf(BadRequestException)
    expect(prisma.trainingConsultation.upsert).not.toHaveBeenCalled()
  })

  it('rejects a future student birthday', async () => {
    await expect(service.create({ ...input, studentDateOfBirth: '2099-01-01' })).rejects.toBeInstanceOf(BadRequestException)
  })

  it('filters trial registrations independently from consultation status', async () => {
    prisma.trainingConsultation.findMany.mockResolvedValue([])
    prisma.trainingConsultation.count.mockResolvedValue(0)
    await service.list({ type: 'trial', status: 'new' })
    expect(prisma.trainingConsultation.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { isTrial: true, status: 'new' } }))
  })

  it.each([{ studentName: ' ' }, { studentDateOfBirth: '2017-02-30' }, { contactRelationship: 'invalid' }])('rejects invalid student details %o', async change => {
    expect((await validate(plainToInstance(CreateConsultationDto, { ...input, ...change }))).length).toBeGreaterThan(0)
  })
})
