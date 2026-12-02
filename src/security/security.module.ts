import { Global, MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { CaptchaService } from './captcha.service';
import { CaptchaGuard } from './captcha.guard';
import { SecurityController } from './security.controller';
import { DdosShieldMiddleware } from './ddos-shield.middleware';

@Global()
@Module({
  controllers: [SecurityController],
  providers: [CaptchaService, CaptchaGuard, DdosShieldMiddleware],
  exports: [CaptchaService, CaptchaGuard],
})
export class SecurityModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(DdosShieldMiddleware).forRoutes('*');
  }
}
