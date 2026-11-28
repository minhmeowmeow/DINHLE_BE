import { Injectable, CanActivate, ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { BRANCH_EMPLOYEE_KEY, ROLES_KEY } from '../decorators/index';


@Injectable()
export class RolesGuard implements CanActivate {
  constructor(private reflector: Reflector) {}

  canActivate(context: ExecutionContext): boolean {
    // Lấy danh sách roles được phép từ decorator @Roles(...)
    const requiredRoles = this.reflector.getAllAndOverride<string[]>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    // Không có @Roles → cho phép tất cả đã đăng nhập
    if (!requiredRoles || requiredRoles.length === 0) return true;

    const { user } = context.switchToHttp().getRequest();

    if (!requiredRoles.includes(user.role)) {
      throw new ForbiddenException(
        `Bạn không có quyền thực hiện thao tác này. Yêu cầu: ${requiredRoles.join(' hoặc ')}`,
      );
    }
    if (user.role === 'employee' && user.branchId && !user.warehouseId &&
        !this.reflector.getAllAndOverride<boolean>(BRANCH_EMPLOYEE_KEY, [
          context.getHandler(), context.getClass(),
        ])) {
      throw new ForbiddenException('Tài khoản nhân viên cơ sở chưa được cấp quyền cho chức năng này');
    }

    return true;
  }
}
