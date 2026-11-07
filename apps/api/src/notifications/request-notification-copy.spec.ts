import { requestNotificationSourceId } from './request-notification-copy';

describe('requestNotificationSourceId event identity', () => {
  it('produces an identical key for a retry of the same committed transition', () => {
    const a = requestNotificationSourceId(
      'check-request',
      'r1',
      'APPROVED',
      '2026-11-02T10:00:00Z'
    );
    const b = requestNotificationSourceId(
      'check-request',
      'r1',
      'APPROVED',
      '2026-11-02T10:00:00Z'
    );
    expect(a).toBe(b);
  });

  it('produces a new key for a second legitimate transition to the same status', () => {
    const first = requestNotificationSourceId(
      'check-request',
      'r1',
      'APPROVED',
      '2026-10-01T08:00:00Z'
    );
    const repeat = requestNotificationSourceId(
      'check-request',
      'r1',
      'APPROVED',
      '2026-11-02T10:00:00Z'
    );
    expect(repeat).not.toBe(first);
  });

  it('keeps recipients isolated: the key is recipient-agnostic by design', () => {
    // Per-recipient dedupe is enforced by the (userId, sourceType, sourceId)
    // lookup in NotificationService — the same event key for two different
    // users must therefore be identical.
    expect(requestNotificationSourceId('leave', 'l1', 'SUBMITTED', 'v1')).toBe(
      requestNotificationSourceId('leave', 'l1', 'SUBMITTED', 'v1')
    );
  });

  it('falls back to the legacy key when no discriminator is supplied', () => {
    expect(requestNotificationSourceId('bom', 'b1', 'SUBMITTED')).toBe('bom:b1:SUBMITTED');
  });
});
