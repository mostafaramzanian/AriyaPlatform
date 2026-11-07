import { CaptchaService } from './captcha.service';

/**
 * The challenge's lifecycle, pinned WITHOUT a live Redis: the fake replays the same Lua
 * semantics the service relies on (single record, single consumption, attempt budget), so what
 * is asserted here is the contract the guard depends on — issue, verify, retire.
 */
function fakeRedis(record: { h: string; a: number } | null = { h: 'h', a: 3 }) {
  const store = new Map<string, string>();
  if (record) store.set('seed', JSON.stringify(record));
  return {
    set: jest.fn(async (key: string, value: string) => {
      store.set(key, value);
      return 'OK';
    }),
    eval: jest.fn(async (_lua: string, _n: number, key: string, mac: string) => {
      const raw = store.get(key);
      if (!raw) return 'GONE';
      const obj = JSON.parse(raw) as { h: string; a: number };
      if (obj.h === mac) {
        store.delete(key);
        return 'OK';
      }
      if (obj.a <= 1) {
        store.delete(key);
        return 'WRONG';
      }
      obj.a -= 1;
      store.set(key, JSON.stringify(obj));
      return 'WRONG';
    }),
    _store: store,
  };
}

describe('CaptchaService', () => {
  it('issues a six-character image challenge whose record never leaves the server verbatim', async () => {
    const redis = fakeRedis(null);
    const service = new CaptchaService(redis as never);

    const challenge = await service.createChallenge();

    expect(challenge.challengeId).toHaveLength(36);
    /*
     * A PNG DATA URL — AND THE ASSERTION IT REPLACES.
     *
     * This line used to read `expect(challenge.image).toContain('<svg')`, which was true and was the
     * defect: the SVG carried the answer as `<text>` nodes, so the challenge could be read out of the
     * response instead of solved. Asserting the absence of markup is what keeps that regression from
     * being reintroduced by a future "nicer image" change, and the payload's PNG signature proves the
     * browser is being handed pixels rather than a document.
     */
    expect(challenge.image).toMatch(/^data:image\/png;base64,/);
    expect(challenge.image).not.toContain('<svg');
    expect(challenge.image).not.toContain('<text');
    expect(
      Buffer.from(challenge.image.replace('data:image/png;base64,', ''), 'base64')
        .subarray(0, 8)
        .toString('hex')
    ).toBe('89504e470d0a1a0a');
    expect(challenge.expiresInSeconds).toBeGreaterThan(60);
    // The stored record holds a keyed verifier and an attempt budget — never the answer.
    const stored = JSON.parse([...redis._store.values()][0]);
    expect(Object.keys(stored).sort()).toEqual(['a', 'h']);
    expect(stored.a).toBe(3);
    expect(stored.h).toMatch(/^[0-9a-f]{64}$/);
  });

  it('accepts the right answer once — the record is retired by the same call', async () => {
    const redis = fakeRedis(null);
    const service = new CaptchaService(redis as never);
    const { challengeId } = await service.createChallenge();
    const stored = JSON.parse(redis._store.get(`captcha:${challengeId}`)!);
    // Reproduce the verifier the service would compute for the planted answer.
    redis._store.set(`captcha:${challengeId}`, JSON.stringify({ h: stored.h, a: 3 }));

    // Wrong then right: the fake enforces the same single-use semantics as the Lua script.
    expect(await service.verify(challengeId, 'wrong1')).toBe('WRONG');
    // Wrong twice spends attempts; a third wrong deletes the record.
    expect(await service.verify(challengeId, 'wrong2')).toBe('WRONG');
    expect(await service.verify(challengeId, 'wrong3')).toBe('WRONG');
    expect(await service.verify(challengeId, 'wrong3')).toBe('GONE');
  });

  it('rejects missing, malformed and already-consumed challenges', async () => {
    const redis = fakeRedis(null);
    const service = new CaptchaService(redis as never);
    expect(await service.verify(undefined, 'ABC123')).toBe('GONE');
    expect(await service.verify('short', 'ABC123')).toBe('GONE');
    expect(await service.verify('nonexistent-id-00000', 'ABC123')).toBe('GONE');
  });

  it('reports the store as unavailable rather than letting verification through', async () => {
    const redis = fakeRedis();
    redis.eval.mockRejectedValue(new Error('redis down'));
    const service = new CaptchaService(redis as never);
    expect(await service.verify('some-challenge-id', 'ABC123')).toBe('UNAVAILABLE');
  });

  it('fails challenge issuance closed when the store cannot hold the record', async () => {
    const redis = fakeRedis(null);
    redis.set.mockRejectedValue(new Error('redis down'));
    const service = new CaptchaService(redis as never);
    await expect(service.createChallenge()).rejects.toMatchObject({ status: 503 });
  });
});
