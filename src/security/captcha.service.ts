import { ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import * as crypto from 'crypto';
import { isIP } from 'node:net';

const CAPTCHA_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 phút
const MIN_HUMAN_SOLVE_MS = 500; // Chống bot giải tức thời < 0.5s
const MAX_USED_NONCES = 25_000;

interface ChallengePayload {
  v: 1;
  act: string;
  iph: string;
  n: string;
  iat: number;
  exp: number;
  ans: string;
}

@Injectable()
export class CaptchaService {
  private readonly usedNonces = new Map<string, number>();

  constructor() {
    const timer = setInterval(() => this.pruneNonces(), 60_000);
    timer.unref?.();
  }

  private hCaptchaConfig() {
    const siteKey = process.env.HCAPTCHA_SITE_KEY?.trim();
    const secret = process.env.HCAPTCHA_SECRET_KEY?.trim();
    if (!siteKey && !secret) return null;
    if (!siteKey || !secret) {
      throw new ServiceUnavailableException('Xác minh bảo mật tạm thời chưa khả dụng.');
    }
    return { siteKey, secret };
  }

  private async verifyHCaptcha(rawToken: string, clientIp: string, config: { siteKey: string; secret: string }) {
    if (rawToken.includes('::')) {
      throw new ForbiddenException('Vui lòng tải lại biểu mẫu và hoàn tất xác minh hCaptcha.');
    }

    const body = new URLSearchParams({ secret: config.secret, response: rawToken, sitekey: config.siteKey });
    if (isIP(clientIp)) body.set('remoteip', clientIp);

    let result: { success?: unknown } | null;
    try {
      const response = await fetch('https://api.hcaptcha.com/siteverify', {
        method: 'POST',
        body,
        signal: AbortSignal.timeout(10_000),
        redirect: 'error',
      });
      if (!response.ok) throw new Error(`hCaptcha HTTP ${response.status}`);
      result = await response.json();
    } catch {
      throw new ServiceUnavailableException('Không thể xác minh hCaptcha lúc này. Vui lòng thử lại.');
    }

    if (result?.success !== true) {
      throw new ForbiddenException('Xác minh hCaptcha không hợp lệ hoặc đã hết hạn. Vui lòng thử lại.');
    }
  }

  private getSecret(): string {
    return (
      process.env.CAPTCHA_SECRET ||
      process.env.JWT_SECRET ||
      'dinhle-badminton-captcha-fallback-secret-2026'
    );
  }

  private hashIp(ip: string): string {
    return crypto
      .createHmac('sha256', this.getSecret())
      .update(ip || 'unknown')
      .digest('hex')
      .slice(0, 16);
  }

  private hashAnswer(nonce: string, answer: string): string {
    const normalized = answer.trim().toUpperCase().replace(/\s+/g, '');
    return crypto
      .createHmac('sha256', this.getSecret())
      .update(`${nonce}:${normalized}`)
      .digest('hex');
  }

  private signPayload(encodedPayload: string): string {
    return crypto
      .createHmac('sha256', this.getSecret())
      .update(encodedPayload)
      .digest('base64url');
  }

  private safeEqual(a: string, b: string): boolean {
    const bufA = Buffer.from(a);
    const bufB = Buffer.from(b);
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
  }

  private pruneNonces() {
    const now = Date.now();
    for (const [nonce, exp] of this.usedNonces.entries()) {
      if (exp <= now) this.usedNonces.delete(nonce);
    }
    if (this.usedNonces.size > MAX_USED_NONCES) {
      const dropCount = this.usedNonces.size - MAX_USED_NONCES;
      let i = 0;
      for (const k of this.usedNonces.keys()) {
        this.usedNonces.delete(k);
        if (++i >= dropCount) break;
      }
    }
  }

  private generateCode(length = 5): string {
    const bytes = crypto.randomBytes(length);
    let out = '';
    for (let i = 0; i < length; i++) {
      out += CAPTCHA_ALPHABET[bytes[i] % CAPTCHA_ALPHABET.length];
    }
    return out;
  }

  private renderSvgDataUrl(code: string): string {
    const width = 170;
    const height = 52;
    const rand = (min: number, max: number) =>
      min + (crypto.randomBytes(2).readUInt16BE(0) / 65535) * (max - min);

    const lines: string[] = [];
    const colors = ['#b91c1c', '#dc2626', '#7f1d1d', '#3f3f46', '#991b1b'];
    for (let i = 0; i < 5; i++) {
      const c = colors[i % colors.length];
      const x1 = rand(4, 30).toFixed(1);
      const y1 = rand(6, height - 6).toFixed(1);
      const cx = rand(50, width - 50).toFixed(1);
      const cy = rand(4, height - 4).toFixed(1);
      const x2 = rand(width - 30, width - 4).toFixed(1);
      const y2 = rand(6, height - 6).toFixed(1);
      lines.push(
        `<path d="M${x1},${y1} Q${cx},${cy} ${x2},${y2}" stroke="${c}" stroke-width="1.4" fill="none" opacity="0.38"/>`,
      );
    }

    const dots: string[] = [];
    for (let i = 0; i < 26; i++) {
      const cx = rand(6, width - 6).toFixed(1);
      const cy = rand(6, height - 6).toFixed(1);
      const r = rand(0.8, 1.8).toFixed(1);
      const c = colors[i % colors.length];
      dots.push(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="${c}" opacity="0.28"/>`);
    }

    const glyphs = code
      .split('')
      .map((ch, idx) => {
        const x = 22 + idx * 29 + rand(-2.5, 2.5);
        const y = 34 + rand(-4, 4);
        const rot = rand(-18, 18);
        const color = idx % 2 === 0 ? '#991b1b' : '#18181b';
        return `<text x="${x.toFixed(1)}" y="${y.toFixed(1)}" fill="${color}" font-family="monospace, sans-serif" font-size="25" font-weight="800" transform="rotate(${rot.toFixed(1)} ${x.toFixed(1)} ${y.toFixed(1)})">${ch}</text>`;
      })
      .join('');

    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
      <defs>
        <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#fff5f5"/>
          <stop offset="100%" stop-color="#f4f4f5"/>
        </linearGradient>
      </defs>
      <rect width="100%" height="100%" rx="10" fill="url(#bg)" stroke="#e4e4e7"/>
      ${dots.join('')}
      ${lines.join('')}
      ${glyphs}
    </svg>`;

    return `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`;
  }

  createChallenge(action: string, clientIp: string) {
    const cleanAction = (typeof action === 'string' ? action : '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 32) || 'general';
    const hCaptcha = this.hCaptchaConfig();
    if (hCaptcha) return { mode: 'hcaptcha' as const, siteKey: hCaptcha.siteKey, action: cleanAction };

    if (process.env.TURNSTILE_SECRET_KEY && process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY) {
      return {
        mode: 'turnstile' as const,
        siteKey: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY,
        action: cleanAction,
      };
    }

    const code = this.generateCode(5);
    const nonce = crypto.randomBytes(12).toString('base64url');
    const now = Date.now();
    const payload: ChallengePayload = {
      v: 1,
      act: cleanAction,
      iph: this.hashIp(clientIp),
      n: nonce,
      iat: now,
      exp: now + CHALLENGE_TTL_MS,
      ans: this.hashAnswer(nonce, code),
    };
    const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signature = this.signPayload(encodedPayload);

    return {
      mode: 'svg' as const,
      action: cleanAction,
      challengeId: `${encodedPayload}.${signature}`,
      imageDataUrl: this.renderSvgDataUrl(code),
      expiresIn: CHALLENGE_TTL_MS / 1000,
    };
  }

  async verifyToken(rawToken: string | undefined, expectedAction: string, clientIp: string): Promise<void> {
    if (!rawToken || typeof rawToken !== 'string' || rawToken.length > 4096) {
      throw new ForbiddenException('Vui lòng nhập mã xác minh bảo mật (CAPTCHA)');
    }

    const hCaptcha = this.hCaptchaConfig();
    if (hCaptcha) return this.verifyHCaptcha(rawToken, clientIp, hCaptcha);

    // Mode A: Cloudflare Turnstile (nếu cấu hình TURNSTILE_SECRET_KEY)
    if (process.env.TURNSTILE_SECRET_KEY && !rawToken.includes('::')) {
      let result: any;
      try {
        const res = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          signal: AbortSignal.timeout(10_000),
          body: new URLSearchParams({
            secret: process.env.TURNSTILE_SECRET_KEY,
            response: rawToken,
            remoteip: clientIp || '',
          }),
        });
        if (!res.ok) throw new Error(`Turnstile HTTP ${res.status}`);
        result = await res.json();
      } catch {
        throw new ForbiddenException('Không thể xác minh CAPTCHA lúc này. Vui lòng thử lại.');
      }

      const allowedHostnames = new Set(
        (process.env.TURNSTILE_HOSTNAMES || 'dinhle-fe.vercel.app,badmintonhub-fe.vercel.app,badmintonhub.tech,www.badmintonhub.tech')
          .split(',')
          .map((h) => h.trim())
          .filter(Boolean),
      );
      if (process.env.NODE_ENV !== 'production') {
        allowedHostnames.add('localhost');
        allowedHostnames.add('127.0.0.1');
      }

      if (
        !result?.success ||
        (result.action && result.action !== expectedAction) ||
        (result.hostname && !allowedHostnames.has(result.hostname))
      ) {
        throw new ForbiddenException('Xác minh chống Bot không hợp lệ hoặc đã hết hạn. Vui lòng thử lại.');
      }
      return;
    }

    // Mode B: Built-in Cryptographic SVG CAPTCHA (`<encodedPayload>.<signature>::<answer>`)
    const sepIdx = rawToken.lastIndexOf('::');
    if (sepIdx <= 0) {
      throw new ForbiddenException('Vui lòng nhập mã xác minh bảo mật (CAPTCHA)');
    }
    const challengeToken = rawToken.slice(0, sepIdx);
    const userAnswer = rawToken.slice(sepIdx + 2).trim();
    if (!userAnswer || userAnswer.length < 4 || userAnswer.length > 12) {
      throw new ForbiddenException('Vui lòng nhập đủ 5 ký tự mã CAPTCHA');
    }

    const dotIdx = challengeToken.indexOf('.');
    if (dotIdx <= 0) {
      throw new ForbiddenException('Mã CAPTCHA không hợp lệ. Vui lòng tải mã mới.');
    }
    const encodedPayload = challengeToken.slice(0, dotIdx);
    const signature = challengeToken.slice(dotIdx + 1);
    const expectedSig = this.signPayload(encodedPayload);
    if (!this.safeEqual(signature, expectedSig)) {
      throw new ForbiddenException('Chữ ký CAPTCHA không hợp lệ. Vui lòng tải mã mới.');
    }

    let payload: ChallengePayload;
    try {
      payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
    } catch {
      throw new ForbiddenException('Dữ liệu CAPTCHA không hợp lệ.');
    }

    const now = Date.now();
    if (!payload || payload.v !== 1 || payload.act !== expectedAction) {
      throw new ForbiddenException('Mã CAPTCHA không khớp khu vực thao tác. Vui lòng tải mã mới.');
    }
    if (now > payload.exp) {
      throw new ForbiddenException('Mã CAPTCHA đã hết hạn (quá 5 phút). Vui lòng bấm đổi mã mới.');
    }
    if (now - payload.iat < MIN_HUMAN_SOLVE_MS) {
      throw new ForbiddenException('Thao tác quá nhanh. Vui lòng nhập lại mã CAPTCHA.');
    }
    if (this.usedNonces.has(payload.n)) {
      throw new ForbiddenException('Mã CAPTCHA này đã được sử dụng. Vui lòng nhập mã mới.');
    }

    // Tiêu hủy nonce ngay lần thử đầu tiên để chống brute-force trên cùng 1 challenge
    this.usedNonces.set(payload.n, payload.exp);

    const candidateHash = this.hashAnswer(payload.n, userAnswer);
    if (!this.safeEqual(candidateHash, payload.ans)) {
      throw new ForbiddenException('Mã CAPTCHA không chính xác. Vui lòng nhập mã mới.');
    }
  }
}
