import { Test } from '@nestjs/testing'
import { Reflector } from '@nestjs/core'
import { ConflictException, ValidationPipe, type INestApplication } from '@nestjs/common'
import request from 'supertest'
import { RolesGuard } from '../auth/guards/roles.guard'
import { TrialLessonController } from './trial-lesson.controller'
import { TrialLessonService } from './trial-lesson.service'
import { TrainingController } from './training.controller'
import { TrainingService } from './training.service'
import { ConsultationController } from './consultation.controller'
import { ConsultationService } from './consultation.service'

describe('Training management permissions', () => {
  let app: INestApplication
  const trial = { list: jest.fn(() => []), create: jest.fn(() => ({ id: 1 })), update: jest.fn(() => ({ id: 1 })), remove: jest.fn(() => ({ success: true })) }
  const course = {
    createPackage: jest.fn(() => ({ id: 1 })),
    updatePackage: jest.fn(() => ({ id: 1 })),
    deletePackage: jest.fn(() => ({ success: true })),
    previewClassSchedule: jest.fn(() => ({ entries: [], conflicts: [], conflictCount: 0 })),
    getDecemberBillingRolloverStatus: jest.fn(async () => ({ unpaidCount: 1, unpaidAmount: 120000 })),
    confirmDecemberBillingRollover: jest.fn(async () => ({ month: '2026-12' })),
    generateStatements: jest.fn(),
  }
  const consultation = { create: jest.fn(() => ({ receiptId: 'a9757e60-38d1-490f-9380-fb945cff82df' })), list: jest.fn(() => []), update: jest.fn() }
  const payload = { packageId: 1, title: 'Trial A', startsAt: '2099-12-01T10:00:00Z', endsAt: '2099-12-01T11:00:00Z', location: 'Test court', courtId: 2, capacity: 12, fee: 0 }
  beforeAll(async () => {
    const module = await Test.createTestingModule({ controllers: [TrialLessonController, TrainingController, ConsultationController], providers: [{ provide: TrialLessonService, useValue: trial }, { provide: TrainingService, useValue: course }, { provide: ConsultationService, useValue: consultation }] }).compile()
    app = module.createNestApplication({ logger: false })
    app.use((req: any, _res: any, next: () => void) => { req.user = { id: 'test-admin', role: req.headers['x-test-role'] || 'user' }; next() })
    app.useGlobalGuards(new RolesGuard(new Reflector()))
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true }))
    await app.init()
  })
  afterAll(async () => { await app.close() })
  beforeEach(() => jest.clearAllMocks())

  it.each(['user', 'employee', 'student', 'coach', 'guest'])('blocks %s from all course/trial mutations', async role => {
    const server = app.getHttpServer()
    await request(server).get('/training/trial-lessons').set('x-test-role', role).expect(403)
    await request(server).post('/training/trial-lessons').set('x-test-role', role).send(payload).expect(403)
    await request(server).patch('/training/trial-lessons/1').set('x-test-role', role).send({ title: 'Updated' }).expect(403)
    await request(server).delete('/training/trial-lessons/1').set('x-test-role', role).expect(403)
    await request(server).post('/training/packages').set('x-test-role', role).send({ code: 'TEST', name: 'Test course', audience: 'adult', pricePerSession: 0 }).expect(403)
    await request(server).patch('/training/packages/1').set('x-test-role', role).send({ name: 'Updated' }).expect(403)
    await request(server).delete('/training/packages/1').set('x-test-role', role).expect(403)
    expect(trial.create).not.toHaveBeenCalled()
    expect(course.deletePackage).not.toHaveBeenCalled()
  })

  it('allows admin to add, edit and remove courses and trials', async () => {
    const server = app.getHttpServer()
    await request(server).get('/training/trial-lessons').set('x-test-role', 'admin').expect(200)
    await request(server).post('/training/trial-lessons').set('x-test-role', 'admin').send(payload).expect(201)
    await request(server).patch('/training/trial-lessons/1').set('x-test-role', 'admin').send({ title: 'Updated' }).expect(200)
    await request(server).delete('/training/trial-lessons/1').set('x-test-role', 'admin').expect(200)
    await request(server).post('/training/packages').set('x-test-role', 'admin').send({ code: 'TEST', name: 'Test course', audience: 'adult', pricePerSession: 0 }).expect(201)
    await request(server).patch('/training/packages/1').set('x-test-role', 'admin').send({ name: 'Updated' }).expect(200)
    await request(server).delete('/training/packages/1').set('x-test-role', 'admin').expect(200)
    expect(trial.create).toHaveBeenCalled()
    expect(course.createPackage).toHaveBeenCalledWith(expect.anything(), 'test-admin')
  })

  it('lets admins configure trial package classification', async () => {
    await request(app.getHttpServer()).post('/training/packages').set('x-test-role', 'admin').send({ code: 'TRIAL', name: 'Trial package', audience: 'kid', pricePerSession: 0, totalSessions: 1, isTrial: true }).expect(201)
    expect(course.createPackage).toHaveBeenCalledWith(expect.objectContaining({ isTrial: true, totalSessions: 1 }), 'test-admin')
  })

  it('limits timetable previews to admins and validates date-only inputs', async () => {
    const schedule = { branchId: 1, courtId: 2, weekdays: [2], timeStart: '17:30', timeEnd: '18:30', weekStart: '2099-12-01' }
    const preview = () => request(app.getHttpServer()).post('/training/classes/schedule-preview')
    await preview().set('x-test-role', 'coach').send(schedule).expect(403)
    await preview().set('x-test-role', 'admin').send({ ...schedule, weekStart: '2099-02-30' }).expect(400)
    await preview().set('x-test-role', 'admin').send(schedule).expect(200)
    expect(course.previewClassSchedule).toHaveBeenCalledTimes(1)
  })

  it('restricts the December rollover to admins and applies the same check to December billing', async () => {
    const server = app.getHttpServer()
    const path = '/training/billing/december-rollover'
    const generateDecember = () => request(server).post('/training/statements/generate?view=count')
      .set('x-test-role', 'admin').send({ month: '2026-12' })

    await request(server).get(path).set('x-test-role', 'employee').expect(403)
    await request(server).post(path).set('x-test-role', 'employee').expect(403)
    await request(server).get(path).set('x-test-role', 'admin').expect(200, {
      unpaidCount: 1, unpaidAmount: 120000,
    })

    course.confirmDecemberBillingRollover.mockRejectedValueOnce(new ConflictException())
      .mockRejectedValueOnce(new ConflictException())
    await request(server).post(path).set('x-test-role', 'admin').expect(409)
    await generateDecember().expect(409)
    expect(course.generateStatements).not.toHaveBeenCalled()

    await request(server).post(path).set('x-test-role', 'admin').expect(201, { month: '2026-12' })
    await generateDecember().expect(201)
    expect(course.generateStatements).toHaveBeenCalledWith(expect.objectContaining({ month: '2026-12' }), false)
  })

  it('takes consultation account association from the request identity', async () => {
    await request(app.getHttpServer()).post('/training/consultations').send({ requestId: 'a9757e60-38d1-490f-9380-fb945cff82df', fullName: 'Test Parent', studentName: 'Test Student', phone: '0909123456', consent: true }).expect(201)
    expect(consultation.create).toHaveBeenCalledWith(expect.objectContaining({ studentName: 'Test Student' }), expect.objectContaining({ id: 'test-admin' }))
  })

  it('rejects attempts to choose another account or consultation source in submitted data', async () => {
    await request(app.getHttpServer()).post('/training/consultations').send({ requestId: 'a9757e60-38d1-490f-9380-fb945cff82df', fullName: 'Test Parent', phone: '0909123456', consent: true, accountId: 'another-account', source: 'account_creation', isTrial: true }).expect(400)
    expect(consultation.create).not.toHaveBeenCalled()
  })

  it.each(['user', 'employee', 'student', 'coach', 'guest'])('keeps trial contact information hidden from %s', async role => {
    await request(app.getHttpServer()).get('/training/consultations?type=trial').set('x-test-role', role).expect(403)
    expect(consultation.list).not.toHaveBeenCalled()
  })
})
