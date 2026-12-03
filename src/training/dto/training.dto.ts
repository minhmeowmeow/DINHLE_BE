import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEmail,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
  ValidateIf,
  ValidateNested,
} from 'class-validator'
import { Transform, Type } from 'class-transformer'
import { TrainingGroupType } from '@prisma/client'

export const PRIVATE_PACKAGE_QUOTAS = [5, 10, 15, 20] as const

export class CreatePackageDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  isTrial?: boolean

  @ValidateIf((_object, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  totalSessions?: number

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(1)
  @MaxLength(20)
  @Matches(/^[A-Za-z0-9_-]+$/)
  code: string

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name: string

  @IsEnum(['kid', 'adult'], { message: 'audience phải là kid hoặc adult' })
  audience: 'kid' | 'adult'

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(999999999999)
  pricePerSession: number

  @IsOptional()
  @IsBoolean()
  isActive?: boolean
}

export class UpdatePackageDto {
  @ValidateIf((_object, value) => value !== undefined)
  @IsBoolean()
  isTrial?: boolean

  @ValidateIf((_object, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  totalSessions?: number

  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2)
  @MaxLength(100)
  name?: string

  @IsOptional()
  @IsEnum(['kid', 'adult'])
  audience?: 'kid' | 'adult'

  @IsOptional()
  @IsString()
  @MaxLength(5000)
  description?: string

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(999999999999)
  pricePerSession?: number

  @IsOptional()
  @IsString()
  priceChangeNote?: string

  @IsOptional()
  @IsBoolean()
  isActive?: boolean
}

export class CreateStudentDto {
  @IsOptional()
  @IsBoolean()
  isGaChien?: boolean

  @IsString()
  fullName: string

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branchId?: number

  @IsOptional()
  @IsEnum(TrainingGroupType)
  groupType?: TrainingGroupType | null

  @IsOptional()
  @IsEnum(['monthly', 'private'])
  trainingMode?: 'monthly' | 'private'

  @IsOptional()
  @IsEnum(['kid', 'adult'])
  audience?: 'kid' | 'adult'

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  packageId?: number

  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  packageTotalSessions?: number | null

  @ValidateIf((_object, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  priorAttendedSessions?: number

  @ValidateIf((_object, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(999999999999)
  lockedPricePerSession?: number

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  classId?: number

  @IsOptional()
  @IsArray()
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  registeredWeekdays?: number[]

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'startDate phải theo định dạng YYYY-MM-DD' })
  startDate?: string

  @IsOptional()
  @IsString()
  @MinLength(6)
  password?: string

  @IsOptional()
  @IsEmail()
  email?: string

  @IsOptional()
  @IsString()
  phone?: string

  @IsOptional()
  @IsString()
  guardianName?: string

  @IsOptional()
  @IsString()
  guardianPhone?: string

  @IsOptional()
  @IsDateString()
  dateOfBirth?: string

  @IsOptional()
  @IsEnum(['nam', 'nu'])
  gender?: 'nam' | 'nu'

  @IsOptional()
  @IsString()
  note?: string
}

export class UpdateStudentDto {
  @IsOptional()
  @IsBoolean()
  isGaChien?: boolean

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  packageStartedAt?: string

  @ValidateIf((_object, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branchId?: number

  @IsOptional()
  @IsEnum(TrainingGroupType)
  groupType?: TrainingGroupType | null

  @IsOptional()
  @IsEnum(['monthly', 'private'])
  trainingMode?: 'monthly' | 'private'

  @IsOptional()
  @IsEnum(['kid', 'adult'])
  audience?: 'kid' | 'adult'

  @ValidateIf((_object, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100000)
  priorAttendedSessions?: number

  @ValidateIf((_object, value) => value !== undefined && value !== null)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100000)
  packageTotalSessions?: number | null

  @ValidateIf((_object, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @IsIn([5, 10, 15, 20], { message: 'Gói lớp riêng gia hạn chỉ chọn 5, 10, 15 hoặc 20 buổi' })
  renewPrivateSessions?: 5 | 10 | 15 | 20

  @ValidateIf((_object, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(999999999999)
  lockedPricePerSession?: number

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  startDate?: string

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  reservedCredits?: number

  @IsOptional()
  @IsString()
  fullName?: string

  @IsOptional()
  @IsEmail()
  email?: string

  @IsOptional()
  @IsString()
  guardianName?: string

  @IsOptional()
  @IsString()
  guardianPhone?: string

  @IsOptional()
  @IsDateString()
  dateOfBirth?: string

  @IsOptional()
  @IsEnum(['nam', 'nu'])
  gender?: 'nam' | 'nu'

  @IsOptional()
  @IsString()
  note?: string

  @IsOptional()
  @IsEnum(['active', 'paused', 'left'])
  status?: 'active' | 'paused' | 'left'

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  packageId?: number

  @IsOptional()
  @IsString()
  @MinLength(6)
  newPassword?: string
}

export class CreateCoachDto {
  @IsString()
  username: string

  @IsOptional()
  @IsString()
  @MinLength(6)
  password?: string

  @IsString()
  fullName: string

  @IsOptional()
  @IsEmail()
  email?: string

  @IsString()
  phone: string

  @IsOptional()
  @IsEnum(['nam', 'nu'])
  gender?: 'nam' | 'nu'
}

export class UpdateCoachDto {
  @IsOptional()
  @IsString()
  fullName?: string

  @IsOptional()
  @IsEmail()
  email?: string

  @IsOptional()
  @IsString()
  phone?: string

  @IsOptional()
  @IsEnum(['nam', 'nu'])
  gender?: 'nam' | 'nu'

  @IsOptional()
  @IsString()
  @MinLength(6)
  newPassword?: string
}

class TrainingWeekdayHoursDto {
  @IsInt()
  @Min(0)
  @Max(6)
  weekday: number

  @Matches(/^\d{2}:\d{2}$/)
  timeStart: string

  @Matches(/^\d{2}:\d{2}$/)
  timeEnd: string
}

export class CreateTrainingClassDto {
  @IsOptional()
  @IsBoolean()
  isGaChien?: boolean

  @IsOptional()
  @IsEnum(TrainingGroupType)
  groupType?: TrainingGroupType

  @IsOptional()
  @IsString()
  code?: string

  @IsString()
  name: string

  @IsOptional()
  @IsEnum(['monthly', 'private'])
  classType?: 'monthly' | 'private'

  @IsOptional()
  @IsEnum(['kid', 'adult'])
  audience?: 'kid' | 'adult'

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  pricePerSession?: number

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  extraSessionFee?: number

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  packageId?: number

  @IsOptional()
  @IsString()
  coachId?: string

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  coachIds?: string[]

  @Type(() => Number)
  @IsInt()
  @Min(1)
  branchId: number

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  courtId?: number

  @IsOptional()
  @IsArray()
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  courtIds?: number[]

  @IsArray()
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  weekdays: number[]

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @ValidateNested({ each: true })
  @Type(() => TrainingWeekdayHoursDto)
  weekdayHours?: TrainingWeekdayHoursDto[]

  @IsString()
  @Matches(/^\d{2}:\d{2}$/, { message: 'timeStart phải theo định dạng HH:mm' })
  timeStart: string

  @IsString()
  @Matches(/^\d{2}:\d{2}$/, { message: 'timeEnd phải theo định dạng HH:mm' })
  timeEnd: string

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  capacity?: number

  @IsOptional()
  @IsBoolean()
  isActive?: boolean
}

export class TrainingSchedulePreviewDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branchId: number

  @Type(() => Number)
  @IsInt()
  @Min(1)
  courtId: number

  @IsOptional()
  @IsArray()
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  courtIds?: number[]

  @IsOptional()
  @IsUUID()
  coachId?: string

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  coachIds?: string[]

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  classId?: number

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  trialLessonId?: number

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date?: string

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  originalDate?: string

  @IsOptional()
  @IsUUID()
  makeupForSessionId?: string

  @IsArray()
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  weekdays: number[]

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @ValidateNested({ each: true })
  @Type(() => TrainingWeekdayHoursDto)
  weekdayHours?: TrainingWeekdayHoursDto[]

  @Matches(/^\d{2}:\d{2}$/)
  timeStart: string

  @Matches(/^\d{2}:\d{2}$/)
  timeEnd: string

  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  weekStart: string
}

export class UpdateTrainingClassDto {
  @IsOptional()
  @IsBoolean()
  isGaChien?: boolean

  @IsOptional()
  @IsEnum(TrainingGroupType)
  groupType?: TrainingGroupType | null

  @IsOptional()
  @IsString()
  name?: string

  @IsOptional()
  @IsEnum(['monthly', 'private'])
  classType?: 'monthly' | 'private'

  @IsOptional()
  @IsEnum(['kid', 'adult'])
  audience?: 'kid' | 'adult'

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  pricePerSession?: number

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  extraSessionFee?: number

  @IsOptional()
  @IsString()
  coachId?: string

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  coachIds?: string[]

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  branchId?: number

  @IsOptional()
  @IsArray()
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(1, { each: true })
  courtIds?: number[]

  @ValidateIf((_object, value) => value !== undefined)
  @Type(() => Number)
  @IsInt()
  @Min(1)
  courtId?: number

  @IsOptional()
  @IsArray()
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  weekdays?: number[]

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(7)
  @ValidateNested({ each: true })
  @Type(() => TrainingWeekdayHoursDto)
  weekdayHours?: TrainingWeekdayHoursDto[]

  @IsOptional()
  @IsString()
  @Matches(/^\d{2}:\d{2}$/)
  timeStart?: string

  @IsOptional()
  @IsString()
  @Matches(/^\d{2}:\d{2}$/)
  timeEnd?: string

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  capacity?: number

  @IsOptional()
  @IsBoolean()
  isActive?: boolean
}

export class EnrollStudentsDto {
  @IsArray()
  @IsString({ each: true })
  studentIds: string[]

  @IsOptional()
  @IsArray()
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  registeredWeekdays?: number[]

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  startDate?: string
}

export class UpdateEnrollmentDto {
  @IsOptional()
  @IsArray()
  @Type(() => Number)
  @IsInt({ each: true })
  @Min(0, { each: true })
  @Max(6, { each: true })
  registeredWeekdays?: number[]

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  startDate?: string
}

export class CancelClassSessionDto {
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date: string
}

export class ClassSessionSlotDto extends CancelClassSessionDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  courtId: number

  @Matches(/^\d{2}:\d{2}$/)
  timeStart: string

  @Matches(/^\d{2}:\d{2}$/)
  timeEnd: string
}

export class UpdateClassSessionScheduleDto extends ClassSessionSlotDto {
  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  newDate?: string
}

export class OpenSessionDto {
  @IsOptional()
  @IsDateString()
  sessionDate?: string

  @IsOptional()
  @IsString()
  @Matches(/^\d{2}:\d{2}$/)
  timeStart?: string

  @IsOptional()
  @IsString()
  @Matches(/^\d{2}:\d{2}$/)
  timeEnd?: string

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  courtId?: number

  @IsOptional()
  @IsString()
  note?: string
}

export class AttendanceItemDto {
  @IsString()
  studentId: string

  @IsEnum(['present', 'late', 'absent'], {
    message: 'Trạng thái điểm danh chỉ gồm present (Có mặt), late (Đi muộn) hoặc absent (Vắng)',
  })
  status: 'present' | 'late' | 'absent'

  @IsOptional()
  @IsBoolean()
  isMakeup?: boolean

  @IsOptional()
  @IsString()
  makeupForId?: string | null

  @IsOptional()
  @IsBoolean()
  isExtra?: boolean

  @IsOptional()
  @IsBoolean()
  extraFeePaid?: boolean

  @IsOptional()
  @IsBoolean()
  isReserved?: boolean

  @IsOptional()
  @IsString()
  note?: string
}

export class SaveSessionAttendanceDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => AttendanceItemDto)
  items: AttendanceItemDto[]

  @IsOptional()
  @IsString()
  sessionNote?: string

  @IsOptional()
  @IsBoolean()
  finalize?: boolean
}

export class CreateLeaveRequestDto {
  @Type(() => Number)
  @IsInt()
  @Min(1)
  classId: number

  @Matches(/^\d{4}-\d{2}-\d{2}$/, { message: 'leaveDate phải theo định dạng YYYY-MM-DD' })
  leaveDate: string

  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MinLength(2, { message: 'Vui lòng nhập lý do xin nghỉ' })
  @MaxLength(500)
  reason: string

  @IsOptional()
  @IsIn(['makeup', 'reserve'])
  preference?: 'makeup' | 'reserve'

  @IsOptional()
  @IsString()
  studentId?: string
}

export class ReviewLeaveRequestDto {
  @IsIn(['approve', 'reject'])
  action: 'approve' | 'reject'

  @IsOptional()
  @IsString()
  @MaxLength(500)
  reviewNote?: string
}

export class CancelLeaveRequestDto {
  @IsOptional()
  @IsString()
  @MaxLength(500)
  cancelNote?: string
}

export class GenerateStatementsDto {
  @IsString()
  @Matches(/^\d{4}-\d{2}$/, { message: 'month phải theo định dạng YYYY-MM' })
  month: string

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  studentIds?: string[]

  @IsOptional()
  @IsBoolean()
  applyReservedCredits?: boolean
}

export class AddBillingExtraSessionsDto {
  @IsUUID()
  studentId: string

  @IsString()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/, { message: 'month phải theo định dạng YYYY-MM' })
  month: string

  @Type(() => Number)
  @IsInt()
  @Min(-31, { message: 'Số buổi điều chỉnh tối thiểu là -31' })
  @Max(31, { message: 'Số buổi điều chỉnh tối đa là +31' })
  extraSessions: number

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string
}

export class MarkStatementPaidDto {
  @IsOptional()
  @IsString()
  paymentMethod?: string

  @IsOptional()
  @IsDateString({ strict: true })
  @Matches(/T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/)
  paidAt?: string

  @IsOptional()
  @IsString()
  @MaxLength(255)
  transferContent?: string

  @IsOptional()
  @IsString()
  note?: string
}

export class RecordTuitionPaymentDetailsDto {
  @IsDateString({ strict: true })
  @Matches(/T\d{2}:\d{2}.*(?:Z|[+-]\d{2}:\d{2})$/)
  paidAt: string

  @IsOptional()
  @IsString()
  @MaxLength(255)
  transferContent?: string
}

export class CancelStatementDto {
  @IsOptional()
  @IsString()
  note?: string
}

export class StudentCheckoutSepayDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}$/, { message: 'month phải theo định dạng YYYY-MM' })
  month?: string
}

export class RenewTrainingDto {
  @IsOptional()
  @IsString()
  @Matches(/^\d{4}-\d{2}$/, { message: 'Tháng gia hạn phải đúng định dạng YYYY-MM' })
  month?: string

  @IsOptional()
  @IsInt()
  @IsIn([5, 10, 15, 20], { message: 'Số buổi gói kèm riêng chỉ hỗ trợ 5, 10, 15 hoặc 20 buổi' })
  packageTotalSessions?: number

  @IsOptional()
  @IsString()
  @MaxLength(300)
  note?: string
}
