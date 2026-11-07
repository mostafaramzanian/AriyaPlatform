import { of } from 'rxjs';
import type { Request } from 'express';

import { LoginSurfaceController, transportEvidence } from './login-surface.controller';
import { LoginSurfaceService } from './login-surface.service';

/**
 * The controller's job is delegation, plus ONE decision of its own: what the connection's
 * evidence IS. That decision is the reason this file exists — the assurance sentence is composed
 * from it, and reading the wrong field would put an encryption claim on a plain hop.
 */
function build() {
  const service = {
    getSurface: jest.fn().mockResolvedValue({ status: { state: 'operational' } }),
    getStatus: jest.fn().mockResolvedValue({ state: 'operational', label: 'سامانه فعال است' }),
    streamStatus: jest.fn(() => of({ type: 'status', data: {} })),
  } as unknown as LoginSurfaceService;

  return { controller: new LoginSurfaceController(service), service };
}

function request(overrides: Partial<Request> = {}, socket: object = {}): Request {
  return {
    secure: false,
    headers: {},
    socket,
    ...overrides,
  } as unknown as Request;
}

describe('LoginSurfaceController', () => {
  describe('transportEvidence', () => {
    it('reads a TLS hop from the process\u2019s own socket', () => {
      expect(
        transportEvidence(
          request({ secure: true }, { getCipher: () => ({ name: 'TLS_AES_256_GCM_SHA384' }) })
        )
      ).toEqual({
        secure: true,
        forwardedProto: null,
        cipherName: 'TLS_AES_256_GCM_SHA384',
      });
    });

    it('reads a TLS hop from the proxy in front of this process', () => {
      expect(transportEvidence(request({ headers: { 'x-forwarded-proto': 'https' } }))).toEqual({
        secure: false,
        forwardedProto: 'https',
        cipherName: null,
      });
    });

    it('accepts a repeated x-forwarded-proto header', () => {
      expect(
        transportEvidence(request({ headers: { 'x-forwarded-proto': ['https', 'http'] } }))
          .forwardedProto
      ).toBe('https');
    });

    it('does not assume a TLS socket exists', () => {
      // Express's plain-HTTP socket has no `getCipher` at all, which is the normal case behind a
      // load balancer.
      expect(transportEvidence(request()).cipherName).toBeNull();
    });
  });

  it('answers the surface from the transport evidence of THIS request', async () => {
    const { controller, service } = build();

    await controller.surface(request({ headers: { 'x-forwarded-proto': 'https' } }));

    expect(service.getSurface).toHaveBeenCalledWith({
      secure: false,
      forwardedProto: 'https',
      cipherName: null,
    });
  });

  it('delegates the status read', async () => {
    const { controller, service } = build();

    await controller.status();

    expect(service.getStatus).toHaveBeenCalledTimes(1);
  });

  it('hands the stream through untouched', () => {
    const { controller, service } = build();

    controller.statusStream();

    expect(service.streamStatus).toHaveBeenCalledTimes(1);
  });
});
