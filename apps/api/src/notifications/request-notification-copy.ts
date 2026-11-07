/**
 * Persian copy for `request.*` domain notifications — the SINGLE place the
 * five request-flow services (check-request, BOM, BOM-change, attendance,
 * leave) compose bell titles/bodies from, so the wording can never drift
 * between modules. Presentation only: status and kind stay the wire values.
 */

const KIND_LABELS: Record<string, string> = {
  'check-request': 'درخواست صدور چک',
  bom: 'ساختار محصول',
  'bom-change': 'درخواست تغییر ساختار محصول',
  attendance: 'تردد پرسنل',
  leave: 'درخواست مرخصی',
};

const STATUS_LABELS: Record<string, string> = {
  SUBMITTED: 'در انتظار تأیید',
  APPROVED: 'تأیید شد',
  REJECTED: 'رد شد',
  recorded: 'ثبت شد',
  closed: 'بسته شد',
  adjusted: 'اصلاح شد',
};

/** Safe fallbacks keep an unknown kind/status readable instead of crashing. */
export function requestNotificationTitle(kind: string): string {
  return KIND_LABELS[kind] ?? 'درخواست';
}

export function requestNotificationBody(kind: string, status: string): string {
  const label = STATUS_LABELS[status] ?? status;
  return `وضعیت ${requestNotificationTitle(kind)} به «${label}» تغییر کرد.`;
}

/**
 * Idempotency key composed into sourceId: one business transition produces
 * exactly one bell entry per recipient, even on client retries.
 */
export function requestNotificationSourceId(
  kind: string,
  id: string,
  status: string,
  occurrence?: string
): string {
  // The occurrence discriminator is a value the COMMITTED row already carries
  // (updatedAt/decidedAt). A retry of the same event re-reads the same row and
  // dedupes; a second legitimate transition to the same status writes a new
  // row version and therefore earns a new notification.
  return `${kind}:${id}:${status}${occurrence ? `:${occurrence}` : ''}`;
}

export interface RequestNotificationPayload {
  id?: string;
  kind?: string;
  status?: string;
  /** Per-transition discriminator from the committed row (updatedAt/decidedAt). */
  v?: string;
}

/**
 * Persistent counterpart of the `request.*` realtime frames. Every request-flow
 * fanout calls this with the SAME post-commit audience it just published to, so
 * each recipient also gets one deduped bell entry per transition. Best-effort
 * per recipient — the socket hint and the business record stay authoritative.
 */
export function persistRequestNotifications(
  notifications: { createForUser(i: unknown): Promise<unknown> } | undefined,
  audience: ReadonlySet<string>,
  payload: RequestNotificationPayload
): void {
  if (!notifications || audience.size === 0) return;
  const { id, kind, status } = payload;
  if (!id || !kind || !status) return;
  for (const userId of audience) {
    void notifications
      .createForUser({
        userId,
        type: 'INFORMATION',
        title: requestNotificationTitle(kind),
        body: requestNotificationBody(kind, status),
        sourceType: kind,
        sourceId: requestNotificationSourceId(kind, id, status, payload.v),
        dedupe: true,
      })
      .catch(() => {});
  }
}
