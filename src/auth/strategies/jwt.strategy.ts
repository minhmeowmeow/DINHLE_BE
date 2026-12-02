import { Injectable, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { ExtractJwt, Strategy } from 'passport-jwt';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from 'src/prisma/prisma.service';


export interface JwtPayload {
  sub: string;       // user UUID
  username: string;
  role: string;
  warehouseId: number | null;
}

const JWT_USER_CACHE = new Map<string, { user: any; expiresAt: number }>();
const JWT_USER_CACHE_TTL_MS = 10_000;

export function invalidateJwtUserCache(userId?: string) {
  if (userId) JWT_USER_CACHE.delete(userId);
  else JWT_USER_CACHE.clear();
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    private configService: ConfigService,
    private prisma: PrismaService,
  ) {
    super({
      // Lấy token từ header: Authorization: Bearer <token>
      jwtFromRequest: ExtractJwt.fromAuthHeaderAsBearerToken(),
      ignoreExpiration: false,
      secretOrKey: configService.get<string>('JWT_SECRET')!,
    });
  }

  // Chạy sau khi verify token thành công → gắn vào request.user
  async validate(payload: JwtPayload) {
    const cached = JWT_USER_CACHE.get(payload.sub);
    if (cached && cached.expiresAt > Date.now()) {
      return { ...cached.user };
    }

    const user = await this.prisma.user.findUnique({
      where: { id: payload.sub },
      select: {
        id: true,
        username: true,
        fullName: true,
        email: true,
        role: true,
        warehouseId: true,
        branchId: true,
        permissions: true,
        warehouse: {
          select: { id: true, name: true, branchId: true, isHub: true },
        },
      },
    });

    if (!user) throw new UnauthorizedException('Token không hợp lệ');

    JWT_USER_CACHE.set(payload.sub, {
      user,
      expiresAt: Date.now() + JWT_USER_CACHE_TTL_MS,
    });
    return { ...user }; // → req.user (clone để RolesGuard không mutate cache)
  }
}
