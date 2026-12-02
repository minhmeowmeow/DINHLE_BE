import { Controller, Get, Header, Query, Req } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../auth/decorators';
import { CaptchaService } from './captcha.service';

@Controller('security')
export class SecurityController {
  constructor(private readonly captchaService: CaptchaService) {}

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 20 } })
  @Header('Cache-Control', 'no-store, no-cache, must-revalidate')
  @Get('captcha')
  getCaptcha(@Query('action') action = 'general', @Req() req: any) {
    const xff = req.headers?.['x-forwarded-for'];
    const clientIp =
      typeof xff === 'string' && xff.trim()
        ? xff.split(',')[0].trim()
        : req.ip || req.socket?.remoteAddress || 'unknown';
    return this.captchaService.createChallenge(action, clientIp);
  }
}
