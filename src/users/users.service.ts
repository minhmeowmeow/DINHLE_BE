import { Injectable, NotFoundException, ConflictException, BadRequestException, ForbiddenException } from '@nestjs/common'
import { PrismaService } from '../prisma/prisma.service'
import { CreateUserDto, UpdateUserDto, ResetPasswordDto, UpdatePermissionsDto } from './dto/user.dto'
import { resolveStaffPermissions, sanitizePermissionsInput } from '../auth/staff-permissions'
import { invalidateJwtUserCache } from '../auth/strategies/jwt.strategy'
import * as bcrypt from 'bcrypt'

const USER_SELECT = {
  id: true, username: true, fullName: true, email: true, phone: true,
  address: true, gender: true, dateOfBirth: true, role: true,
  warehouseId: true, branchId: true, permissions: true,
  warehouse: { select: { id: true, name: true, isHub: true } },
  createdAt: true, updatedAt: true,
} as const

@Injectable()
export class UsersService {
  constructor(private prisma: PrismaService) {}

  // ── Map Prisma User → snake_case (FE's transformUser() đọc) ──
  private mapUser(u: any) {
    return {
      id:            u.id,
      user_code:     '',
      username:      u.username,
      full_name:     u.fullName,
      email:         u.email,
      phone:         u.phone,
      address:       u.address ?? null,
      gender:        u.gender ?? null,
      date_of_birth: u.dateOfBirth ? new Date(u.dateOfBirth).toISOString().split('T')[0] : null,
      role:          u.role,
      warehouse_id:  u.warehouseId ?? null,
      warehouse_name: u.warehouse?.name ?? null,
      branch_id:     u.branchId ?? null,
      permissions:   u.role === 'employee' ? resolveStaffPermissions(u) : null,
      created_at:    u.createdAt,
      updated_at:    u.updatedAt ?? u.createdAt,
    }
  }

  // ── GET /users ──────────────────────────────────────────────
  async findAll(filters: { role?: string; search?: string; page?: number; limit?: number }) {
    const { role, search, page = 1, limit = 20 } = filters
    const where: any = {}
    if (role) where.role = role
    if (search) {
      where.OR = [
        { username:  { contains: search, mode: 'insensitive' } },
        { fullName:  { contains: search, mode: 'insensitive' } },
        { email:     { contains: search, mode: 'insensitive' } },
        { phone:     { contains: search, mode: 'insensitive' } },
      ]
    }

    const [users, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        select:  USER_SELECT,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      this.prisma.user.count({ where }),
    ])

