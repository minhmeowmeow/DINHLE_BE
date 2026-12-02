import { Transform, Type } from 'class-transformer'
import { Equals, IsDateString, IsEmail, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength } from 'class-validator'

const trim = ({ value }: { value: unknown }) => typeof value === 'string' ? value.trim() : value

export class CreateConsultationDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  studentName?: string

  @IsOptional()
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  @IsDateString({ strict: true })
  studentDateOfBirth?: string

  @IsOptional()
  @IsIn(['self', 'parent', 'guardian', 'other'])
  contactRelationship?: 'self' | 'parent' | 'guardian' | 'other'

  @IsUUID('4')
  requestId: string

  @Transform(trim)
  @IsString()
  @MinLength(2, { message: 'Vui lòng nhập họ tên liên hệ' })
  @MaxLength(120)
  fullName: string

  @Transform(({ value }) => typeof value === 'string' ? value.replace(/[\s().-]/g, '').replace(/^\+84/, '0') : value)
  @Matches(/^0[35789]\d{8}$/, { message: 'Vui lòng nhập số điện thoại di động Việt Nam hợp lệ' })
  phone: string

  @IsOptional()
  @Transform(trim)
  @IsEmail({}, { message: 'Email không hợp lệ' })
  @MaxLength(254)
  email?: string

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  packageId?: number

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
  @Transform(trim)
  @IsString()
  @MaxLength(1000)
  message?: string

  @Equals(true, { message: 'Vui lòng đồng ý để chúng tôi liên hệ tư vấn' })
  consent: boolean
}

export class UpdateConsultationDto {
  @IsIn(['new', 'contacted', 'enrolled', 'closed'])
  status: 'new' | 'contacted' | 'enrolled' | 'closed'

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(2000)
  internalNote?: string
}

export class ConsultationQueryDto {
  @IsOptional()
  @IsUUID()
  id?: string

  @IsOptional()
  @IsIn(['trial', 'course'])
  type?: 'trial' | 'course'

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number

  @IsOptional()
  @IsIn(['new', 'contacted', 'enrolled', 'closed'])
  status?: 'new' | 'contacted' | 'enrolled' | 'closed'
}
