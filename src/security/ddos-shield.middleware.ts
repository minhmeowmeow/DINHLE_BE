import { Injectable, NestMiddleware } from '@nestjs/common';
import { NextFunction, Request, Response } from 'express';

interface IpBucket {
  burstCount: number;
  burstResetAt: number;
  minuteCount: number;
  minuteResetAt: number;
  strikes: number;
  strikesResetAt: number;
  blockedUntil: number;
}

const BURST_WINDOW_MS = 2_000;
const BURST_LIMIT = 55; // Tối đa 55 req / 2s mỗi IP
const MINUTE_WINDOW_MS = 60_000;
const MINUTE_LIMIT = 260; // Tối đa 260 req / 60s mỗi IP
const STRIKE_WINDOW_MS = 5 * 60_000;
const MAX_STRIKES = 15; // Quá 15 lỗi 401/403/429 trong 5 phút -> khóa IP 5 phút
const QUARANTINE_MS = 5 * 60_000;
const SCANNER_BAN_MS = 15 * 60_000;
const MAX_TRACKED_IPS = 20_000;

const EXPLOIT_PATH_RE =
  /(?:\/\.env|\/\.git|\/wp-admin|\/wp-login|\/xmlrpc\.php|\/phpmyadmin|\/vendor\/phpunit|\/cgi-bin|\/actuator)/i;

const ATTACK_TOOL_UA_RE =
  /\b(?:sqlmap|nikto|masscan|zgrab|nuclei|acunetix|nessus|slowhttptest|siege|vegeta|hulk|goldeneye)\b/i;

@Injectable()
export class DdosShieldMiddleware implements NestMiddleware {
  private readonly buckets = new Map<string, IpBucket>();

  constructor() {
    const gc = setInterval(() => this.cleanup(), 60_000);
    gc.unref?.();
  }

  private cleanup() {
    const now = Date.now();
    for (const [ip, b] of this.buckets.entries()) {
      if (
        b.blockedUntil <= now &&
        b.minuteResetAt <= now &&
        b.strikesResetAt <= now
      ) {
        this.buckets.delete(ip);
      }
    }
    if (this.buckets.size > MAX_TRACKED_IPS) {
      const excess = this.buckets.size - MAX_TRACKED_IPS;
      let n = 0;
      for (const k of this.buckets.keys()) {
        this.buckets.delete(k);
        if (++n >= excess) break;
      }
    }
  }

  private getClientIp(req: Request): string {
    const xff = req.headers['x-forwarded-for'];
    if (typeof xff === 'string' && xff.trim()) {
      return xff.split(',')[0].trim();
    }
    return req.ip || req.socket?.remoteAddress || 'unknown';
  }

  use(req: Request, res: Response, next: NextFunction) {
    const url = req.originalUrl || req.url || '';

    // Cho phép SePay webhook đi thẳng (đã có xác thực Apikey riêng)
    if (url.startsWith('/api/payment/sepay/webhook')) {
      return next();
    }

    const ip = this.getClientIp(req);
    const now = Date.now();

    let bucket = this.buckets.get(ip);
    if (!bucket) {
      bucket = {
        burstCount: 0,
        burstResetAt: now + BURST_WINDOW_MS,
        minuteCount: 0,
        minuteResetAt: now + MINUTE_WINDOW_MS,
        strikes: 0,
        strikesResetAt: now + STRIKE_WINDOW_MS,
        blockedUntil: 0,
      };
      this.buckets.set(ip, bucket);
    }

    // 1. Đang trong thời gian cách ly IP (Quarantine) -> chặn ngay ở tầng RAM, không chạm DB!
    if (bucket.blockedUntil > now) {
      const retryAfter = Math.max(1, Math.ceil((bucket.blockedUntil - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      return res.status(429).json({
        success: false,
        statusCode: 429,
        message: `Hệ thống phát hiện lưu lượng bất thường từ địa chỉ mạng của bạn. Vui lòng thử lại sau ${retryAfter} giây.`,
      });
    }

    // 2. Bẫy đường dẫn dò quét lỗ hổng / công cụ tấn công tự động
    const ua = String(req.headers['user-agent'] || '');
    if (EXPLOIT_PATH_RE.test(url) || ATTACK_TOOL_UA_RE.test(ua)) {
      bucket.blockedUntil = now + SCANNER_BAN_MS;
      return res.status(403).json({
        success: false,
        statusCode: 403,
        message: 'Yêu cầu bị từ chối bởi tường lửa bảo mật.',
      });
    }

    // 3. Kiểm tra Micro-burst (chống HTTP Flood tức thời)
    if (now >= bucket.burstResetAt) {
      bucket.burstCount = 0;
      bucket.burstResetAt = now + BURST_WINDOW_MS;
    }
    bucket.burstCount += 1;

    // 4. Kiểm tra Sustained Rate (chống cào dữ liệu / spam liên tục)
    if (now >= bucket.minuteResetAt) {
      bucket.minuteCount = 0;
      bucket.minuteResetAt = now + MINUTE_WINDOW_MS;
    }
    bucket.minuteCount += 1;

    if (bucket.burstCount > BURST_LIMIT || bucket.minuteCount > MINUTE_LIMIT) {
      bucket.blockedUntil = now + QUARANTINE_MS;
      res.setHeader('Retry-After', String(QUARANTINE_MS / 1000));
      return res.status(429).json({
        success: false,
        statusCode: 429,
        message: 'Bạn đang gửi quá nhiều yêu cầu liên tiếp. IP tạm khóa 5 phút để bảo vệ hệ thống.',
      });
    }

    // 5. Ghi nhận strike nếu phản hồi là 401 / 403 / 429 (chống brute-force đăng nhập / CAPTCHA)
    res.on('finish', () => {
      const code = res.statusCode;
      if (code === 401 || code === 403 || code === 429) {
        const finNow = Date.now();
        if (finNow >= bucket!.strikesResetAt) {
          bucket!.strikes = 0;
          bucket!.strikesResetAt = finNow + STRIKE_WINDOW_MS;
        }
        bucket!.strikes += 1;
        if (bucket!.strikes >= MAX_STRIKES) {
          bucket!.blockedUntil = finNow + QUARANTINE_MS;
        }
      }
    });

    next();
  }
}
