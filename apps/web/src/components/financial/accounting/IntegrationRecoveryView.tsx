'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  AccountingGate,
  DataTable,
  Notice,
  primaryButtonClass,
  secondaryButtonClass,
  dangerButtonClass,
  useAccountingBooks,
  useNotice,
  usePermissions,
  accountingErrorMessage,
} from './accounting-ui';
import { FinancialCard, FinancialEmptyState, FinancialPageHeading } from '../financial-ui';
import { CoreSelect } from '@/components/core/CoreSelect';
import * as api from '@/lib/integration-ops-api';
import { toPersianDigits } from '@/lib/digits';

const states: Record<string, string> = {
  RECEIVED: 'دریافت‌شده',
  PENDING: 'در انتظار',
  PROCESSING: 'در حال پردازش',
  PROCESSED: 'پردازش‌شده',
  FAILED: 'ناموفق',
  QUARANTINED: 'قرنطینه',
  DELIVERED: 'تحویل‌شده',
  REJECTED: 'ردشده',
  DEAD_LETTER: 'توقف نهایی',
  PARTIALLY_COMPLETED: 'تکمیل جزئی',
  UNVALUED: 'بدون ارزش‌گذاری',
  RETRY_WAIT: 'انتظار تلاش مجدد',
  BLOCKED: 'مسدودشده',
};

const ref = (v?: string | null) => (
  <bdi dir="ltr" className="break-all font-mono text-xs">
    {v || '—'}
  </bdi>
);
const dt = (v?: string | null) => (v ? new Date(v).toLocaleString('fa-IR') : '—');
const st = (s?: string | null) => states[s ?? ''] ?? s ?? '—';

