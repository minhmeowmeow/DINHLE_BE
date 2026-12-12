import { ForbiddenException, ServiceUnavailableException } from '@nestjs/common';
import { CaptchaService } from './captcha.service';

describe('CaptchaService hCaptcha', () => {
  let service: CaptchaService;
  let verify: jest.SpyInstance;
  const originalEnv = process.env;

  beforeEach(() => {
    process.env = {
      ...originalEnv,
      HCAPTCHA_SITE_KEY: 'public-site-key',
      HCAPTCHA_SECRET_KEY: 'backend-secret',
      TURNSTILE_SECRET_KEY: 'legacy-secret',
      NEXT_PUBLIC_TURNSTILE_SITE_KEY: 'legacy-site-key',
    };
    service = new CaptchaService();
    verify = jest.spyOn(globalThis, 'fetch');
  });

  afterEach(() => {
    verify.mockRestore();
    process.env = originalEnv;
  });

  it('advertises only the hCaptcha site key when both providers are configured', () => {
    expect(service.createChallenge('login', '203.0.113.1')).toEqual({
      mode: 'hcaptcha', siteKey: 'public-site-key', action: 'login',
    });
  });

  it('accepts a token only after the expected site key is verified', async () => {
    verify.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
    await expect(service.verifyToken('response-token', 'login', '203.0.113.1')).resolves.toBeUndefined();
    expect(verify).toHaveBeenCalledWith('https://api.hcaptcha.com/siteverify', expect.objectContaining({
      method: 'POST',
      body: expect.any(URLSearchParams),
    }));
    expect(Object.fromEntries(verify.mock.calls[0][1].body)).toEqual({
      secret: 'backend-secret', response: 'response-token', sitekey: 'public-site-key', remoteip: '203.0.113.1',
    });
  });

  it.each(['expired-input-response', 'already-seen-response', 'sitekey-secret-mismatch'])('rejects %s', async (errorCode) => {
    verify.mockResolvedValue({ ok: true, json: async () => ({ success: false, 'error-codes': [errorCode] }) });
    await expect(service.verifyToken('response-token', 'register', 'unknown')).rejects.toBeInstanceOf(ForbiddenException);
    expect(verify).toHaveBeenCalledTimes(1);
  });

  it('rejects missing and legacy SVG tokens before an hCaptcha request', async () => {
    await expect(service.verifyToken(undefined, 'login', 'unknown')).rejects.toBeInstanceOf(ForbiddenException);
    await expect(service.verifyToken('legacy.challenge::AB123', 'login', 'unknown')).rejects.toBeInstanceOf(ForbiddenException);
    expect(verify).not.toHaveBeenCalled();
  });

  it('rejects when verification is unavailable', async () => {
    verify.mockRejectedValue(new Error('network unavailable'));
    await expect(service.verifyToken('response-token', 'consultation', 'unknown')).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('fails closed when only one hCaptcha key is configured', async () => {
    delete process.env.HCAPTCHA_SECRET_KEY;
    expect(() => service.createChallenge('forgot_password', 'unknown')).toThrow(ServiceUnavailableException);
    await expect(service.verifyToken('response-token', 'forgot_password', 'unknown')).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(verify).not.toHaveBeenCalled();
  });
});
