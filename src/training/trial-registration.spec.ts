import { BadRequestException } from '@nestjs/common'
import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'
import { TrainingService } from './training.service'
import { CreatePackageDto, UpdatePackageDto } from './dto/training.dto'

describe('Trial package accounts', () => {
  let prisma: any
  let service: TrainingService
  const pkg = { id: 9, code: 'TRIAL-KID', name: 'Trial for children', audience: 'kid', pricePerSession: 0, totalSessions: 2, isTrial: true, isActive: true }
  const input = { fullName: 'Test Student', packageId: 9, guardianName: 'Test Parent', guardianPhone: '+84 909 123 456', dateOfBirth: '2017-10-07' }
  beforeEach(() => {
    prisma = {
      trainingPackage: { findUnique: jest.fn().mockResolvedValue(pkg), create: jest.fn().mockResolvedValue(pkg), update: jest.fn().mockResolvedValue(pkg) },
      packagePriceHistory: { create: jest.fn() },
      user: { findUnique: jest.fn().mockResolvedValue(null), create: jest.fn().mockResolvedValue({ id: 'student-1' }), update: jest.fn() },
      studentProfile: { create: jest.fn(async ({ data }) => ({ ...data, user: { id: 'student-1', username: 'HV-2026-0001', fullName: input.fullName }, package: pkg })), findUnique: jest.fn(), update: jest.fn() },
      studentPriceHistory: { create: jest.fn() }, classEnrollment: { create: jest.fn(), updateMany: jest.fn() },
      trainingConsultation: { create: jest.fn() },
    }
    prisma.$transaction = jest.fn(work => work(prisma))
    service = new TrainingService(prisma)
    jest.spyOn(service as any, 'generateStudentCode').mockResolvedValue({ code: 'HV-2026-0001', seq: 1 })
  })

  it('issues a trial account and queues verified contact details in the same transaction', async () => {
    const result = await service.createStudent(input, 'admin-1')
    expect(result.issuedCredentials.isTrial).toBe(true)
    expect(prisma.trainingConsultation.create).toHaveBeenCalledWith({ data: expect.objectContaining({ isTrial: true, source: 'account_creation', studentName: input.fullName, studentDateOfBirth: new Date('2017-10-07'), fullName: 'Test Parent', phone: '0909123456', contactRelationship: 'parent', accountId: 'student-1', accountUsername: 'HV-2026-0001', packageId: 9, packageName: pkg.name, email: null }) })
    expect(prisma.trainingConsultation.create.mock.calls[0][0].data).not.toHaveProperty('password')
    expect(prisma.studentProfile.create.mock.calls[0][0].data.packageTotalSessions).toBe(2)
  })

  it('does not issue credentials if the consultation transaction fails', async () => {
    prisma.trainingConsultation.create.mockRejectedValue(new Error('Database unavailable'))
    await expect(service.createStudent(input, 'admin-1')).rejects.toThrow('Database unavailable')
  })

  it('keeps ordinary account creation independent from the trial queue', async () => {
    prisma.trainingPackage.findUnique.mockResolvedValue({ ...pkg, isTrial: false })
    await service.createStudent({ fullName: 'Test Student', packageId: 9 }, 'admin-1')
    expect(prisma.trainingConsultation.create).not.toHaveBeenCalled()
  })

  it.each([{ guardianPhone: '' }, { guardianPhone: 'invalid' }, { guardianName: '' }])('requires usable contact details before creating a trial account: %o', async change => {
    await expect(service.createStudent({ ...input, ...change }, 'admin-1')).rejects.toBeInstanceOf(BadRequestException)
    expect(prisma.user.create).not.toHaveBeenCalled()
  })

  it('queues an existing account when admin changes it to a trial package', async () => {
    prisma.studentProfile.findUnique.mockResolvedValue({ userId: 'student-1', packageId: 1, lockedPricePerSession: 120000, packageTotalSessions: 12, user: { username: 'HV-OLD', fullName: input.fullName, email: 'hv-old@student.badmintonhub.local', phone: 'HV-OLD' }, guardianName: input.guardianName, guardianPhone: input.guardianPhone })
    jest.spyOn(service, 'getStudentDetail').mockResolvedValue({} as any)
    await service.updateStudent('student-1', { packageId: 9 }, 'admin-1')
    expect(prisma.trainingConsultation.create).toHaveBeenCalledWith({ data: expect.objectContaining({ source: 'package_change', accountId: 'student-1', accountUsername: 'HV-OLD', isTrial: true, phone: '0909123456' }) })
  })

  it('does not queue another consultation when saving the same trial package', async () => {
    prisma.studentProfile.findUnique.mockResolvedValue({ userId: 'student-1', packageId: 9, lockedPricePerSession: 0, packageTotalSessions: 2 })
    jest.spyOn(service, 'getStudentDetail').mockResolvedValue({} as any)
    await service.updateStudent('student-1', { packageId: 9 }, 'admin-1')
    expect(prisma.trainingConsultation.create).not.toHaveBeenCalled()
  })

  it('persists trial classification when editing a package', async () => {
    await service.updatePackage(9, { isTrial: false }, 'admin-1')
    expect(prisma.trainingPackage.update).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ isTrial: false }) }))
  })

  it.each([CreatePackageDto, UpdatePackageDto])('rejects non-boolean trial flags in %p', async Dto => {
    const errors = await validate(plainToInstance(Dto, { code: 'TRIAL', name: 'Trial', audience: 'kid', pricePerSession: 0, isTrial: 'true' }))
    expect(errors.some(error => error.property === 'isTrial')).toBe(true)
  })
})
