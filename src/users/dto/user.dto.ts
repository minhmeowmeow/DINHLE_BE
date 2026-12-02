import {
  IsString, IsEmail, IsOptional, IsEnum, IsDateString,
  IsInt, MinLength, Matches, Min, IsObject,
} from 'class-validator'
import { Type } from 'class-transformer'

// FE gửi snake_case
export class CreateUserDto {
  @IsString()
  username: string

  @IsString()
  @MinLength(6)
  @Matches(/^[\x00-\x7F]+$/, { message: 'password không được dùng ký tự có dấu hoặc ký tự đặc biệt Unicode' })
  password: string

  @IsString()
  full_name: string

  @IsEmail()
  email: string

  @IsString()
  phone: string

  @IsEnum(['user', 'admin', 'employee', 'coach', 'student'], { message: 'role phải là user, admin, employee, coach hoặc student' })
  @IsOptional()
  role?: string

  @IsString()
  @IsOptional()
  address?: string

  @IsEnum(['nam', 'nu', 'nữ'])
  @IsOptional()
  gender?: string

  @IsDateString()
  @IsOptional()
  date_of_birth?: string

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  warehouse_id?: number

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  branch_id?: number

  @IsObject()
  @IsOptional()
  permissions?: Record<string, any>
}

export class UpdateUserDto {
  @IsString()
  @IsOptional()
  full_name?: string

  @IsEmail()
  @IsOptional()
  email?: string

  @IsString()
  @IsOptional()
  phone?: string

  @IsEnum(['user', 'admin', 'employee', 'coach', 'student'])
  @IsOptional()
  role?: string

  @IsString()
  @IsOptional()
  address?: string

  @IsEnum(['nam', 'nu', 'nữ'])
  @IsOptional()
  gender?: string

  @IsDateString()
  @IsOptional()
  date_of_birth?: string

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  warehouse_id?: number | null

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @IsOptional()
  branch_id?: number | null

  @IsObject()
  @IsOptional()
  permissions?: Record<string, any> | null
}

export class UpdatePermissionsDto {
  @IsObject()
  permissions: Record<string, any>
}

export class ResetPasswordDto {
  @IsString()
  @MinLength(6)
  @Matches(/^[\x00-\x7F]+$/, { message: 'new_password không được dùng ký tự có dấu hoặc ký tự đặc biệt Unicode' })
  new_password: string
}
