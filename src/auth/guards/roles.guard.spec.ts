import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthController } from '../auth.controller';
import { BookingsController } from '../../bookings/bookings.controller';
import { UsersController } from '../../users/users.controller';
import { RolesGuard } from './roles.guard';

describe('RolesGuard for account management', () => {
  const guard = new RolesGuard(new Reflector());
  const manager = { role: 'employee', permissions: { staffType: 'manager', accounts: true } };

  function context(
    controller: typeof UsersController | typeof AuthController | typeof BookingsController,
    handler: (...args: any[]) => unknown,
    method: string,
    url: string,
    user: object,
  ) {
    return {
      getClass: () => controller,
      getHandler: () => handler,
      switchToHttp: () => ({ getRequest: () => ({ user: { ...user }, method, url }) }),
    } as ExecutionContext;
  }

  it.each([
    ['GET', '/api/users', UsersController.prototype.findAll],
    ['GET', '/api/users/admin-id', UsersController.prototype.findOne],
    ['PUT', '/api/users/admin-id', UsersController.prototype.update],
    ['PUT', '/api/users/admin-id/password', UsersController.prototype.resetPassword],
    ['PUT', '/api/users/admin-id/permissions', UsersController.prototype.updatePermissions],
    ['GET', '/api/users/activity-logs', UsersController.prototype.getActivityLogs],
  ] as const)('reserves %s %s for admin accounts', (method, url, handler) => {
    expect(() => guard.canActivate(context(UsersController, handler, method, url, manager))).toThrow(ForbiddenException);
    expect(guard.canActivate(context(UsersController, handler, method, url, { role: 'admin' }))).toBe(true);
  });

  it('allows avatar changes even when business editing is turned off', () => {
    expect(guard.canActivate(context(AuthController, AuthController.prototype.updateAvatar, 'PUT', '/api/auth/me/avatar', {
      role: 'employee', permissions: { canView: false, canEdit: false },
    }))).toBe(true);
  });

  it('keeps the booking customer picker available with booking permission', () => {
    expect(guard.canActivate(context(BookingsController, BookingsController.prototype.searchCustomers, 'GET', '/api/bookings/customers', {
      role: 'employee', permissions: { bookings: true, accounts: false },
    }))).toBe(true);
  });
});
