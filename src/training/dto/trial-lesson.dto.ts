import { PartialType } from '@nestjs/mapped-types'
import { Transform, Type } from 'class-transformer'
import {
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator'

const trim = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value)

export class CreateTrialLessonDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  packageId?: number

  @IsOptional()
  @IsEnum(['kid', 'adult'])
  audience?: 'kid' | 'adult'

  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(150)
  title: string

  @IsDateString()
  @Matches(/(?:Z|[+-]\d{2}:\d{2})$/, { message: 'Thời gian phải có múi giờ' })
  startsAt: string

  @IsDateString()
  @Matches(/(?:Z|[+-]\d{2}:\d{2})$/, { message: 'Thời gian phải có múi giờ' })
  endsAt: string

  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(255)
  location: string

  @Type(() => Number)
  @IsInt()
  @Min(1)
  courtId: number

  @IsOptional()
  @IsUUID()
  coachId?: string | null

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(100)
  coachName?: string

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(1000)
  capacity: number

  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(999999999999)
  fee: number

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(5000)
  description?: string

  @IsOptional()
  @IsBoolean()
  isPublished?: boolean
}

export class UpdateTrialLessonDto extends PartialType(CreateTrialLessonDto, {
  skipNullProperties: false,
}) {}