export default function IntegrationRecoveryView() {
  const books = useAccountingBooks();
  const { can } = usePermissions();
  const canOperate = can('financial.ledger.operations');
  const [note, setNote] = useNotice();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const [status, setStatus] = useState('');
  const [rows, setRows] = useState<api.InboxRow[]>([]);
  const [detail, setDetail] = useState<api.InboxDetail | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setError(null);
      const r = await api.fetchInbox(status || undefined);
      setRows(r.items);
    } catch (e) {
      setError(accountingErrorMessage(e));
    }
  }, [status]);

  useEffect(() => {
    void load();
  }, [load]);

  const openDetail = useCallback(async (id: string) => {
    setDetailId(id);
    try {
      setDetail(await api.fetchInboxDetail(id));
    } catch (e) {
      setDetail(null);
      setError(accountingErrorMessage(e));
    }
  }, []);

  const act = useCallback(
    async (fn: () => Promise<unknown>, message: string) => {
      setBusy(true);
      try {
        await fn();
        setNote(message);
        await load();
        if (detailId) await openDetail(detailId);
      } catch (e) {
        setError(accountingErrorMessage(e));
      } finally {
        setBusy(false);
      }
    },
    [load, detailId, openDetail, setNote],
  );

  return (
    <AccountingGate
      loading={books.loading}
      error={books.error ?? error}
      forbidden={books.forbidden}
      books={books.books}
      onRetry={() => void load()}
    >
      <div className="space-y-4" data-testid="recovery-view">
        <FinancialPageHeading
          title="نمایه‌ی بازیابی عملیاتی"
          description="صندوق ورودی یکپارچه‌سازی موجودی → حسابداری: وضعیت رویدادها، تلاش‌ها، خطاها و تحویل هر دفتر — از وضعیت واقعی ذخیره‌شده."
          actions={
            <button type="button" className={secondaryButtonClass} data-testid="refresh" onClick={() => void load()}>
              تازه‌سازی
            </button>
          }
        />
        <div className="w-56">
          <CoreSelect
            value={status}
            onChange={setStatus}
            ariaLabel="وضعیت رویداد"
            testId="status-filter"
            options={[
              { value: '', label: 'همهٔ وضعیت‌ها' },
              ...['PENDING', 'PROCESSED', 'FAILED', 'DEAD_LETTER', 'PARTIALLY_COMPLETED', 'UNVALUED'].map((s) => ({ value: s, label: st(s) })),
            ]}
          />
        </div>
        {error && (
          <p className="text-sm text-destructive" data-testid="recovery-error">
            {error}
          </p>
        )}
        <Notice note={note} />

        <FinancialCard testId="inbox-card">
            <h3 className="mb-3 text-sm font-semibold">رویدادهای صندوق ورودی</h3>
          {rows.length === 0 && <FinancialEmptyState testId="inbox-empty" message="رویدادی با این وضعیت یافت نشد." />}
          <DataTable<api.InboxRow>
            testId="inbox-table"
            rows={rows}
            rowKey={(r) => r.id}
            columns={[
              { title: 'نوع رویداد', render: (r) => ref(r.eventType) },
              { title: 'منبع', render: (r) => ref(r.sourceType) },
              { title: 'حرکت', render: (r) => ref(r.sourceMovementId.slice(0, 8)) },
              { title: 'وضعیت', render: (r) => st(r.status) },
              { title: 'تلاش', render: (r) => toPersianDigits(String(r.attempts)) },
              { title: 'کد خطا', render: (r) => ref(r.failureCode) },
              { title: 'رخداد', render: (r) => dt(r.occurredAt) },
              {
                title: 'جزئیات',
                render: (r) => (
                  <button type="button" className="text-primary underline" data-testid={`detail-${r.id}`} onClick={() => void openDetail(r.id)}>
                    نمایش
                  </button>
                ),
              },
            ]}
          />
        </FinancialCard>

        {detail && (
          <FinancialCard testId="inbox-detail">
            <h3 className="mb-3 text-sm font-semibold">جزئیات رویداد <bdi dir="ltr" className="font-mono">{detail.inbox.id.slice(0, 8)}</bdi></h3>
            <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm md:grid-cols-4">
              <div><dt className="text-xs text-muted-foreground">شناسه</dt><dd>{ref(detail.inbox.id)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">شناسه رویداد مبدأ</dt><dd>{ref(detail.inbox.sourceEventId)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">کد خطا</dt><dd>{ref(detail.inbox.failureCode)}</dd></div>
              <div><dt className="text-xs text-muted-foreground">منبع</dt><dd>{ref(detail.inbox.sourceId)}</dd></div>
            </dl>
            <div className="mt-4">
              <DataTable<api.InboxDelivery>
                testId="deliveries-table"
                rows={detail.deliveries}
                rowKey={(d) => d.id}
                columns={[
                  { title: 'دفتر', render: (d) => ref(d.bookId.slice(0, 8)) },
                  { title: 'وضعیت تحویل', render: (d) => st(d.status) },
                  { title: 'تلاش', render: (d) => toPersianDigits(String(d.attempts)) },
                  { title: 'سند حسابداری', render: (d) => ref(d.journalEntryId?.slice(0, 8) ?? null) },
                  { title: 'آخرین خطا', render: (d) => (d.lastError ? <span className="text-xs text-destructive">{d.lastError.slice(0, 80)}</span> : '—') },
                ]}
              />
            </div>
            {canOperate && (
              <div className="mt-4 flex flex-wrap gap-2">
                <button
                  type="button"
                  className={primaryButtonClass}
                  data-testid="requeue-btn"
                  disabled={busy}
                  onClick={() => void act(() => api.requeueInbox(detail.inbox.id), 'رویداد دوباره در صف قرار گرفت.')}
                >
                  تلاش مجدد این رویداد
                </button>
                <button
                  type="button"
                  className={dangerButtonClass}
                  data-testid="quarantine-btn"
                  disabled={busy}
                  onClick={() => void act(() => api.quarantineInbox(detail.inbox.id, 'از نمایه‌ی بازیابی'), 'رویداد قرنطینه شد.')}
                >
                  قرنطینه
                </button>
              </div>
            )}
          </FinancialCard>
        )}
      </div>
    </AccountingGate>
  );
}
