import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseIntPipe,
  ParseFilePipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common'
import { FileInterceptor } from '@nestjs/platform-express'
import { Throttle } from '@nestjs/throttler'
import { AllowBranchEmployee, CurrentUser, Roles } from '../auth/decorators/index'
import { TrainingService } from './training.service'
import {
  AddBillingExtraSessionsDto,
  CancelLeaveRequestDto,
  CancelStatementDto,
  CreateCoachDto,
  CreateLeaveRequestDto,
  CreatePackageDto,
  CreateStudentDto,
  CreateTrainingClassDto,
  EnrollStudentsDto,
  GenerateStatementsDto,
  MarkStatementPaidDto,
  OpenSessionDto,
  RecordTuitionPaymentDetailsDto,
  RenewTrainingDto,
  ReviewLeaveRequestDto,
  SaveSessionAttendanceDto,
  StudentCheckoutSepayDto,
  TrainingSchedulePreviewDto,
  UpdateCoachDto,
  UpdateClassSessionScheduleDto,
  CancelClassSessionDto,
  ClassSessionSlotDto,
  UpdateEnrollmentDto,
  UpdatePackageDto,
  UpdateStudentDto,
  UpdateTrainingClassDto,
} from './dto/training.dto'

@Throttle({ default: { ttl: 1000, limit: 25 } })
@Controller('training')
export class TrainingController {
  constructor(private readonly trainingService: TrainingService) {}

  // ── Legacy Packages ────────────────────────────────────────────────────────
  @Get('packages')
  listPackages(@Query('includeInactive') includeInactive?: string) {
    return this.trainingService.listPackages(includeInactive === 'true')
  }

  @Post('packages')
  @Roles('admin')
  createPackage(@Body() dto: CreatePackageDto, @CurrentUser() user: any) {
    return this.trainingService.createPackage(dto, user.id)
  }

  @Patch('packages/:id')
  @Roles('admin')
  updatePackage(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdatePackageDto,
    @CurrentUser() user: any,
  ) {
    return this.trainingService.updatePackage(id, dto, user.id)
  }

  @Get('packages/:id/price-history')
  @Roles('admin')
  getPackagePriceHistory(@Param('id', ParseIntPipe) id: number) {
    return this.trainingService.getPackagePriceHistory(id)
  }

  @Delete('packages/:id')
  @Roles('admin')
  deletePackage(@Param('id', ParseIntPipe) id: number) {
    return this.trainingService.deletePackage(id)
  }

  // ── Periods (Dynamic Years & Months from Data) ────────────────────────────
  @Get('periods')
  @Roles('admin', 'coach')
  getTrainingPeriods() {
    return this.trainingService.getTrainingPeriods()
  }

  // ── Students ───────────────────────────────────────────────────────────────
  @Get('students')
  @Roles('admin', 'coach')
  listStudents(
    @Query('trainingMode') trainingMode: 'monthly' | 'private' | undefined,
    @Query('audience') audience: 'kid' | 'adult' | undefined,
    @Query('packageId') packageId: string | undefined,
    @Query('classId') classId: string | undefined,
    @Query('branchId') branchId: string | undefined,
    @Query('status') status: string | undefined,
    @Query('periodMonth') periodMonth: string | undefined,
    @Query('periodYear') periodYear: string | undefined,
    @Query('tuitionStatus') tuitionStatus: 'paid' | 'unpaid' | undefined,
    @Query('search') search: string | undefined,
    @CurrentUser() user: any,
    @Query('isGaChien') isGaChien?: string,
  ) {
    return this.trainingService.listStudents(
      {
        trainingMode,
        audience,
        packageId: packageId ? Number(packageId) : undefined,
        classId: classId ? Number(classId) : undefined,
        branchId: branchId ? Number(branchId) : undefined,
        status,
        periodMonth,
        periodYear,
        tuitionStatus,
        search,
        isGaChien: isGaChien === undefined ? undefined : isGaChien === 'true',
      },
      user,
    )
  }

  @Get('students/:id')
  @Roles('admin', 'coach')
  getStudentDetail(@Param('id') id: string, @CurrentUser() user: any) {
    return this.trainingService.getStudentDetail(id, user)
  }

  @Post('students')
  @Roles('admin')
  createStudent(@Body() dto: CreateStudentDto, @CurrentUser() user: any) {
    return this.trainingService.createStudent(dto, user.id)
  }

  @Patch('students/:id')
  @Roles('admin')
  updateStudent(
    @Param('id') id: string,
    @Body() dto: UpdateStudentDto,
    @CurrentUser() user: any,
  ) {
    return this.trainingService.updateStudent(id, dto, user.id)
  }

