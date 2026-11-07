import {
  SMS_GATEWAY_API_KEY_ENV,
  SMS_GATEWAY_URL_ENV,
  SMS_SENDER_ENV,
  SmsService,
  smsGatewayConfig,
  smsGatewayConfigured,
} from './sms.service';

/**
 * THE SMS SEAM — configuration, the wire shape, and the two states a deployment can be in.
 *
 * WHAT THESE TESTS PIN:
 *  1. THE URL IS THE SWITCH. There is no second "enable" flag, so the recovery surface's channel list
 *     and the transport cannot disagree about whether this deployment can send a text;
 *  2. the request is the documented JSON POST, with the credential only when one is configured. A
 *     test that asserted this against a real gateway would be a test of the vendor, so `fetch` is the
 *     seam under test;
 *  3. an unconfigured deployment LOGS the message and does not throw — that is what makes the whole
 *     flow completable on a developer machine, exactly like `EmailService` without SMTP;
 *  4. a refused send throws. Recording the failure belongs to the caller (the reset path audits it),
 *     and a transport that swallowed it would leave the audit trail claiming a message was sent.
 */
describe('SmsService', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
  });

  const configure = (overrides: Record<string, string | undefined> = {}) => {
    process.env[SMS_GATEWAY_URL_ENV] = 'https://sms.example/api/send';
    process.env[SMS_GATEWAY_API_KEY_ENV] = 'gateway-key';
    process.env[SMS_SENDER_ENV] = '10004346';
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };

  describe('smsGatewayConfig', () => {
    it('is null until an endpoint is configured — the URL alone is the switch', () => {
      const env = { [SMS_GATEWAY_API_KEY_ENV]: 'key-but-no-url' } as NodeJS.ProcessEnv;

      expect(smsGatewayConfig(env)).toBeNull();
      expect(smsGatewayConfigured(env)).toBe(false);
    });

    it('trims what it reads and keeps an absent credential absent', () => {
      const env = {
        [SMS_GATEWAY_URL_ENV]: '  https://sms.example/api/send  ',
        [SMS_GATEWAY_API_KEY_ENV]: '   ',
        [SMS_SENDER_ENV]: ' 10004346 ',
      } as NodeJS.ProcessEnv;

      expect(smsGatewayConfig(env)).toEqual({
        url: 'https://sms.example/api/send',
        apiKey: null,
        sender: '10004346',
      });
      expect(smsGatewayConfigured(env)).toBe(true);
    });
  });

  describe('sendText', () => {
    it('logs instead of sending when no gateway is configured, and does not throw', async () => {
      delete process.env[SMS_GATEWAY_URL_ENV];
      const fetchSpy = jest.spyOn(globalThis, 'fetch');
      const service = new SmsService();

      expect(service.isConfigured()).toBe(false);
      await expect(service.sendText('+989123456789', 'کد: 123456')).resolves.toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
    });

    it('posts the documented body and reports the gateway’s message id', async () => {
      configure();
      const fetchSpy = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response(JSON.stringify({ messageId: 'msg-1' }), { status: 200 }));
      const service = new SmsService();

      const result = await service.sendText('+989123456789', 'کد بازیابی: 123456');

      expect(result).toEqual({ messageId: 'msg-1' });
      const [url, init] = fetchSpy.mock.calls[0];
      expect(url).toBe('https://sms.example/api/send');
      expect(init?.method).toBe('POST');
      expect((init?.headers as Record<string, string>).Authorization).toBe('Api-Key gateway-key');
      expect(JSON.parse(init?.body as string)).toEqual({
        receptor: '+989123456789',
        message: 'کد بازیابی: 123456',
        sender: '10004346',
      });
    });

    it('omits the credential header when the deployment has no key', async () => {
      configure({ [SMS_GATEWAY_API_KEY_ENV]: undefined });
      const fetchSpy = jest
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(new Response('{}', { status: 200 }));
      const service = new SmsService();

      await service.sendText('+989123456789', 'text');

      const headers = fetchSpy.mock.calls[0][1]?.headers as Record<string, string>;
      expect(headers.Authorization).toBeUndefined();
    });

    it('throws when the gateway refuses, so the caller can record it', async () => {
      configure();
      jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 502 }));
      const service = new SmsService();

      await expect(service.sendText('+989123456789', 'text')).rejects.toThrow('HTTP 502');
    });
  });
});
