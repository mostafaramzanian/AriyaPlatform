'use client';

import * as React from 'react';
import { useReloadToken } from '@/hooks/use-reload-token';
import {
  fetchCartableSummary,
  listInbox,
  listReferralInbox,
  markLetter,
  removeInboxItem,
  updateReferralStatus,
  type CartableQuery,
  type CartableSummary,
  type InboxItem,
} from '@/lib/correspondence-api';
import { InboxSurface } from './InboxRow';

/**
 * پیشخوان مکاتبات — the operational Correspondence workspace (Phase 50 cartable
 * + Stitch(15) redesign). Two REAL cartable sources: letters addressed to me and
 * referrals to me. Every filter reaches the server; the KPI strip is fed by
 * GET /correspondence/cartable/summary — actor-scoped counts, never derived in
 * the browser.
 */
export function CorrInboxView() {
  const [items, setItems] = React.useState<InboxItem[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [actionError, setActionError] = React.useState<string | null>(null);
  const [summary, setSummary] = React.useState<CartableSummary | null>(null);
  const [summaryError, setSummaryError] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<'letters' | 'referrals'>('letters');
  // Server-side cartable filters. `filters.q` is the DEBOUNCED value that the
  // fetch effect depends on; `searchText` is the live input value.
  const [filters, setFilters] = React.useState<CartableQuery>({});
  const [searchText, setSearchText] = React.useState('');
  const { token: reloadToken, reload } = useReloadToken(setIsLoading, setError);

  React.useEffect(() => {
    const timer = setTimeout(() => {
      setFilters((prev) => (prev.q === searchText ? prev : { ...prev, q: searchText || undefined }));
    }, 400);
    return () => clearTimeout(timer);
  }, [searchText]);

  const onFiltersChange = (next: CartableQuery) => {
    setSearchText(next.q ?? '');
    // Only non-search fields mutate `filters` here — `q` joins the server query
    // exclusively through the debounced effect, so typing never refetches.
    setFilters((prev) => {
      const { q: _ignored, ...rest } = next;
      return { ...prev, ...rest };
    });
  };

  React.useEffect(() => {
    let active = true;
    const query: CartableQuery = { limit: 50, ...filters };
    const loader = tab === 'letters' ? listInbox(query) : listReferralInbox(query);
    loader
      .then((result) => {
        if (active) setItems(result.items);
      })
      .catch((err: unknown) => {
        if (active) setError(err instanceof Error ? err.message : 'دریافت صندوق ناموفق بود.');
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [tab, filters, reloadToken]);

  React.useEffect(() => {
    let active = true;
    fetchCartableSummary()
      .then((result) => {
        if (active) {
          setSummary(result);
          setSummaryError(null);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setSummary(null);
          setSummaryError(err instanceof Error ? err.message : 'دریافت شاخص‌های کارتابل ناموفق بود.');
        }
      });
    return () => {
      active = false;
    };
  }, [reloadToken]);

  const handleViewed = async (item: InboxItem) => {
    setActionError(null);
    try {
      await markLetter(item.letter.id, 'VIEWED');
      if (item.source === 'REFERRAL' && item.referral && item.referral.status === 'PENDING') {
        await updateReferralStatus(item.referral.id, 'VIEWED');
      }
      reload();
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'ثبت مشاهده ناموفق بود.');
    }
  };

  const handleActed = async (item: InboxItem) => {
    setActionError(null);
    try {
      if (item.source === 'REFERRAL' && item.referral) {
        await updateReferralStatus(item.referral.id, 'ACTED');
      } else {
        await markLetter(item.letter.id, 'READ');
      }
      reload();
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'ثبت اقدام ناموفق بود.');
    }
  };

  const handleRemove = async (item: InboxItem) => {
    setActionError(null);
    try {
      if (item.source === 'RECIPIENT') {
        await removeInboxItem(item.letter.id);
      }
      setItems((prev) => prev.filter((row) => row.itemId !== item.itemId));
    } catch (err: unknown) {
      setActionError(err instanceof Error ? err.message : 'حذف از صندوق ناموفق بود.');
    }
  };

  // Tab switches re-arm loading/cleared in this handler and reset the state
  // filter (its vocabulary differs per source: read-stamps vs referral status).
  const switchTab = (next: 'letters' | 'referrals') => {
    setTab(next);
    setFilters((prev) => ({ ...prev, state: undefined }));
    setIsLoading(true);
    setError(null);
  };

  return (
    <InboxSurface
      tab={tab}
      setTab={switchTab}
      items={items}
      isLoading={isLoading}
      error={error}
      actionError={actionError}
      summary={summary}
      summaryError={summaryError}
      filters={{ ...filters, q: searchText }}
      onFiltersChange={onFiltersChange}
      onViewed={handleViewed}
      onActed={handleActed}
      onRemove={handleRemove}
      onRetry={reload}
    />
  );
}
