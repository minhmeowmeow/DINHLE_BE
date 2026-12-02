import { Controller, Get, Post, Put, Delete, Body, Param, Query } from '@nestjs/common'
import { UsersService } from './users.service'
import { CreateUserDto, UpdateUserDto, ResetPasswordDto, UpdatePermissionsDto } from './dto/user.dto'
import { AdminOnly, CurrentUser, Roles } from 'src/auth/decorators'

// Global JwtAuthGuard + RolesGuard applied via APP_GUARD
@Controller('users')
@Roles('admin')
export class UsersController {
  constructor(private readonly usersService: UsersService) {}

  // GET /users?role=admin&search=nguyen&page=1&limit=20
  @Get()
  @Roles('admin', 'employee')
  findAll(
    @Query('role')   role?: string,
    @Query('search') search?: string,
    @Query('page')   page?: string,
    @Query('limit')  limit?: string,
  ) {
    return this.usersService.findAll({
      role,
      search,
      page:  page  ? +page  : 1,
      limit: limit ? +limit : 20,
    })
  }

  // GET /users/activity-logs — Chỉ Admin và Nhân viên quản lý
  @Get('activity-logs')
  @Roles('admin')
  getActivityLogs(
    @Query('userId') userId?: string,
    @Query('module') module?: string,
    @Query('search') search?: string,
    @Query('page')   page?: string,
    @Query('limit')  limit?: string,
  ) {
    return this.usersService.getActivityLogs({
      userId,
      module,
      search,
      page: page ? +page : 1,
      limit: limit ? +limit : 30,
    })
  }

  // GET /users/:id/activity-logs — Chỉ Admin và Nhân viên quản lý
  @Get(':id/activity-logs')
  @Roles('admin')
  getUserActivityLogs(
    @Param('id') id: string,
    @Query('page') page?: string,
    @Query('limit') limit?: string,
  ) {
    return this.usersService.getActivityLogs({
      userId: id,
      page: page ? +page : 1,
      limit: limit ? +limit : 30,
    })
  }

  // GET /users/:id
  @Get(':id')
  @Roles('admin', 'employee')
  findOne(@Param('id') id: string) {
    return this.usersService.findOne(id)
  }

  // POST /users
  @Post()
  create(@Body() dto: CreateUserDto, @CurrentUser() actor: any) {
    return this.usersService.create(dto, actor)
  }

  // PUT /users/:id/permissions — CHỈ duy nhất Admin bật/tắt quyền nhân viên
  @Put(':id/permissions')
  @AdminOnly()
  updatePermissions(@Param('id') id: string, @Body() dto: UpdatePermissionsDto) {
    return this.usersService.updatePermissions(id, dto)
  }

  // PUT /users/:id/password
  @Put(':id/password')
  resetPassword(@Param('id') id: string, @Body() dto: ResetPasswordDto, @CurrentUser() actor: any) {
    return this.usersService.resetPassword(id, dto, actor)
  }

  // PUT /users/:id
  @Put(':id')
  update(@Param('id') id: string, @Body() dto: UpdateUserDto, @CurrentUser() actor: any) {
    return this.usersService.update(id, dto, actor)
  }

  // DELETE /users/:id
  @Delete(':id')
  remove(@Param('id') id: string, @CurrentUser() actor: any) {
    return this.usersService.remove(id, actor)
  }
}
