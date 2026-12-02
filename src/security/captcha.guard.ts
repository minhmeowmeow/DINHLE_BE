import {
  CanActivate,
  ExecutionContext,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { CaptchaService } from './captcha.service';

export const CAPTCHA_ACTION_KEY = 'captcha_action';
export const CaptchaAction = (action: string) => SetMetadata(CAPTCHA_ACTION_KEY, action);

@Injectable()
export class CaptchaGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly captchaService: CaptchaService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const action =
      this.reflector.getAllAndOverride<string>(CAPTCHA_ACTION_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) || 'general';

    const req = context.switchToHttp().getRequest();
    const headerToken = req.headers?.['x-captcha-token'];
    const token = Array.isArray(headerToken) ? headerToken[0] : headerToken;
    const clientIp = this.extractClientIp(req);

    await this.captchaService.verifyToken(token, action, clientIp);
    return true;
  }

  private extractClientIp(req: any): string {
    const xff = req.headers?.['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0].trim();
    }
    return req.ip || req.socket?.remoteAddress || 'unknown';
  }
}
