import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common'
import { Observable, tap } from 'rxjs'
import { PrismaService } from '../prisma/prisma.service'
import { resolveModuleFromPath } from './staff-permissions'

const SENSITIVE_KEYS = new Set([
  'password',
  'passwordHash',
  'password_hash',
  'current_password',
  'new_password',
  'token',
  'secret',
  'authorization',
])

const MODULE_LABELS: Record<string, string> = {
  bookings: 'Đặt sân',
  sales: 'Bán hàng',
  inventory: 'Kho hàng',
  training: 'Đào tạo',
  courts: 'Quản lý sân',
  reports: 'Báo cáo',
  accounts: 'Tài khoản',
}

function sanitizeMetadata(body: unknown): Record<string, unknown> | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(body as Record<string, unknown>)) {
    if (SENSITIVE_KEYS.has(k.toLowerCase())) continue
    if (typeof v === 'string') {
      out[k] = v.length > 160 ? `${v.slice(0, 160)}...` : v
    } else if (typeof v === 'number' || typeof v === 'boolean' || v === null) {
      out[k] = v
    } else if (k === 'permissions' && v && typeof v === 'object') {
      out[k] = v
    }
  }
  return Object.keys(out).length > 0 ? out : null
}

function describeAction(method: string, path: string, body: any): string {
  const clean = path.split('?')[0].replace(/^\/api(?=\/|$)/, '')
  if (clean === '/auth/login') return 'Đăng nhập hệ thống'
  if (/^\/users\/[^/]+\/permissions$/.test(clean)) return 'Bật / tắt quyền tài khoản nhân viên'
  if (/^\/users\/[^/]+\/password$/.test(clean)) return 'Đặt lại mật khẩu tài khoản'
  if (/^\/users\/[^/]+$/.test(clean) && method === 'PUT') {
    if (body?.full_name) return `Cập nhật / đổi tên tài khoản thành "${body.full_name}"`
    return 'Cập nhật thông tin tài khoản'
  }
  if (clean === '/users' && method === 'POST') return `Tạo tài khoản mới (${body?.username || ''})`
  if (/^\/users\/[^/]+$/.test(clean) && method === 'DELETE') return 'Xóa tài khoản'

  const verbMap: Record<string, string> = {
    POST: 'Tạo mới',
    PUT: 'Cập nhật',
    PATCH: 'Cập nhật',
    DELETE: 'Xóa',
  }
  const modKey = resolveModuleFromPath(clean)
  const modLabel = modKey ? MODULE_LABELS[modKey] : 'Hệ thống'
  return `${verbMap[method] || method} — ${modLabel} (${clean})`
}

@Injectable()
export class ActivityLogInterceptor implements NestInterceptor {
  constructor(private readonly prisma: PrismaService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const http = context.switchToHttp()
    const req = http.getRequest()
    const res = http.getResponse()
    const method = String(req?.method || 'GET').toUpperCase()
    const path = String(req?.originalUrl || req?.url || '').split('?')[0]

    // Chỉ ghi log các thao tác thay đổi dữ liệu (POST/PUT/PATCH/DELETE)
    if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) {
      return next.handle()
    }
    // Bỏ qua webhook bên ngoài / AI chat
    if (/^\/api\/(payment\/.*ipn|ai\/)/i.test(path)) {
      return next.handle()
    }

    return next.handle().pipe(
      tap({
        next: (responseData) => {
          const actor =
            req.user ||
            (path.endsWith('/auth/login') ? responseData?.user ?? responseData?.data?.user : null)
          if (!actor?.id || !actor?.username) return

          const role = actor.originalRole || actor.role || 'user'
          const modKey = resolveModuleFromPath(path)
          const moduleLabel = modKey ? MODULE_LABELS[modKey] : 'Hệ thống'
          const action = describeAction(method, path, req.body).slice(0, 255)
          const ip = String(req.headers?.['x-forwarded-for'] || req.ip || '').split(',')[0].trim().slice(0, 64)

          void this.prisma.userActivityLog
            .create({
              data: {
                userId: actor.id,
                username: String(actor.username).slice(0, 50),
                userFullName: String(actor.fullName || actor.full_name || actor.username).slice(0, 100),
                userRole: String(role).slice(0, 30),
                method,
                path: path.slice(0, 255),
                module: moduleLabel,
                action,
                statusCode: Number(res?.statusCode || 200),
                ipAddress: ip || null,
                metadata: sanitizeMetadata(req.body) as any,
              },
            })
            .catch(() => {})
        },
      }),
    )
  }
}
