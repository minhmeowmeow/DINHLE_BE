import { Test, TestingModule } from '@nestjs/testing'
import { AuthService } from './auth.service'
import { PrismaService } from '../prisma/prisma.service'
import { JwtService } from '@nestjs/jwt'
import { ConfigService } from '@nestjs/config'
import { EmailService } from '../email/email.service'
import { BadRequestException, ForbiddenException, UnauthorizedException } from '@nestjs/common'
import * as bcrypt from 'bcrypt'
import { validate } from 'class-validator'
import { LoginDto, LoginPortal } from './dto/login.dto'

describe('AuthService', () => {
  let service: AuthService
  let users: { findFirst: jest.Mock }
  let avatars: { upsert: jest.Mock }
  let tokens: { sign: jest.Mock }
  let passwordHash: string

  beforeAll(async () => {
    passwordHash = await bcrypt.hash('Portal-Test-Password', 4)
  })

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: {
          user: { findFirst: jest.fn(), findUnique: jest.fn(), create: jest.fn(), update: jest.fn() },
          userAvatar: { upsert: jest.fn() },
        } },
        { provide: JwtService, useValue: { sign: jest.fn().mockReturnValue('mock-token') } },
        { provide: ConfigService, useValue: { get: jest.fn().mockReturnValue('7d') } },
        { provide: EmailService, useValue: { sendOtp: jest.fn(), sendBookingConfirmed: jest.fn() } },
      ],
    }).compile()

    service = module.get<AuthService>(AuthService)
    users = module.get<PrismaService>(PrismaService).user as unknown as typeof users
    avatars = module.get<PrismaService>(PrismaService).userAvatar as unknown as typeof avatars
    tokens = module.get(JwtService)
  })

  it('should be defined', () => {
    expect(service).toBeDefined()
  })

  it('replaces the signed-in account avatar and serves it at a new image URL', async () => {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
    avatars.upsert.mockImplementation(async ({ create }) => ({ id: create.id }))

    const first = await service.updateAvatar('self', png)
    const second = await service.updateAvatar('self', png)

    expect(first.avatar_url).toMatch(/^\/auth\/avatars\/[0-9a-f-]+$/)
    expect(second.avatar_url).not.toBe(first.avatar_url)
    expect(avatars.upsert).toHaveBeenLastCalledWith(expect.objectContaining({
      where: { userId: 'self' },
      update: expect.objectContaining({ contentType: 'image/png', image: Uint8Array.from(png) }),
    }))
  })

  it('rejects a non-image upload before writing to the database', async () => {
    await expect(service.updateAvatar('self', Buffer.from('<svg/>'))).rejects.toBeInstanceOf(BadRequestException)
    expect(avatars.upsert).not.toHaveBeenCalled()
  })

  const cases: [string, LoginPortal, boolean][] = [
    ['user', 'sales', true], ['user', 'training', false],
    ['employee', 'sales', true], ['employee', 'training', false],
    ['student', 'sales', false], ['student', 'training', true],
    ['coach', 'sales', false], ['coach', 'training', true],
    ['admin', 'sales', true], ['admin', 'training', true],
    ['guest', 'sales', false], ['guest', 'training', false],
  ]

  it.each(cases)('role %s in portal %s: allowed=%s', async (role, portal, allowed) => {
    users.findFirst.mockResolvedValue({
      id: 'account-id', username: 'account', passwordHash, role,
      fullName: 'Test account', warehouseId: null, warehouse: null,
    })
    const request = service.login({ username: 'account', password: 'Portal-Test-Password', portal })
    if (allowed) {
      const result = await request
      expect(result.token).toBe('mock-token')
      expect(result.user.role).toBe(role)
      expect(result.user).not.toHaveProperty('passwordHash')
      expect(tokens.sign).toHaveBeenCalledTimes(1)
    } else {
      await expect(request).rejects.toBeInstanceOf(ForbiddenException)
      expect(tokens.sign).not.toHaveBeenCalled()
    }
  })

  it('does not disclose the account portal before checking the password', async () => {
    users.findFirst.mockResolvedValue({ username: 'student', role: 'student', passwordHash })
    await expect(service.login({ username: 'student', password: 'Incorrect-Password', portal: 'sales' }))
      .rejects.toBeInstanceOf(UnauthorizedException)
    expect(tokens.sign).not.toHaveBeenCalled()
  })

  it('rejects unknown credentials without issuing a token', async () => {
    users.findFirst.mockResolvedValue(null)
    await expect(service.login({ username: 'unknown', password: 'Portal-Test-Password', portal: 'sales' }))
      .rejects.toBeInstanceOf(UnauthorizedException)
    expect(tokens.sign).not.toHaveBeenCalled()
  })

  it.each([undefined, null, '', 'other'])('rejects missing or invalid portal %s', async portal => {
    const dto = Object.assign(new LoginDto(), { username: 'account', password: 'Portal-Test-Password', portal })
    const errors = await validate(dto)
    expect(errors.some(error => error.property === 'portal')).toBe(true)
    await expect(service.login(dto)).rejects.toBeInstanceOf(BadRequestException)
    expect(users.findFirst).not.toHaveBeenCalled()
    expect(tokens.sign).not.toHaveBeenCalled()
  })
})
