import { IsIn, IsString, MinLength } from 'class-validator';

export type LoginPortal = 'sales' | 'training';

export class LoginDto {
  @IsIn(['sales', 'training'], {
    message: 'Vui lòng chọn khu vực đăng nhập Bán hàng hoặc Đào tạo',
  })
  portal: LoginPortal;

  /** FE gửi `username` (cũng có thể là email) */
  @IsString()
  username: string;

  @IsString()
  @MinLength(6)
  password: string;
}
