'use client';

import * as React from 'react';

import { financialErrorMessage } from '@/lib/financial-labels';
import {
  approveFinancialConfigurationVersion,
  archiveFinancialConfigurationVersion,
  fetchCurrentFinancialConfiguration,
  fetchFinancialConfigurationVersions,
  publishFinancialConfigurationVersion,
  validateFinancialConfigurationVersion,
  type FinancialConfigurationScope,
  type FinancialConfigurationVersion,
} from '@/lib/financial-settings-api';

/**
 * FS-1 — the load-and-act state both configuration editors share.
 *
 * WHAT IT OWNS: the two reads (the version in force, and the scope's whole history), the DRAFT
 * the scope currently has open (derived, never a separate fetch — it is the newest DRAFT row in
 * the history the same call already returned), and the three lifecycle actions.
 *
 * WHAT IT DOES NOT OWN: the payload forms. The two scopes' bodies share no field, so their forms
 * live in their own components and call the scope-specific create/update functions; this hook
 * only re-reads afterwards, which is what keeps "the screen shows what the server stored" true
 * even when the server normalised the input (a currency list defaulted, a note trimmed).
 *
 * EVERY REFUSAL IS RENDERED BY CODE. The backend answers a typed `code`
 * (`FINANCIAL_SETTINGS_*`), and `financialErrorMessage` maps it to the sentence a user reads; an
 * unmapped code falls back to the server's own message rather than to "خطا". Matching on the code
 * is the rule `financial-labels.ts` states — matching on an English sentence breaks the first time
 * somebody rewords one.
 */
export interface FinancialConfigurationController {
  /** The version governing today, or `null` when nothing has been published yet. */
  current: FinancialConfigurationVersion | null;
  /** The ONE open draft of the scope — the row the editor binds to. */
  draft: FinancialConfigurationVersion | null;
  /** Every version, newest first. */
  history: FinancialConfigurationVersion[];
  isLoading: boolean;
  /** True while a write is in flight; the action buttons disable themselves on it. */
  busy: boolean;
  error: string | null;
  refresh: () => Promise<void>;
  validate: (id: string) => Promise<void>;
  approve: (id: string) => Promise<void>;
  publish: (id: string, effectiveFrom: string) => Promise<void>;
  archive: (id: string) => Promise<void>;
  /** Reports a refusal from a scope-specific write (create/update) in the same vocabulary. */
  reportFailure: (error: unknown) => void;
  clearError: () => void;
}

export function useFinancialConfiguration(
  scope: FinancialConfigurationScope,
  enabled: boolean
): FinancialConfigurationController {
  const [current, setCurrent] = React.useState<FinancialConfigurationVersion | null>(null);
  const [history, setHistory] = React.useState<FinancialConfigurationVersion[]>([]);
  const [isLoading, setIsLoading] = React.useState(true);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const refresh = React.useCallback(async () => {
    const [currentVersion, versions] = await Promise.all([
      fetchCurrentFinancialConfiguration(scope),
      fetchFinancialConfigurationVersions({ scope }),
    ]);
    // A MALFORMED ENVELOPE MUST NOT TAKE DOWN THE SETTINGS CENTER. `current`/`history` come off the
    // wire, and this panel is mounted inside a shell that other domains share — so a response that
    // is not the promised shape degrades to "nothing published, no history" (both states the UI
    // already renders honestly) instead of throwing out of a `useMemo` three components down.
    setCurrent(currentVersion ?? null);
    setHistory(Array.isArray(versions) ? versions : []);
  }, [scope]);

  React.useEffect(() => {
    if (!enabled) {
      setIsLoading(false);
      return;
    }
    let active = true;
    setIsLoading(true);
    refresh()
      .catch((err: unknown) => {
        if (active) setError(describeFailure(err, 'دریافت پیکربندی با خطا مواجه شد.'));
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [enabled, refresh]);

  const draft = React.useMemo(
    () => history.find((version) => version.status === 'DRAFT') ?? null,
    [history]
  );

  const reportFailure = React.useCallback((err: unknown) => {
    setError(describeFailure(err, 'ثبت پیکربندی با خطا مواجه شد.'));
  }, []);

  /** One lifecycle act: run it, re-read, report. A refusal leaves the screen as it was. */
  const act = React.useCallback(
    async (
      run: () => Promise<FinancialConfigurationVersion>,
      fallback: string
    ): Promise<void> => {
      setBusy(true);
      setError(null);
      try {
        await run();
        await refresh();
      } catch (err) {
        setError(describeFailure(err, fallback));
      } finally {
        setBusy(false);
      }
    },
    [refresh]
  );

  const validate = React.useCallback(
    (id: string) =>
      act(
        () => validateFinancialConfigurationVersion(id),
        'اعتبارسنجی نسخه با خطا مواجه شد.'
      ),
    [act]
  );

  const approve = React.useCallback(
    (id: string) =>
      act(
        () => approveFinancialConfigurationVersion(id),
        'تأیید نسخه با خطا مواجه شد.'
      ),
    [act]
  );

  const publish = React.useCallback(
    (id: string, effectiveFrom: string) =>
      act(
        () => publishFinancialConfigurationVersion(id, effectiveFrom),
        'انتشار نسخه با خطا مواجه شد.'
      ),
    [act]
  );

  const archive = React.useCallback(
    (id: string) =>
      act(
        () => archiveFinancialConfigurationVersion(id),
        'بایگانی نسخه با خطا مواجه شد.'
      ),
    [act]
  );

  return {
    current,
    draft,
    history,
    isLoading,
    busy,
    error,
    refresh,
    validate,
    approve,
    publish,
    archive,
    reportFailure,
    clearError: () => setError(null),
  };
}

/** Maps a typed refusal to Persian, falling back to the transport's own message. */
function describeFailure(error: unknown, fallback: string): string {
  const code = (error as { details?: { code?: unknown } }).details?.code;
  return financialErrorMessage(
    typeof code === 'string' ? code : undefined,
    error instanceof Error && error.message ? error.message : fallback
  );
}