  @Post('students/:id/renew')
  @Roles('admin', 'employee')
  renewStudentTraining(
    @Param('id') id: string,
    @Body() dto: RenewTrainingDto,
    @CurrentUser() user: any,
  ) {
    return this.trainingService.renewStudentTraining(id, dto, user)
  }

  @Delete('students/:id')
  @Roles('admin')
  deleteStudent(@Param('id') id: string, @CurrentUser() user: any) {
    return this.trainingService.deleteStudent(id, user.id)
  }

  // ── Coaches & Timetable ────────────────────────────────────────────────────
  @Get('coaches')
  @Roles('admin')
  listCoaches() {
    return this.trainingService.listCoaches()
  }

  @Post('coaches')
  @Roles('admin')
  createCoach(@Body() dto: CreateCoachDto) {
    return this.trainingService.createCoach(dto)
  }

  @Patch('coaches/:id')
  @Roles('admin')
  updateCoach(@Param('id') id: string, @Body() dto: UpdateCoachDto) {
    return this.trainingService.updateCoach(id, dto)
  }

  @Delete('coaches/:id')
  @Roles('admin')
  deleteCoach(
    @Param('id') id: string,
    @Query('transferToCoachId') transferToCoachId: string | undefined,
    @Query('deleteClasses') deleteClasses: string | undefined,
    @CurrentUser() user: any,
  ) {
    return this.trainingService.deleteCoach(
      id,
      {
        transferToCoachId: transferToCoachId || undefined,
        deleteClasses: deleteClasses === 'true',
      },
      user.id,
    )
  }

  @Get('coach/timetable')
  @Roles('coach', 'admin')
  getCoachTimetable(
    @Query('weekStart') weekStart: string | undefined,
    @Query('coachId') coachId: string | undefined,
    @CurrentUser() user: any,
  ) {
    return this.trainingService.getCoachTimetable({ weekStart, coachId }, user)
  }

  // ── Classes & Enrollments ──────────────────────────────────────────────────
  @Get('classes')
  @Roles('admin', 'coach', 'employee')
  @AllowBranchEmployee()
  listClasses(
    @Query('classType') classType: 'monthly' | 'private' | undefined,
    @Query('audience') audience: 'kid' | 'adult' | undefined,
    @Query('packageId') packageId: string | undefined,
    @Query('coachId') coachId: string | undefined,
    @Query('branchId') branchId: string | undefined,
    @Query('courtId') courtId: string | undefined,
    @Query('category') category: string | undefined,
    @Query('includeInactive') includeInactive: string | undefined,
    @CurrentUser() user: any,
  ) {
    return this.trainingService.listClasses(
      {
        classType,
        audience,
        packageId: packageId ? Number(packageId) : undefined,
        coachId,
        branchId: branchId ? Number(branchId) : undefined,
        courtId: courtId ? Number(courtId) : undefined,
        category,
        includeInactive: includeInactive === 'true',
      },
      user,
    )
  }

  @Get('coach/classes')
  @Roles('coach', 'admin')
  listCoachClasses(@CurrentUser() user: any) {
    return this.trainingService.listClasses({}, user)
  }

  @Get('classes/:id')
  @Roles('admin', 'coach')
  getClassDetail(@Param('id', ParseIntPipe) id: number, @CurrentUser() user: any) {
    return this.trainingService.getClassDetail(id, user)
  }

  @Get('classes/:id/day-status')
  @Roles('admin', 'coach')
  getClassDayStatus(
    @Param('id', ParseIntPipe) id: number,
    @Query('date') date: string | undefined,
    @CurrentUser() user: any,
  ) {
    return this.trainingService.getClassDayStatus(id, date, user)
  }

  @Post('classes')
  @Roles('admin')
  createClass(@Body() dto: CreateTrainingClassDto) {
    return this.trainingService.createClass(dto)
  }

  @Post('classes/schedule-preview')
  @HttpCode(200)
  @Roles('admin')
  previewClassSchedule(@Body() dto: TrainingSchedulePreviewDto) {
    return this.trainingService.previewClassSchedule(dto)
  }

  @Patch('classes/:id')
  @Roles('admin')
  updateClass(@Param('id', ParseIntPipe) id: number, @Body() dto: UpdateTrainingClassDto) {
    return this.trainingService.updateClass(id, dto)
  }

  @Delete('classes/:id')
  @Roles('admin')
  deleteClass(@Param('id', ParseIntPipe) id: number) {
    return this.trainingService.deleteClass(id)
  }

