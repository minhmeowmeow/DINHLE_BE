import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import { NestExpressApplication } from '@nestjs/platform-express';
import { TransformInterceptor } from './common/interceptors/transform.interceptor';
import { AllExceptionsFilter } from './common/filters/http-exception.filter';
import { ThrottleExceptionFilter } from './common/filters/throttle-exception.filter';
import helmet from 'helmet';
import compression from 'compression';
import { json, urlencoded } from 'express';
import { join } from 'path';
import * as fs from 'fs';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);

  // Tin tưởng đúng 1 tầng Reverse Proxy (Heroku Router / Cloudflare / Vercel) để lấy IP thật chống DDoS
  app.set('trust proxy', 1);

  // Giới hạn kích thước body chống tấn công JSON Bomb / Memory Exhaustion
  app.use(json({ limit: '512kb' }));
  app.use(urlencoded({ extended: true, limit: '512kb' }));

  // ── Security Headers (Helmet) ─────────────────────────────
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'cross-origin' },
    }),
  );
  app.use(compression({ threshold: 1024 }));

  // Đảm bảo thư mục uploads tồn tại
  const uploadsDir = join(process.cwd(), 'uploads');
  if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

  // Serve static files từ /uploads
  app.useStaticAssets(uploadsDir, { prefix: '/uploads' });

  // ── Exception Filters ─────────────────────────────────────
  // ThrottleExceptionFilter phải đứng TRƯỚC AllExceptionsFilter
  // để bắt 429 Too Many Requests trước khi AllExceptionsFilter xử lý
  app.useGlobalFilters(new AllExceptionsFilter(), new ThrottleExceptionFilter());

  // Global validation pipe
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  // Global response interceptor — mọi response bọc { success: true, data }
  app.useGlobalInterceptors(new TransformInterceptor());

  // ── CORS ─────────────────────────────────────────────────
  // Production: chỉ cho phép domain chính thức
  // Development: thêm localhost
  const isProd = process.env.NODE_ENV === 'production';
  const extraOrigins = [
    process.env.FRONTEND_URL,
    ...(process.env.CORS_ORIGINS || '').split(','),
  ]
    .map((o) => o?.trim().replace(/\/$/, ''))
    .filter((o): o is string => Boolean(o));

  const allowedOrigins = new Set([
    'https://dinhle-fe.vercel.app',
    'https://badmintonhub-fe.vercel.app',
    'https://www.badmintonhub.tech',
    'https://badmintonhub.tech',
    'http://localhost:3000',
    'http://localhost:3001',
    'http://localhost:3002',
    ...extraOrigins,
  ]);

  app.enableCors({
    origin: isProd
      ? (origin, callback) => {
          if (
            !origin ||
            allowedOrigins.has(origin.replace(/\/$/, '')) ||
            /^https:\/\/(?:dinhle|badmintonhub)(?:-[a-z0-9-]+)*\.vercel\.app$/i.test(origin)
          ) {
            callback(null, true);
          } else {
            callback(null, false);
          }
        }
      : true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Captcha-Token'],
    credentials: true,
  });

  app.setGlobalPrefix('api');

  const port = process.env.PORT || 3001;
  const server = await app.listen(port, '0.0.0.0');
  // Chống Slowloris / Connection Exhaustion DDoS
  server.keepAliveTimeout = 5_000;
  server.headersTimeout = 15_000;
  server.requestTimeout = 30_000;
  console.log(`🚀 BadmintonHub API running on http://localhost:${port}/api and network interfaces`);
  console.log(`🛡️  Security: Helmet, DDoS Shield, CAPTCHA Guard, Rate Limiting, CORS ${isProd ? 'production' : 'development'} mode`);
}
bootstrap();

