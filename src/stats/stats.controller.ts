// src/stats/stats.controller.ts
import { Controller, Get, Query } from '@nestjs/common'
import { StatsService } from './stats.service'
import { AllowBranchEmployee, CurrentUser, Roles } from '../auth/decorators/index'

@Roles('admin', 'employee')
@Controller('stats')
export class StatsController {
  constructor(private readonly statsService: StatsService) {}

  // GET /api/stats/dashboard?range=7d|30d|month|today|all&branchId=...
  @Get('dashboard')
  getDashboard(
    @Query('range') range: string = '30d',
    @Query('branchId') branchId?: string,
  ) {
    return this.statsService.getDashboard(range, branchId)
  }

  // GET /api/stats/revenue-export?range=all|today|week|month|30d|custom&branchId=...&from=...&to=...
  @Get('revenue-export')
  @Roles('admin')
  getRevenueExport(
    @Query('range') range: string = 'all',
    @Query('branchId') branchId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.statsService.getRevenueExportReport(range, branchId, from, to)
  }

  // GET /api/stats/attendance-report?range=all|today|week|month|30d|custom&branchId=...&from=...&to=...&classId=...
  @Get('attendance-report')
  @Roles('admin')
  getAttendanceReport(
    @Query('range') range: string = 'all',
    @Query('branchId') branchId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
    @Query('classId') classId?: string,
  ) {
    return this.statsService.getAttendanceReport(range, branchId, from, to, classId)
  }

  @Get('court-occupancy')
  @Roles('admin')
  getCourtOccupancy(@Query('branchId') branchId?: string) {
    return this.statsService.getCourtOccupancy(branchId)
  }

  // GET /api/stats/employee-report?range=today|week|month|30d|date|custom&from=YYYY-MM-DD&to=YYYY-MM-DD
  @Get('employee-report')
  @AllowBranchEmployee()
  getEmployeeReport(
    @CurrentUser() user: any,
    @Query('range') range: string = 'today',
    @Query('branchId') branchId?: string,
    @Query('from') from?: string,
    @Query('to') to?: string,
  ) {
    return this.statsService.getEmployeeReport(user, range, branchId, from, to)
  }
}