  @Post('classes/:id/students')
  @Roles('admin')
  enrollStudents(@Param('id', ParseIntPipe) id: number, @Body() dto: EnrollStudentsDto) {
    return this.trainingService.enrollStudents(id, dto)
  }

  @Patch('classes/:id/students/:studentId')
  @Roles('admin')
  updateEnrollment(
    @Param('id', ParseIntPipe) id: number,
    @Param('studentId') studentId: string,
    @Body() dto: UpdateEnrollmentDto,
  ) {
    return this.trainingService.updateStudentEnrollment(id, studentId, dto)
  }

  @Delete('classes/:id/students/:studentId')
  @Roles('admin')
  removeStudentFromClass(
    @Param('id', ParseIntPipe) id: number,
    @Param('studentId') studentId: string,
  ) {
    return this.trainingService.removeStudentFromClass(id, studentId)
  }

  // ── Sessions, Attendance & Finalize ────────────────────────────────────────
  @Get('class-makeups')
  @Roles('admin')
  listClassMakeups() {
    return this.trainingService.listClassMakeups()
  }

  @Post('classes/:id/sessions/:sessionId/makeup')
  @Roles('admin')
  scheduleClassMakeup(
    @Param('id', ParseIntPipe) id: number,
    @Param('sessionId', ParseUUIDPipe) sessionId: string,
    @Body() dto: ClassSessionSlotDto,
  ) {
    return this.trainingService.scheduleClassMakeup(id, sessionId, dto)
  }

  @Put('classes/:id/sessions/schedule')
  @Roles('admin')
  updateClassSessionSchedule(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: UpdateClassSessionScheduleDto,
    @CurrentUser() user: any,
  ) {
    return this.trainingService.updateClassSessionSchedule(id, dto, user.id)
  }

  @Post('classes/:id/sessions/cancel')
  @HttpCode(200)
  @Roles('admin')
  cancelClassSession(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: CancelClassSessionDto,
    @CurrentUser() user: any,
  ) {
    return this.trainingService.cancelClassSession(id, dto.date, user.id)
  }

  @Get('classes/:id/sessions')
  @Roles('admin', 'coach')
  listClassSessions(
    @Param('id', ParseIntPipe) id: number,
    @Query('from') from: string | undefined,
    @Query('to') to: string | undefined,
    @CurrentUser() user: any,
  ) {
    return this.trainingService.listClassSessions(id, { from, to }, user)
  }

  @Post('classes/:id/sessions')
  @Roles('admin', 'coach')
  openOrGetSession(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: OpenSessionDto,
    @CurrentUser() user: any,
  ) {
    return this.trainingService.openOrGetSession(id, dto, user)
  }

  @Get('sessions/:id')
  @Roles('admin', 'coach')
  getSessionDetail(@Param('id') id: string, @CurrentUser() user: any) {
    return this.trainingService.getSessionDetail(id, user)
  }

  @Put('sessions/:id/attendance')
  @Roles('admin', 'coach')
  saveSessionAttendance(
    @Param('id') id: string,
    @Body() dto: SaveSessionAttendanceDto,
    @CurrentUser() user: any,
  ) {
    return this.trainingService.saveSessionAttendance(id, dto, user)
  }

  @Post('sessions/:id/finalize')
  @Roles('admin', 'coach')
  finalizeSession(
    @Param('id') id: string,
    @Body() dto: SaveSessionAttendanceDto,
    @CurrentUser() user: any,
  ) {
    return this.trainingService.saveSessionAttendance(id, { ...dto, finalize: true }, user)
  }

  // ── Student Leave Requests (Phiếu xin nghỉ phép) ───────────────────────────
  @Get('leave-requests')
  @Roles('admin', 'coach', 'student')
  listLeaveRequests(
    @Query('classId') classId: string | undefined,
    @Query('status') status: string | undefined,
    @Query('leaveDate') leaveDate: string | undefined,
    @CurrentUser() user: any,
    @Query('id', new ParseUUIDPipe({ optional: true })) id?: string,
  ) {
    return this.trainingService.listLeaveRequests(
      {
        id,
        classId: classId ? Number(classId) : undefined,
        status,
        leaveDate,
      },
      user,
    )
  }

  @Post('leave-requests')
  @Roles('student', 'admin')
  createLeaveRequest(@Body() dto: CreateLeaveRequestDto, @CurrentUser() user: any) {
    return this.trainingService.createLeaveRequest(dto, user)
  }

