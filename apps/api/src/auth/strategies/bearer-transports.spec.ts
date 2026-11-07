import {
  ALT_BEARER_HEADER,
  ARIA_ALT_BEARER_HEADER_ENV,
  altBearerHeaderEnabled,
  bearerFromAltHeader,
  createAltBearerExtractor,
} from './bearer-transports';

/**
 * These four assertions encode one incident: on a tunnel whose edge owns `Authorization`, the bearer
 * has to travel in a header the edge does not touch, and only when an operator asked for it.
 */
describe('alt bearer transport', () => {
  const request = (headers: Record<string, unknown>) => ({ headers }) as never;

  it('is OFF unless the flag says otherwise, so a deployment that never sets it is unchanged', () => {
    expect(altBearerHeaderEnabled({} as NodeJS.ProcessEnv)).toBe(false);
    expect(altBearerHeaderEnabled({ [ARIA_ALT_BEARER_HEADER_ENV]: '' } as NodeJS.ProcessEnv)).toBe(
      false,
    );
    expect(
      altBearerHeaderEnabled({ [ARIA_ALT_BEARER_HEADER_ENV]: 'false' } as NodeJS.ProcessEnv),
    ).toBe(false);
    expect(
      altBearerHeaderEnabled({ [ARIA_ALT_BEARER_HEADER_ENV]: 'true' } as NodeJS.ProcessEnv),
    ).toBe(true);
  });

  it('reads the token the edge cannot see, but only with the Bearer scheme', () => {
    expect(bearerFromAltHeader(request({ [ALT_BEARER_HEADER]: 'Bearer token-1' }))).toBe('token-1');
    expect(bearerFromAltHeader(request({ [ALT_BEARER_HEADER]: 'bearer  token-2 ' }))).toBe(
      'token-2',
    );
    // A bare token is not a credential here: the header is a transport, not a text field.
    expect(bearerFromAltHeader(request({ [ALT_BEARER_HEADER]: 'token-3' }))).toBeNull();
    expect(bearerFromAltHeader(request({}))).toBeNull();
    expect(bearerFromAltHeader(request({ [ALT_BEARER_HEADER]: '' }))).toBeNull();
    expect(bearerFromAltHeader(undefined)).toBeNull();
  });

  it('answers null when disabled, so the custom header is not an always-on second door', () => {
    const disabled = createAltBearerExtractor(false);
    const enabled = createAltBearerExtractor(true);

    expect(disabled(request({ [ALT_BEARER_HEADER]: 'Bearer token-4' }))).toBeNull();
    expect(enabled(request({ [ALT_BEARER_HEADER]: 'Bearer token-4' }))).toBe('token-4');
  });

  it('never overrides the standard header: the extractor order in the strategy decides that', () => {
    // The strategy tries `Authorization` first; this extractor only ever sees the request AFTER that
    // returned nothing. Asserting the header name is therefore the whole contract here.
    expect(ALT_BEARER_HEADER).not.toBe('authorization');
    expect(ALT_BEARER_HEADER.toLowerCase()).toBe(ALT_BEARER_HEADER);
  });
});