    return {
      success: true,
      data: users.map(u => this.mapUser(u)),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    }
  }

  // ── GET /users/:id ──────────────────────────────────────────
  async findOne(id: string) {
    const user = await this.prisma.user.findUnique({ where: { id }, select: USER_SELECT })
    if (!user) throw new NotFoundException('Không tìm thấy người dùng')
    return this.mapUser(user)
  }

  // ── POST /users ─────────────────────────────────────────────
  async create(dto: CreateUserDto, actor?: any) {
    if (dto.role === 'student') {
      throw new BadRequestException('Tạo tài khoản học viên tại mục Đào tạo → Học viên')
    }
    if (dto.role === 'admin' && actor && actor.role !== 'admin') {
      throw new ForbiddenException('Chỉ Admin mới có quyền tạo tài khoản Admin')
    }
    const isManager = dto.role === 'employee' && dto.permissions?.staffType === 'manager'
    await this.validateAssignment(dto.role, dto.branch_id, dto.warehouse_id, isManager)
    const existing = await this.prisma.user.findFirst({
      where: { OR: [{ username: dto.username }, { email: dto.email }, { phone: dto.phone }] },
    })
    if (existing) {
      if (existing.username === dto.username) throw new ConflictException('Username đã tồn tại')
      if (existing.email === dto.email)       throw new ConflictException('Email đã được đăng ký')
      if (existing.phone === dto.phone)       throw new ConflictException('Số điện thoại đã được đăng ký')
    }

    const passwordHash = await bcrypt.hash(dto.password, 10)
    const permissions =
      dto.role === 'employee' && actor?.role === 'admin' && dto.permissions
        ? (sanitizePermissionsInput(dto.permissions) as any)
        : undefined
    const user = await this.prisma.user.create({
      data: {
        username:    dto.username,
        passwordHash,
        fullName:    dto.full_name,
        email:       dto.email,
        phone:       dto.phone,
        address:     dto.address,
        gender:      dto.gender as any,
        dateOfBirth: dto.date_of_birth ? new Date(dto.date_of_birth) : undefined,
        role:        dto.role as any ?? 'user',
        warehouseId: dto.warehouse_id ?? null,
        branchId: dto.branch_id ?? null,
        ...(permissions && { permissions }),
      },
      select: USER_SELECT,
    })

    return this.mapUser(user)
  }

  // ── PUT /users/:id ──────────────────────────────────────────
  async update(id: string, dto: UpdateUserDto, actor?: any) {
    const current = await this.findOne(id)
    if (actor && actor.role !== 'admin') {
      if (current.role === 'admin' || dto.role === 'admin') {
        throw new ForbiddenException('Chỉ Admin mới có quyền chỉnh sửa tài khoản Admin')
      }
      if (dto.permissions !== undefined) {
        throw new ForbiddenException('Chỉ Admin mới có quyền bật/tắt quyền của nhân viên')
      }
    }
    const role = dto.role ?? current.role
    if (role === 'student' && current.role !== 'student') {
      throw new BadRequestException('Tạo tài khoản học viên tại mục Đào tạo → Học viên')
    }
    const nextPerms =
      role === 'employee'
        ? (dto.permissions !== undefined && dto.permissions !== null
            ? sanitizePermissionsInput(dto.permissions, current.permissions?.staffType ?? 'branch_staff')
            : current.permissions)
        : null
    const isManager = role === 'employee' && nextPerms?.staffType === 'manager'
    const branchId = role === 'employee'
      ? (dto.branch_id === undefined ? current.branch_id : dto.branch_id)
      : null
    if (dto.role !== undefined || dto.branch_id !== undefined || dto.warehouse_id !== undefined) {
      await this.validateAssignment(role, branchId, dto.warehouse_id === undefined ? current.warehouse_id : dto.warehouse_id, isManager)
    }
    const user = await this.prisma.user.update({
      where: { id },
      data: {
        ...(dto.full_name    !== undefined && { fullName:    dto.full_name }),
        ...(dto.email        !== undefined && { email:       dto.email }),
        ...(dto.phone        !== undefined && { phone:       dto.phone }),
        ...(dto.address      !== undefined && { address:     dto.address }),
        ...(dto.gender       !== undefined && { gender:      dto.gender as any }),
        ...(dto.role         !== undefined && { role:        dto.role as any }),
        ...(dto.date_of_birth !== undefined && {
          dateOfBirth: dto.date_of_birth ? new Date(dto.date_of_birth) : null,
        }),
        ...(dto.warehouse_id !== undefined && { warehouseId: dto.warehouse_id ?? null }),
        ...(actor?.role === 'admin' && dto.permissions !== undefined && {
          permissions: role === 'employee' && nextPerms ? (nextPerms as any) : null,
        }),
        branchId,
      },
      select: USER_SELECT,
    })
    invalidateJwtUserCache(id)
    return this.mapUser(user)
  }

  // ── PUT /users/:id/permissions (Admin only) ─────────────────
  async updatePermissions(id: string, dto: UpdatePermissionsDto) {
    const current = await this.findOne(id)
    if (current.role !== 'employee') {
      throw new BadRequestException('Chỉ áp dụng bật/tắt quyền cho tài khoản nhân viên')
    }
    const nextPerms = sanitizePermissionsInput(
      dto.permissions ?? {},
      current.permissions?.staffType ?? 'branch_staff',
    )
    const user = await this.prisma.user.update({
      where: { id },
      data: { permissions: nextPerms as any },
      select: USER_SELECT,
    })
    invalidateJwtUserCache(id)
    return this.mapUser(user)
  }

  private async validateAssignment(
    role?: string,
    branchId?: number | null,
    warehouseId?: number | null,
    isManager = false,
  ) {
    if (role !== 'employee') {
      if (branchId) throw new BadRequestException('Chỉ tài khoản nhân viên được gán cơ sở')
      return
    }
    if (isManager && !branchId && !warehouseId) return

    const [branch, warehouse] = await Promise.all([
      branchId ? this.prisma.branch.findFirst({ where: { id: branchId, isActive: true } }) : null,
      warehouseId ? this.prisma.warehouse.findUnique({ where: { id: warehouseId } }) : null,
    ])
    if (branchId && !branch) throw new BadRequestException('Cơ sở không tồn tại hoặc đã ngừng hoạt động')
    if (warehouseId && !warehouse) throw new BadRequestException('Không tìm thấy kho hàng')
    if (!isManager && !branch && !warehouse?.isHub && !warehouse?.branchId) {
      throw new BadRequestException('Vui lòng chọn cơ sở làm việc hoặc kho hàng')
    }
    if (branch && warehouse && warehouse.branchId && warehouse.branchId !== branch.id) {
      throw new BadRequestException('Kho hàng phải thuộc cơ sở đã chọn')
    }
  }

  // ── PUT /users/:id/password ─────────────────────────────────
  async resetPassword(id: string, dto: ResetPasswordDto, actor?: any) {
    const current = await this.findOne(id)
    if (actor && actor.role !== 'admin' && current.role === 'admin') {
      throw new ForbiddenException('Chỉ Admin mới có quyền đặt lại mật khẩu tài khoản Admin')
    }
    const newPassword = dto.new_password.trim()
    if (newPassword.length < 6) {
      throw new BadRequestException('Mật khẩu mới ít nhất 6 ký tự')
    }
    const passwordHash = await bcrypt.hash(newPassword, 10)
    await this.prisma.user.update({ where: { id }, data: { passwordHash } })
    return { message: 'Đổi mật khẩu thành công' }
  }

  // ── GET /users/activity-logs ────────────────────────────────
  async getActivityLogs(filters: {
    userId?: string
    module?: string
    search?: string
    page?: number
    limit?: number
  }) {
    const { userId, module, search, page = 1, limit = 30 } = filters
    const where: any = {}
    if (userId) where.userId = userId
    if (module && module !== 'all') where.module = module
    if (search) {
      where.OR = [
        { username: { contains: search, mode: 'insensitive' } },
        { userFullName: { contains: search, mode: 'insensitive' } },
        { action: { contains: search, mode: 'insensitive' } },
        { path: { contains: search, mode: 'insensitive' } },
      ]
    }

    const [logs, total] = await Promise.all([
      this.prisma.userActivityLog.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: {
          user: { select: { id: true, fullName: true, username: true, role: true } },
        },
      }),
      this.prisma.userActivityLog.count({ where }),
    ])

    return {
      success: true,
      data: logs.map((log) => ({
        id: log.id,
        userId: log.userId,
        username: log.user?.username || log.username,
        userFullName: log.user?.fullName || log.userFullName,
        userRole: log.user?.role || log.userRole,
        method: log.method,
        path: log.path,
        module: log.module,
        action: log.action,
        statusCode: log.statusCode,
        ipAddress: log.ipAddress,
        metadata: log.metadata,
        createdAt: log.createdAt,
      })),
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
    }
  }

  // ── DELETE /users/:id ───────────────────────────────────────
  async remove(id: string, actor?: any) {
    const current = await this.findOne(id)
    if (actor && actor.role !== 'admin' && current.role === 'admin') {
      throw new ForbiddenException('Chỉ Admin mới có quyền xóa tài khoản Admin')
    }
    await this.prisma.user.delete({ where: { id } })
    invalidateJwtUserCache(id)
    return { message: 'Đã xóa người dùng' }
  }
}