  @Patch('leave-requests/:id/review')
  @Roles('admin', 'coach')
  reviewLeaveRequest(
    @Param('id') id: string,
    @Body() dto: ReviewLeaveRequestDto,
    @CurrentUser() user: any,
  ) {
    return this.trainingService.reviewLeaveRequest(id, dto, user)
  }

  @Patch('leave-requests/:id/cancel')
  @Roles('admin')
  cancelLeaveRequest(
    @Param('id') id: string,
    @Body() dto: CancelLeaveRequestDto,
    @CurrentUser() user: any,
  ) {
    return this.trainingService.cancelLeaveRequest(id, dto, user)
  }

  // ── Monthly & Private Package Billing ──────────────────────────────────────
  @Get('billing/preview')
  @Roles('admin')
  previewMonthlyBilling(@Query('month') month: string, @Query('view') view?: string) {
    return this.trainingService.previewMonthlyBilling(month, view === 'table')
  }

  @Get('billing/december-rollover')
  @Roles('admin')
  getDecemberBillingRolloverStatus(@Query('fromMonth') fromMonth?: string) {
    return this.trainingService.getDecemberBillingRolloverStatus(fromMonth)
  }

  @Post('billing/december-rollover')
  @Roles('admin')
  confirmDecemberBillingRollover(
    @Body() body?: { fromMonth?: string; toMonth?: string; applyReservedCredits?: boolean },
  ) {
    return this.trainingService.confirmDecemberBillingRollover(
      body?.fromMonth,
      body?.toMonth,
      body?.applyReservedCredits,
    )
  }

  @Post('statements/generate')
  @Roles('admin')
  async generateStatements(@Body() dto: GenerateStatementsDto, @Query('view') view?: string) {
    return this.trainingService.generateStatements(dto, view !== 'count')
  }

  @Post('billing/add-extra-sessions')
  @Roles('admin')
  addBillingExtraSessions(@Body() dto: AddBillingExtraSessionsDto) {
    return this.trainingService.addBillingExtraSessions(dto)
  }

  @Get('statements')
  @Roles('admin')
  listStatements(
    @Query('month') month?: string,
    @Query('status') status?: string,
    @Query('studentId') studentId?: string,
  ) {
    return this.trainingService.listStatements({ month, status, studentId })
  }

  @Patch('statements/:id/mark-paid')
  @Roles('admin')
  markStatementPaid(@Param('id') id: string, @Body() dto: MarkStatementPaidDto) {
    return this.trainingService.markStatementPaid(id, dto)
  }

  @Patch('statements/:id/payment-details')
  @Roles('admin')
  recordTuitionPaymentDetails(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: RecordTuitionPaymentDetailsDto,
  ) {
    return this.trainingService.recordTuitionPaymentDetails(id, dto)
  }

  @Get('statements/:id/receipt')
  @Roles('admin')
  @Header('Cache-Control', 'private, no-store')
  getTuitionReceipt(@Param('id', ParseUUIDPipe) id: string) {
    return this.trainingService.getTuitionReceipt(id)
  }

  @Put('statements/:id/receipt')
  @Roles('admin')
  @UseInterceptors(FileInterceptor('image', { limits: { fileSize: 5 * 1024 * 1024, files: 1 } }))
  saveTuitionReceipt(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile(new ParseFilePipe()) file: Express.Multer.File,
  ) {
    return this.trainingService.saveTuitionReceipt(id, file.buffer)
  }

  @Patch('statements/:id/cancel')
  @Roles('admin')
  cancelStatement(@Param('id') id: string, @Body() dto: CancelStatementDto) {
    return this.trainingService.cancelStatement(id, dto)
  }

  // ── Student Self-Service Portal ────────────────────────────────────────────
  @Get('me')
  @Roles('student')
  getMyPortal(@CurrentUser() user: any) {
    return this.trainingService.getStudentPortal(user.id)
  }

  @Post('me/checkout-sepay')
  @Roles('student')
  checkoutMyTuitionSepay(@Body() dto: StudentCheckoutSepayDto, @CurrentUser() user: any) {
    return this.trainingService.studentCheckoutSepay(user.id, dto.month)
  }

  @Post('me/renew')
  @Roles('student')
  renewMyTraining(@Body() dto: RenewTrainingDto, @CurrentUser() user: any) {
    return this.trainingService.renewStudentTraining(user.id, dto, user)
  }

  // ── Training & Schedule Notifications ──────────────────────────────────────
  @Get('notifications')
  @Roles('admin', 'coach', 'student', 'employee')
  getNotifications(@CurrentUser() user: any) {
    return this.trainingService.getTrainingNotifications(user)
  }
}
