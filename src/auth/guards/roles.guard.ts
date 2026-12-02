import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ADMIN_ONLY_KEY, ROLES_KEY } from '../decorators/index';
import { resolveModuleFromPath, resolveStaffPermissions } from '../staff-permissions';

@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest();
    const { user } = request;
    const method = String(request.method || 'GET').toUpperCase();
    const url = String(request.originalUrl || request.url || '');

    // @AdminOnly() — chỉ duy nhất tài khoản Admin (không áp dụng cho nhân viên quản lý)
    const adminOnly = this.reflector.getAllAndOverride<boolean>(ADMIN_ONLY_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (adminOnly) {
      if (user?.role !== 'admin') {
        throw new ForbiddenException('Chỉ tài khoản Admin mới có quyền thực hiện thao tác này');
      }
      return true;
    }

    // Admin luôn có toàn quyền
    if (user?.role === 'admin') return true;

    // Lấy danh sách roles được phép từ decorator @Roles(...)
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    // Kiểm tra quyền chi tiết (On/Off do Admin cấu hình) cho mọi tài khoản nhân viên
    if (user?.role === 'employee') {
      const perms = resolveStaffPermissions(user);
      const isManager = perms?.staffType === 'manager';

      // Kiểm tra role: nhân viên quản lý (manager) được phép đi qua các route @Roles('admin')
      if (requiredRoles && requiredRoles.length > 0) {
        const roleAllowed =
          requiredRoles.includes('employee') ||
          (isManager && requiredRoles.includes('admin'));
        if (!roleAllowed) {
          throw new ForbiddenException(
            `Bạn không có quyền thực hiện thao tác này. Yêu cầu: ${requiredRoles.join(' hoặc ')}`,
          );
        }
      }

      if (perms) {
        // Kiểm tra quyền hành động (Xem / Sửa / Xóa)
        if (method === 'GET' && !perms.canView) {
          throw new ForbiddenException('Tài khoản của bạn đã bị Admin tắt quyền xem dữ liệu');
        }
        if (['POST', 'PUT', 'PATCH'].includes(method) && !perms.canEdit) {
          throw new ForbiddenException('Tài khoản của bạn đã bị Admin tắt quyền thêm/sửa dữ liệu');
        }
        if (method === 'DELETE' && !perms.canDelete) {
          throw new ForbiddenException('Tài khoản của bạn đã bị Admin tắt quyền xóa dữ liệu');
        }

        // Kiểm tra quyền theo phân hệ (module)
        const moduleKey = resolveModuleFromPath(url);
        if (moduleKey === 'reports') {
          throw new ForbiddenException('Chỉ tài khoản Admin mới có quyền xem phần Báo cáo');
        }
        if (moduleKey) {
          const isRead = method === 'GET';
          let allowed = perms[moduleKey];

          // Một số endpoint GET dùng chung giữa các phân hệ (xem danh sách sân/cơ sở/kho khi đặt sân/bán hàng)
          if (!allowed && isRead) {
            if (moduleKey === 'courts') {
              allowed = perms.bookings || perms.inventory || perms.sales;
            } else if (moduleKey === 'inventory' && /\/(warehouses|inventory\/warehouses)(\/|\?|$)/.test(url)) {
              allowed = perms.bookings || perms.sales || perms.inventory;
            } else if (moduleKey === 'accounts' && !/activity-logs/.test(url)) {
              allowed = perms.bookings || perms.sales;
            }
          }

          if (!allowed) {
            throw new ForbiddenException('Tài khoản của bạn không được cấp quyền cho phân hệ này (hoặc đã bị Admin tắt)');
          }
        }

        // Sau khi đã qua toàn bộ kiểm tra bật/tắt quyền, nhân viên quản lý được thực thi như Admin
        // trên các phân hệ nghiệp vụ (giữ nguyên role='employee' trên /users để không thể sửa Admin hoặc tự bật quyền)
        if (isManager && moduleKey !== 'accounts') {
          user.originalRole = user.role;
          user.role = 'admin';
        }
      }

      return true;
    }

    // Không có @Roles → cho phép tất cả đã đăng nhập
    if (!requiredRoles || requiredRoles.length === 0) return true;

    if (!requiredRoles.includes(user.role)) {
      throw new ForbiddenException(
        `Bạn không có quyền thực hiện thao tác này. Yêu cầu: ${requiredRoles.join(' hoặc ')}`,
      );
    }

    return true;
  }
}
