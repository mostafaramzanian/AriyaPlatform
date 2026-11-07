'use client';

import * as React from 'react';
import Link from 'next/link';
import { ChevronRight } from 'lucide-react';

import { CoreError, CoreForbidden, CoreLoading } from '@/components/core/CoreStates';
import { useCorePermissions } from '@/components/core/useCorePermissions';
import { useAuth } from '@/components/providers/AuthProvider';
import { useRealtimeVersion } from '@/components/providers/RealtimeProvider';
import { Button } from '@/components/ui/button';
import { CoreApiError } from '@/lib/core-http';
import { csvCell } from '@/lib/csv';
import {
  closeCommercePurchaseDocument,
  fetchCommerceAssignments,
  fetchCommerceCommercialApprovals,
  fetchCommerceCommercialGroups,
  fetchCommercePaymentPlans,
  fetchCommercePayments,
  fetchCommerceInventoryPostings,
  fetchCommercePurchaseDocument,
  fetchCommercePurchaseHistory,
  fetchCommercePurchaseStatusEvents,
  fetchCommercePurchaseTimeline,
  fetchCommerceQuotations,
  fetchCommerceReceipts,
  fetchCommerceReturns,
  fetchCommerceWorkflowInstances,
  pendingApprovalsForUser,
  retryCommerceInventoryPosting,
  reopenCommercePurchaseDocument,
  submitCommercePurchaseDocument,
  type CommerceCommercialGroup,
  type CommerceInventoryPostingsRead,
  type CommercePaymentPlansRead,
  type CommercePaymentsRead,
  type CommercePurchaseDocument,
  type CommercePurchaseHistoryItem,
  type CommercePurchaseHistoryPage,
  type CommercePurchaseStatusEventsRead,
  type CommercePurchaseTimelinePage,
  type CommerceQuotationsRead,
  type CommerceReceiptsRead,
  type CommerceReturnsRead,
  type CommerceWorkflowInstancePage,
  type CommerceWorkflowInstanceStatus,
  type CommerceWorkflowStepStatus,
} from '@/lib/commerce-api';
import {
  fetchCommercePendingDecisions,
  type CommercePendingDecisionItem,
} from '@/lib/commerce-pending-api';
import { toPersianDigits } from '@/lib/calendar-api';
import {
  commerceActionErrorMessage,
  commerceClosureRefusalLabel,
  commerceDateLabel,
  commercePurchaseAuditActionLabel,
  commerceDocumentStatusLabel,
  commerceDisplayName,
  commerceDocumentKindLabel,
  commerceHistoryOutcomeLabel,
  commerceHistorySourceLabel,
  commerceInstantLabel,
  commerceMoneyLabel,
  commercePurchaseHistoryItemLabel,
} from '@/lib/commerce-labels';
import { decimalDisplayLabel } from '@/lib/commerce-decimals';
import {
  CommerceCard,
  CommerceDocumentStatusBadge,
  CommerceFeedback,
  CommercePageHeading,
  CommercePaymentStatusBadge,
  CommerceReceivingStatusBadge,
  CommerceReturnStateBadge,
} from './commerce-ui';
import { CommerceConfirmDialog } from './CommerceConfirmDialog';
import { CommercePurchaseLinesTable } from './purchase/CommercePurchaseLinesTable';
import { CommerceCommercialSection } from './purchase/CommerceCommercialSection';
import { CommercePaymentPlansSection } from './purchase/CommercePaymentPlansSection';
import { CommercePaymentsSection } from './purchase/CommercePaymentsSection';
import { CommerceQuotationsSection } from './purchase/CommerceQuotationsSection';
import { CommerceReceiptsSection } from './purchase/CommerceReceiptsSection';
import { CommerceReturnsSection } from './purchase/CommerceReturnsSection';
import { CommerceWorkflowStepDecisionPanel } from './purchase/CommerceWorkflowStepDecisionPanel';
import { initialSectionState, type SectionState } from './purchase/section-state';

/**
 * PHASE UI-2: Purchase Detail — `/home/commerce/purchases/[id]`, the CENTRAL workspace
 * for one document (UI-0 §10). NOT a giant CRUD page: the header answers identity and
 * state, then every operational domain lives behind its own tab with its OWN loading,
 * error and empty state — so a failed payments read never blanks a document the user can
 * otherwise understand (UI-2 §28), and a mutation refetches only the section it changed.
 *
 * PHASE W3: the «رویداد‌ها» tab now renders TWO REAL HISTORIES — the append-only
 * status-transition events (`GET …/status-events`) and the platform audit
 * timeline (`GET …/timeline`, paginated). A failed audit read is an error state,
 * never an empty list; no event is built from other sections' reads. The
 * completion act (`تکمیل و بستن سند`, `commerce.manage`) confirms, then posts and
 * renders the server's machine-readable refusal reasons on a 409. Lifecycle
 * dimensions stay independent — document status, payment projection, receiving
 * projection, returns, commercial, workflow — and are never collapsed into one
 * global status. The workflow run rendered on the overview comes from the §11 read
 * (`workflow-instances?subjectId=`), exactly as persisted; the WORKFLOW_STEP decision
 * panel (UI-6) posts only `{decision, comment?}` and never an actor.
 *
 * PHASE UI-5 (§9/§11): the header now also answers «چه کاری می‌توانم انجام دهم؟». When the
 * page's own approvals read reports a PENDING commercial record assigned to the session
 * user and the session holds `commerce.approve`, one callout states it and opens the
 * Commercial tab — no extra request, no invented assignee, and the decision is still
 * registered only in the one decision panel.
 */

const DETAIL_BASE = '/home/commerce/purchases';
const LIST_BASE = '/home/commerce/purchases';

type TabId =
  | 'overview'
  | 'lines'
  | 'commercial'
  | 'quotations'
  | 'payments'
  | 'payment-plans'
  | 'receipts'
  | 'returns'
  | 'events';

const TABS: ReadonlyArray<{ id: TabId; label: string }> = [
  { id: 'overview', label: 'خلاصه' },
  { id: 'lines', label: 'ردیف‌ها' },
  { id: 'commercial', label: 'بازرگانی' },
  // PHASE GAP-6: the price-quotation trail — استعلام/پیش‌فاکتور و تأیید قیمت.
  { id: 'quotations', label: 'استعلام‌ها' },
  { id: 'payments', label: 'پرداخت‌ها' },
  // PAYMENT PLAN: دستور پرداخت / رژیم پرداخت — what was ORDERED to be paid,
  // separate from the history tab that records what WAS paid.
  { id: 'payment-plans', label: 'دستور‌های پرداخت' },
  { id: 'receipts', label: 'دریافت‌ها' },
  { id: 'returns', label: 'مرجوعی‌ها' },
  { id: 'events', label: 'رویداد‌ها' },
];

type SectionKey =
  | 'payments'
  | 'paymentPlans'
  | 'quotations'
  | 'receipts'
  | 'returns'
  | 'assignments'
  | 'approvals'
  | 'groups'
  | 'postings'
  | 'workflow'
  | 'statusEvents'
  | 'timeline'
  | 'history';

interface DetailSections {
  payments: SectionState<CommercePaymentsRead>;
  paymentPlans: SectionState<CommercePaymentPlansRead>;
  quotations: SectionState<CommerceQuotationsRead>;
  receipts: SectionState<CommerceReceiptsRead>;
  returns: SectionState<CommerceReturnsRead>;
  // W2-C: this document's Commerce→Inventory posting rows — the integration's
  // own durable state (PENDING/POSTED/FAILED), not a derived guess.
  postings: SectionState<CommerceInventoryPostingsRead>;
  // UI-6: the document's workflow runs (`subjectId = documentId`, server-side
  // scoped to PURCHASE_DOCUMENT subjects) — the run + its steps as persisted.
  workflow: SectionState<CommerceWorkflowInstancePage>;
  assignments: SectionState<Awaited<ReturnType<typeof fetchCommerceAssignments>>>;
  approvals: SectionState<Awaited<ReturnType<typeof fetchCommerceCommercialApprovals>>>;
  groups: SectionState<CommerceCommercialGroup[]>;
  // PHASE W3: the two REAL histories behind «رویداد‌ها» — the append-only
  // status transitions and the platform audit timeline. Neither is fabricated
  // from other sections' reads.
  statusEvents: SectionState<CommercePurchaseStatusEventsRead>;
  timeline: SectionState<CommercePurchaseTimelinePage>;
  // PHASE W3.2: the unified traceability stream — status, audit and posting
  // diagnostics in one paged, filterable view. `coverage` names degraded
  // sources; a partial answer is never rendered as complete.
  history: SectionState<CommercePurchaseHistoryPage>;
}

function freshSections(): DetailSections {
  return {
    payments: initialSectionState(),
    paymentPlans: initialSectionState(),
    quotations: initialSectionState(),
    receipts: initialSectionState(),
    returns: initialSectionState(),
    postings: initialSectionState(),
    workflow: initialSectionState(),
    assignments: initialSectionState(),
    approvals: initialSectionState(),
    groups: initialSectionState(),
    statusEvents: initialSectionState(),
    timeline: initialSectionState(),
    history: initialSectionState(),
  };
}

/** Run and step statuses, verbatim members of the server's closed vocabularies. */
const WORKFLOW_RUN_STATUS_LABELS: Record<CommerceWorkflowInstanceStatus, string> = {
  RUNNING: 'در حال اجرا',
  APPROVED: 'تأیید‌شده',
  REJECTED: 'رد‌شده',
  CANCELLED: 'لغو‌شده',
  EXPIRED: 'منقضی',
};
const WORKFLOW_STEP_STATUS_LABELS: Record<CommerceWorkflowStepStatus, string> = {
  PENDING: 'در انتظار تصمیم',
  APPROVED: 'تأیید‌شده',
  REJECTED: 'رد‌شده',
  SKIPPED: 'نادیده‌گرفته‌شده',
  DELEGATED: 'واگذار‌شده',
};

/** What the document's own status means, in one honest sentence — no actors invented. */
function documentStatusHint(status: string): string {
  if (status === 'DRAFT') return 'پیش‌نویس است و تا زمان ارسال قابل ویرایش می‌ماند.';
  if (status === 'SUBMITTED') return 'ارسال شده و در انتظار تصمیم است.';
  if (status === 'APPROVED') return 'تصمیم مثبت برای این سند ثبت شده است.';
  if (status === 'REJECTED') return 'تصمیم منفی برای این سند ثبت شده است.';
  if (status === 'CANCELLED') return 'این سند لغو شده است.';
  if (status === 'CLOSED') return 'این سند بسته شده است.';
  return '';
}

export function CommercePurchaseDetailView({
  documentId,
  decisionId = null,
}: {
  documentId: string;
  /** `?decision=<approvalId>` — the My Tasks deep link into the decision panel (§17). */
  decisionId?: string | null;
}) {
  const { user, isAuthenticated } = useAuth();
  const rbac = useCorePermissions(isAuthenticated);

  const enforcePermissions = !rbac.isLoading && !rbac.error;
  const canRead = !enforcePermissions || rbac.permissions.includes('commerce.read');
  const canManage = rbac.permissions.includes('commerce.manage');
  const canApprove = rbac.permissions.includes('commerce.approve') && canRead;
  // PHASE GAP-6: recording/deciding quotations answers `commerce.commercial.manage` —
  // the same grant the two write routes gate on; fail-open only while RBAC is unknown,
  // exactly like `canRead` (the server remains the enforcement point).
  const canQuote = !enforcePermissions || rbac.permissions.includes('commerce.commercial.manage');

  const [purchase, setPurchase] = React.useState<CommercePurchaseDocument | null>(null);
  const [docStatus, setDocStatus] = React.useState<'loading' | 'ready' | 'error'>('loading');
  const [docError, setDocError] = React.useState<string | null>(null);
  const [docToken, setDocToken] = React.useState(0);
  // Live invalidation: another actor's routing/decision on THIS document lands as a
  // frame on the inbox channel; re-running the authorized reads is the refresh.
  const inboxVersion = useRealtimeVersion('inbox');
  // Record-change re-arm happens here, synchronously during render (guarded by
  // the previous id) — never in the effect body
  // (`react-hooks/set-state-in-effect`): the effect below only settles. First
  // mount is covered by the initial `docStatus: 'loading'`; retries re-arm in
  // their handlers below.
  const [prevDocumentId, setPrevDocumentId] = React.useState(documentId);
  if (prevDocumentId !== documentId) {
    setPrevDocumentId(documentId);
    setDocStatus('loading');
    setDocError(null);
  }

  const [sections, setSections] = React.useState<DetailSections>(freshSections);
  const [tokens, setTokens] = React.useState<Record<SectionKey, number>>({
    payments: 0,
    paymentPlans: 0,
    quotations: 0,
    receipts: 0,
    returns: 0,
    postings: 0,
    workflow: 0,
    assignments: 0,
    approvals: 0,
    groups: 0,
    statusEvents: 0,
    timeline: 0,
    history: 0,
  });

  // The My Tasks deep link (`?decision=<approvalId>`) lands the user straight in the
  // Commercial tab: the decision panel lives there behind conditional tab rendering, so
  // opening on 'overview' would leave the deep link staring at a page whose panel never
  // mounts. Without the parameter the entry point stays the overview (browser QA run3).
  const [activeTab, setActiveTab] = React.useState<TabId>(
    decisionId ? 'commercial' : 'overview'
  );
  const tabRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const [commercialOpen, setCommercialOpen] = React.useState(false);
  // PHASE W3: the events tab's two histories load only when the tab is opened.
  const [eventsOpen, setEventsOpen] = React.useState(false);
  const [timelinePage, setTimelinePage] = React.useState(1);
  // PHASE W3.2: unified history — server-side filters plus the expanded row.
  const [historyPage, setHistoryPage] = React.useState(1);
  const [historySource, setHistorySource] = React.useState<'' | 'status' | 'audit' | 'posting'>(
    ''
  );
  const [historyOutcome, setHistoryOutcome] = React.useState<
    '' | 'succeeded' | 'failed' | 'pending'
  >('');
  // W4-E: the remaining server-supported filters — action code, actor id and
  // the occurredAt window. They ride the same request as the chip filters,
  // so the list, the counts and the export always describe one set.
  const [historyAction, setHistoryAction] = React.useState('');
  const [historyActorId, setHistoryActorId] = React.useState('');
  const [historyFrom, setHistoryFrom] = React.useState('');
  const [historyTo, setHistoryTo] = React.useState('');
  const [expandedHistoryId, setExpandedHistoryId] = React.useState<string | null>(null);
  const [historyExporting, setHistoryExporting] = React.useState(false);
  const [historyExportNote, setHistoryExportNote] = React.useState<string | null>(null);

  const [confirmSubmit, setConfirmSubmit] = React.useState(false);
  const [submitPending, setSubmitPending] = React.useState(false);
  // PHASE GAP-6 follow-up (reactivation): REJECTED → DRAFT, behind the same confirm
  // discipline as submit — the act is irreversible in the forward direction only
  // (a reopened document must be re-submitted and may be rejected again).
  const [confirmReopen, setConfirmReopen] = React.useState(false);
  const [reopenPending, setReopenPending] = React.useState(false);
  // PHASE W3: the completion act — same confirm discipline as submit/reopen,
  // plus the machine-readable refusal reasons the server returns on a 409.
  const [confirmClose, setConfirmClose] = React.useState(false);
  const [closePending, setClosePending] = React.useState(false);
  const [closeRefusals, setCloseRefusals] = React.useState<string[]>([]);
  // W2-C: the posting id whose retry is in flight — a second click while the
  // request runs is impossible (the button disables), matching the idempotent
  // backend.
  const [retryingPostingId, setRetryingPostingId] = React.useState<string | null>(null);
  /**
   * UI-6 (C2/GAP-1): the caller's pending-decision inbox — the SERVER-AUTHORITATIVE
   * list of what this user may decide. Fetched once per document for approvers
   * only: it is how a `?decision=<stepInstanceId>` deep link is recognised as a
   * WORKFLOW_STEP (the commercial panel owns approval ids), and how the header
   * can say «تصمیم گردش‌کار در انتظار شماست» without inventing an assignee.
   */
  const [inbox, setInbox] = React.useState<CommercePendingDecisionItem[] | null>(null);
  /** The WORKFLOW_STEP decision workspace, open for one step at a time. */
  const [wfDecision, setWfDecision] = React.useState<{
    instanceId: string;
    stepInstanceId: string;
    stepName: string | null;
  } | null>(null);
  /** The `?decision=` id already resolved against the inbox (deep-link guard). */
  const [appliedWfDecisionId, setAppliedWfDecisionId] = React.useState<string | null>(null);
  /** Bumped after a recorded step decision so the inbox re-reads. */
  const [inboxToken, setInboxToken] = React.useState(0);
  const [feedback, setFeedback] = React.useState<{
    message: string;
    tone: 'ok' | 'danger';
  } | null>(null);

  const reloadSection = React.useCallback((key: SectionKey) => {
    setTokens((prev) => ({ ...prev, [key]: prev[key] + 1 }));
    // The section re-arm that used to run inside the loader effect (one render
    // later, `react-hooks/set-state-in-effect`) now happens in the SAME event
    // commit that requests the refetch: clear a stale error when data exists,
    // or return to the loading skeleton when the section never loaded.
    setSections((prev) => ({
      ...prev,
      [key]: prev[key].data
        ? { ...prev[key], error: null }
        : { status: 'loading', data: null, error: null },
    }));
  }, []);

  // The PRIMARY read. Its failure replaces the page (there is nothing to render); every
  // other failure stays inside its own section.
  React.useEffect(() => {
    if (!isAuthenticated || rbac.isLoading || !canRead) return;
    let active = true;

    fetchCommercePurchaseDocument(documentId)
      .then((loaded) => {
        if (!active) return;
        setPurchase(loaded);
        setDocStatus('ready');
      })
      .catch((err: unknown) => {
        if (!active) return;
        setDocError(commerceActionErrorMessage(err, 'دریافت سند درخواست خرید با خطا مواجه شد.'));
        setDocStatus('error');
      });

    return () => {
      active = false;
    };
  }, [isAuthenticated, rbac.isLoading, canRead, documentId, docToken, inboxVersion]);

  /**
   * One targeted loader per section. On a refetch the previous data is KEPT (only the
   * error clears — armed by `reloadSection` in the requesting handler) so a section never
   * blanks while reloading; a FIRST failure becomes the section's own error state, and a
   * later failure keeps the last good data with the message recorded. This callback only
   * starts the read and settles it — no synchronous setters.
   */
  const runSection = React.useCallback(
    <K extends SectionKey>(
      key: K,
      isActive: () => boolean,
      loader: () => Promise<DetailSections[K]['data']>
    ) => {
      loader()
        .then((data) => {
          if (!isActive()) return;
          setSections((prev) => ({ ...prev, [key]: { status: 'ready', data, error: null } }));
        })
        .catch((err: unknown) => {
          if (!isActive()) return;
          const message = commerceActionErrorMessage(
            err,
            'دریافت اطلاعات این بخش با خطا مواجه شد.'
          );
          setSections((prev) => ({
            ...prev,
            [key]: prev[key].data
              ? { status: 'ready', data: prev[key].data, error: message }
              : { status: 'error', data: null, error: message },
          }));
        });
    },
    []
  );

  React.useEffect(() => {
    if (docStatus !== 'ready') return;
    let active = true;
    const isActive = () => active;
    runSection('payments', isActive, () => fetchCommercePayments(documentId, { pageSize: 100 }));
    runSection('paymentPlans', isActive, () => fetchCommercePaymentPlans(documentId));
    runSection('quotations', isActive, () => fetchCommerceQuotations(documentId));
    return () => {
      active = false;
    };
  }, [docStatus, documentId, tokens.payments, tokens.paymentPlans, tokens.quotations, runSection, inboxVersion]);

  React.useEffect(() => {
    if (docStatus !== 'ready') return;
    let active = true;
    const isActive = () => active;
    runSection('receipts', isActive, () => fetchCommerceReceipts(documentId));
    runSection('postings', isActive, () => fetchCommerceInventoryPostings());
    // The document's own workflow runs (subjectId is a DOCUMENT id server-side).
    // Line-scoped runs keep a line subject and surface through the inbox instead.
    runSection('workflow', isActive, () =>
      fetchCommerceWorkflowInstances({ subjectId: documentId, pageSize: 20 })
    );
    return () => {
      active = false;
    };
  }, [docStatus, documentId, tokens.receipts, tokens.postings, tokens.workflow, runSection, inboxVersion]);

  React.useEffect(() => {
    if (docStatus !== 'ready') return;
    let active = true;
    const isActive = () => active;
    runSection('returns', isActive, () => fetchCommerceReturns(documentId));
    return () => {
      active = false;
    };
  }, [docStatus, documentId, tokens.returns, runSection, inboxVersion]);

  React.useEffect(() => {
    if (docStatus !== 'ready') return;
    let active = true;
    const isActive = () => active;
    runSection('assignments', isActive, () => fetchCommerceAssignments(documentId));
    runSection('approvals', isActive, () => fetchCommerceCommercialApprovals(documentId));
    return () => {
      active = false;
    };
  }, [docStatus, documentId, tokens.assignments, tokens.approvals, runSection, inboxVersion]);

  // The caller's actionable-decision inbox — approvers only, one bounded read.
  // It is BOTH the header callout's source and the resolver that tells a
  // `?decision=` deep link naming a step INSTANCE apart from an approval id.
  React.useEffect(() => {
    if (docStatus !== 'ready' || !canApprove) return;
    let active = true;
    fetchCommercePendingDecisions({ pageSize: 100 })
      .then((page) => {
        if (active) setInbox(page.items);
      })
      .catch(() => {
        // The inbox failing never blanks the page: callout and deep link simply
        // do not decorate, exactly like an approvals read that errored.
        if (active) setInbox(null);
      });
    return () => {
      active = false;
    };
  }, [docStatus, canApprove, inboxToken, inboxVersion]);

  // Groups are read ONLY when the commercial tab has actually been opened and the caller
  // may manage — a bounded read for the assign form, never a page-wide prefetch.
  React.useEffect(() => {
    if (docStatus !== 'ready' || !commercialOpen || !canManage) return;
    let active = true;
    const isActive = () => active;
    runSection('groups', isActive, async () => {
      const page = await fetchCommerceCommercialGroups({ pageSize: 100 });
      return page.items;
    });
    return () => {
      active = false;
    };
  }, [docStatus, commercialOpen, canManage, tokens.groups, runSection, inboxVersion]);

  // PHASE W3: the events tab's histories — status events (append-only
  // transitions) and the audit timeline (platform contract, paginated). Both
  // lazy: no read is spent on a tab the user never opens.
  React.useEffect(() => {
    if (docStatus !== 'ready' || !eventsOpen) return;
    let active = true;
    const isActive = () => active;
    runSection('statusEvents', isActive, () => fetchCommercePurchaseStatusEvents(documentId));
    runSection('timeline', isActive, () =>
      fetchCommercePurchaseTimeline(documentId, { page: timelinePage, pageSize: 20 })
    );
    // W3.2: the aggregated stream — filters are sent to the server, never
    // applied client-side over an unbounded list.
    runSection('history', isActive, () =>
      fetchCommercePurchaseHistory(documentId, {
        page: historyPage,
        pageSize: 25,
        ...(historySource ? { sources: historySource } : {}),
        ...(historyOutcome ? { outcome: historyOutcome } : {}),
        ...(historyAction.trim() ? { action: historyAction.trim() } : {}),
        ...(historyActorId.trim() ? { actorId: historyActorId.trim() } : {}),
        ...(historyFrom ? { from: new Date(historyFrom).toISOString() } : {}),
        ...(historyTo ? { to: new Date(historyTo).toISOString() } : {}),
      })
    );
    return () => {
      active = false;
    };
  }, [
    docStatus,
    eventsOpen,
    documentId,
    timelinePage,
    historyPage,
    historySource,
    historyOutcome,
    historyAction,
    historyActorId,
    historyFrom,
    historyTo,
    tokens.statusEvents,
    tokens.timeline,
    tokens.history,
    runSection,
  ]);

  // W3.2 export: page through the CURRENT filtered stream and download what
  // the server actually answers — never a client-side reconstruction. The
  // 1000-row cap is stated on screen when it binds, so a truncated file is
  // always an announced one.
  const HISTORY_EXPORT_CAP = 1000;
  const exportHistory = React.useCallback(async () => {
    setHistoryExporting(true);
    setHistoryExportNote(null);
    try {
      const filters = {
        ...(historySource ? { sources: historySource } : {}),
        ...(historyOutcome ? { outcome: historyOutcome } : {}),
        ...(historyAction.trim() ? { action: historyAction.trim() } : {}),
        ...(historyActorId.trim() ? { actorId: historyActorId.trim() } : {}),
        ...(historyFrom ? { from: new Date(historyFrom).toISOString() } : {}),
        ...(historyTo ? { to: new Date(historyTo).toISOString() } : {}),
      };
      const items: CommercePurchaseHistoryItem[] = [];
      let total = Number.POSITIVE_INFINITY;
      let coverage: CommercePurchaseHistoryPage['coverage'] | null = null;
      for (let page = 1; items.length < total && items.length < HISTORY_EXPORT_CAP; page += 1) {
        const result = await fetchCommercePurchaseHistory(documentId, {
          page,
          pageSize: 100,
          ...filters,
        });
        items.push(...result.items);
        total = result.total;
        coverage = result.coverage;
        if (result.items.length === 0) break;
      }
      // W4-E: two protections the quote-escape alone never gave. Cells a
      // spreadsheet would parse as a formula — a leading `=`, `+`, `-`, `@`,
      // or one reached through whitespace/control characters — are prefixed
      // with a single quote (the stored value itself is untouched). And the
      // file carries its coverage manifest as `#`-prefixed rows, so a
      // truncated or degraded source is part of the artifact, not an aside.
      // FL-3: that first protection is the shared `@/lib/csv` boundary now, so
      // this export and the three other CSV writers cannot drift apart.
      const manifest = [
        '# purchase-history-export',
        '# coverage.statusEvents.complete=' + String(coverage?.statusEvents.complete ?? false),
        coverage?.audit.status === 'unavailable'
          ? '# coverage.audit=unavailable:' + coverage.audit.code
          : '# coverage.audit=ok;truncatedFamilies=' +
            ((coverage?.audit.status === 'ok' ? coverage.audit.truncatedFamilies : []).join('|') || 'none') +
            (coverage?.audit.status === 'ok'
              ? ';eventsRead=' + coverage.audit.eventsRead +
                ';maxCorrelatedIds=' + coverage.audit.bounds.maxCorrelatedIds +
                ';maxPagesPerResource=' + coverage.audit.bounds.maxPagesPerResource
              : ''),
        '# coverage.postings=ok',
        '# rows=' + items.length + ';serverTotal=' +
          (Number.isFinite(total) ? total : 'unknown') + ';rowCap=' + HISTORY_EXPORT_CAP,
      ];
      const header = [
        'occurredAt',
        'source',
        'action',
        'actorUserId',
        'actorName',
        'outcome',
        'fromStatus',
        'toStatus',
        'resource',
        'resourceId',
        'postingStatus',
        'attemptNo',
        'attempts',
        'lastError',
        'movementId',
        'reason',
      ];
      const lines = items.map((item) =>
        [
          item.occurredAt,
          item.source,
          item.action,
          item.actorUserId,
          item.actorProfile
            ? [item.actorProfile.firstName, item.actorProfile.lastName]
                .filter((part): part is string => typeof part === 'string' && part.length > 0)
                .join(' ') || null
            : null,
          item.outcome,
          item.fromStatus,
          item.toStatus,
          item.resource,
          item.resourceId,
          item.postingStatus,
          item.attemptNo,
          item.attempts,
          item.lastError,
          item.movementId,
          item.reason,
        ]
          .map(csvCell)
          .join(',')
      );
      const blob = new Blob(['﻿' + [...manifest, header.join(','), ...lines].join('\n')], {
        type: 'text/csv;charset=utf-8',
      });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = `purchase-${documentId}-history.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
      const partial =
        items.length < total ||
        coverage?.audit.status === 'unavailable' ||
        (coverage?.audit.status === 'ok' && coverage.audit.truncatedFamilies.length > 0);
      if (items.length < total) {
        setHistoryExportNote(
          `خروجی به ${toPersianDigits(items.length)} رویداد اول محدود شد (کل: ${toPersianDigits(total)}).`
        );
      } else if (partial) {
        setHistoryExportNote(
          'خروجی ناقص است: بخشی از منابع در دسترس نبود یا محدود شد (manifest داخل فایل).'
        );
      }
    } catch {
      setHistoryExportNote('دریافت خروجی تاریخچه ناموفق بود.');
    } finally {
      setHistoryExporting(false);
    }
  }, [documentId, historySource, historyOutcome, historyAction, historyActorId, historyFrom, historyTo]);

  const handleTabChange = React.useCallback((next: TabId) => {
    setActiveTab(next);
    if (next === 'commercial') setCommercialOpen(true);
    if (next === 'events') setEventsOpen(true);
  }, []);

  /** WAI-ARIA tabs, RTL-aware: ArrowLeft advances in RTL (the shell's own convention). */
  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, index: number) => {
    const isRtl = window.document.documentElement.getAttribute('dir') === 'rtl';
    const forward = isRtl ? 'ArrowLeft' : 'ArrowRight';
    const backward = isRtl ? 'ArrowRight' : 'ArrowLeft';
    let next: number | null = null;
    if (event.key === forward) next = (index + 1) % TABS.length;
    else if (event.key === backward) next = (index - 1 + TABS.length) % TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = TABS.length - 1;
    if (next === null) return;
    event.preventDefault();
    handleTabChange(TABS[next].id);
    tabRefs.current[next]?.focus();
  };

  const handleSubmit = async () => {
    if (submitPending) return;
    setConfirmSubmit(false);
    setSubmitPending(true);
    setFeedback(null);
    try {
      const submitted = await submitCommercePurchaseDocument(documentId);
      setFeedback({ message: 'درخواست خرید ارسال شد.', tone: 'ok' });
      setPurchase(submitted);
      /*
       * PHASE UI-5 (§7/§29): SUBMIT HAS CONSEQUENCES OUTSIDE THE DOCUMENT. The server routes
       * the lines and runs the configured commercial activation in the same write, so the
       * approvals this page renders were just created — a header that kept the pre-submit
       * reads would tell the approver «تأیید بازرگانی ثبت نشده است» about a decision that
       * exists, and would hide the callout that says it is theirs. Only the two sections the
       * submit actually changes are refetched; it is still a targeted invalidation.
       */
      reloadSection('assignments');
      reloadSection('approvals');
    } catch (err: unknown) {
      setFeedback({
        message: commerceActionErrorMessage(err, 'ارسال سند انجام نشد؛ وضعیت را باز‌خوانی کنید.'),
        tone: 'danger',
      });
      // Re-arm the primary read in the same commit as the token bump (the
      // removed in-effect setters used to establish this state one render later).
      setDocStatus('loading');
      setDocError(null);
      setDocToken((token) => token + 1);
    } finally {
      setSubmitPending(false);
    }
  };

  /**
   * PHASE GAP-6 follow-up (reactivation): THE ONE ROUTE OUT OF REJECTED. The server
   * records the act in the audit trail (the rejection itself is never erased) and lands
   * the document back in DRAFT — the response IS the new state, so the badge flips
   * without a second read; on failure the primary read re-arms, exactly like submit.
   */
  const handleReopen = async () => {
    if (reopenPending) return;
    setConfirmReopen(false);
    setReopenPending(true);
    setFeedback(null);
    try {
      const reopened = await reopenCommercePurchaseDocument(documentId);
      setFeedback({ message: 'سند به پیش‌نویس بازگردانده شد.', tone: 'ok' });
      setPurchase(reopened);
    } catch (err: unknown) {
      setFeedback({
        message: commerceActionErrorMessage(
          err,
          'بازگردانی سند انجام نشد؛ وضعیت را باز‌خوانی کنید.'
        ),
        tone: 'danger',
      });
      // Re-arm the primary read in the same commit as the token bump (see submit).
      setDocStatus('loading');
      setDocError(null);
      setDocToken((token) => token + 1);
    } finally {
      setReopenPending(false);
    }
  };

  /**
   * PHASE W3: THE COMPLETION ACT — `POST …/close`, `commerce.manage`-gated on the
   * server. The response IS the document (same projection as GET), so the badge
   * flips only on success. A 409 carries the evaluator's machine-readable
   * `reasons`; each is rendered beside its Persian label so the user sees exactly
   * which fulfilment/settlement fact blocks the close.
   */
  const handleClose = async () => {
    if (closePending) return;
    setConfirmClose(false);
    setClosePending(true);
    setFeedback(null);
    setCloseRefusals([]);
    try {
      const closed = await closeCommercePurchaseDocument(documentId);
      setFeedback({ message: 'سند درخواست خرید تکمیل و بسته شد.', tone: 'ok' });
      setPurchase(closed);
      // The close wrote a status event and an audit row — refresh the two
      // histories plus the postings view, never the whole page.
      reloadSection('statusEvents');
      reloadSection('timeline');
    } catch (err: unknown) {
      const reasons =
        err instanceof CoreApiError &&
        err.status === 409 &&
        err.details &&
        typeof err.details === 'object' &&
        Array.isArray((err.details as { reasons?: unknown }).reasons)
          ? (err.details as { reasons: Array<{ code?: unknown; detail?: unknown }> }).reasons.map(
              (reason) =>
                `${commerceClosureRefusalLabel(typeof reason.code === 'string' ? reason.code : '')}` +
                (typeof reason.detail === 'string' && reason.detail ? ` — ${reason.detail}` : '')
            )
          : [];
      setCloseRefusals(reasons);
      setFeedback({
        message: commerceActionErrorMessage(err, 'بستن سند انجام نشد؛ وضعیت را باز‌خوانی کنید.'),
        tone: 'danger',
      });
      setDocStatus('loading');
      setDocError(null);
      setDocToken((token) => token + 1);
    } finally {
      setClosePending(false);
    }
  };

  if (rbac.isLoading) {
    return <CoreLoading lines={6} />;
  }

  if (!canRead) {
    return (
      <CoreForbidden message="برای مشاهدهٔ سند درخواست خرید به مجوز commerce.read نیاز دارید." />
    );
  }

  if (docStatus === 'loading' && purchase === null) {
    return <CoreLoading lines={6} />;
  }

  if (docStatus === 'error' && purchase === null) {
    return (
      <div data-testid="commerce-purchase-detail-error">
        <CommercePageHeading title="سند درخواست خرید" />
        <CoreError
          message={docError ?? 'خطا'}
          onRetry={() => {
            setDocStatus('loading');
            setDocError(null);
            setDocToken((t) => t + 1);
          }}
        />
        <Link
          href={LIST_BASE}
          className="mt-4 inline-block text-sm font-medium text-primary underline-offset-4 hover:underline"
        >
          بازگشت به فهرست
        </Link>
      </div>
    );
  }

  if (!purchase) return <CoreLoading lines={6} />;

  const isDraft = purchase.status === 'DRAFT';
  // Reactivation: only a REJECTED document has the reopen act (the one exit edge).
  const isRejected = purchase.status === 'REJECTED';
  const lineCount = purchase.lines.length;

  /**
   * PHASE UI-5 (§9/§11): THE OBVIOUS NEXT ACTION. The commercial approvals read this page
   * already performs (one document-scoped call, the SAME one the Commercial tab renders)
   * states which PENDING records the activation assigned to THIS user — the exact filter
   * the decision route enforces server-side. When at least one exists, the header says so
   * and opens the Commercial tab; the panel itself stays the one place a decision is
   * registered. A reader without `commerce.approve` sees nothing, and a document with no
   * pending decision for this user gains no decoration.
   */
  const myPendingApprovals =
    canApprove && sections.approvals.status === 'ready' && sections.approvals.data
      ? pendingApprovalsForUser(
          sections.approvals.data.approvals,
          user?.userId ?? user?.sub ?? null
        )
      : [];

  /**
   * PHASE UI-6 (C2/GAP-1): the OTHER decision system. The inbox is the server's
   * own list of actionable WORKFLOW_STEP rows; narrowing it to this document's
   * id gives «تصمیم گردش‌کار در انتظار شماست» with no invented assignee — the
   * same authority the DECIDE route re-checks when the panel posts.
   */
  const myPendingSteps = inbox
    ? inbox.filter(
        (item) => item.kind === 'WORKFLOW_STEP' && item.purchaseDocumentId === documentId
      )
    : [];

  /**
   * The My Tasks deep link names the actionable record's own id — an approval id
   * for COMMERCIAL_APPROVAL cards, the STEP INSTANCE id for WORKFLOW_STEP ones.
   * The commercial section owns the first kind; the second resolves HERE once
   * the inbox has landed (a step id can never match an approval), guarded by the
   * already-applied marker — the same render-time pattern the section uses.
   * (The marker's `useState` is declared with the other hooks, before the early
   * returns — this render guard only READS and SETS it.)
   */
  if (decisionId && appliedWfDecisionId !== decisionId && inbox !== null) {
    const stepItem = inbox.find(
      (item) =>
        item.kind === 'WORKFLOW_STEP' &&
        item.id === decisionId &&
        item.purchaseDocumentId === documentId &&
        item.workflowInstanceId !== null
    );
    setAppliedWfDecisionId(decisionId);
    if (stepItem && stepItem.workflowInstanceId) {
      setWfDecision({
        instanceId: stepItem.workflowInstanceId,
        stepInstanceId: stepItem.id,
        stepName: stepItem.stepName,
      });
    }
  }

  return (
    <div data-testid="commerce-purchase-detail">
      <CommercePageHeading
        title="سند درخواست خرید"
        actions={
          <>
            <Link
              href={LIST_BASE}
              data-testid="commerce-detail-back"
              className="inline-flex h-10 items-center gap-1 rounded-xl border border-border px-3 text-sm text-foreground transition hover:bg-secondary"
            >
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
              بازگشت به فهرست درخواست‌ها
            </Link>
            {isDraft && canManage && (
              <>
                <Link
                  href={`${DETAIL_BASE}/new?edit=${encodeURIComponent(documentId)}`}
                  data-testid="commerce-detail-edit"
                  className="inline-flex h-10 items-center rounded-xl border border-border px-3 text-sm text-foreground transition hover:bg-secondary"
                >
                  ویرایش پیش‌نویس
                </Link>
                <Button
                  type="button"
                  onClick={() => setConfirmSubmit(true)}
                  disabled={submitPending}
                  aria-busy={submitPending}
                  data-testid="commerce-detail-submit"
                >
                  {submitPending ? 'در حال ارسال…' : 'ارسال درخواست'}
                </Button>
              </>
            )}
            {/* PHASE W3: the completion act. Shown for every non-CLOSED
                document a `commerce.manage` user views — whether the transition
                is permitted is the server's published-policy + eligibility
                answer, never this page's guess. */}
            {canManage && purchase.status !== 'CLOSED' && (
              <Button
                type="button"
                onClick={() => setConfirmClose(true)}
                disabled={closePending}
                aria-busy={closePending}
                data-testid="commerce-detail-close"
              >
                {closePending ? 'در حال تکمیل…' : 'تکمیل و بستن سند'}
              </Button>
            )}
            {isRejected && canManage && (
              <Button
                type="button"
                onClick={() => setConfirmReopen(true)}
                disabled={reopenPending}
                aria-busy={reopenPending}
                data-testid="commerce-detail-reopen"
              >
                {reopenPending ? 'در حال بازگردانی…' : 'بازگردانی به پیش‌نویس'}
              </Button>
            )}
          </>
        }
      />

      <CommerceCard testId="commerce-detail-identity" className="mb-6">
        <div className="flex flex-wrap items-center gap-3">
          <span
            dir="ltr"
            data-testid="commerce-detail-number"
            className="rounded-md bg-muted px-2 py-0.5 text-sm text-foreground"
          >
            {purchase.documentNumber}
          </span>
          <CommerceDocumentStatusBadge status={purchase.status} />
          <span className="text-sm text-muted-foreground">
            {commerceDocumentKindLabel(purchase.kind)}
          </span>
          {purchase.editable && (
            <span className="text-xs text-muted-foreground">قابل ویرایش (پیش‌نویس)</span>
          )}
        </div>
        <p className="mt-2 text-xs text-muted-foreground">{documentStatusHint(purchase.status)}</p>

        {myPendingApprovals.length > 0 && (
          <div
            data-testid="commerce-detail-pending-decision"
            className="mt-3 flex flex-col gap-2 rounded-xl border border-primary/30 bg-primary/5 px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
          >
            <p className="text-sm text-foreground">
              {toPersianDigits(myPendingApprovals.length)} تصمیم بازرگانی در انتظار شماست.
            </p>
            <Button
              type="button"
              onClick={() => handleTabChange('commercial')}
              data-testid="commerce-detail-pending-decision-open"
              className="h-9 w-fit text-xs"
            >
              بررسی و تصمیم‌گیری
            </Button>
          </div>
        )}

        {myPendingSteps.length > 0 && (
          <div
            data-testid="commerce-detail-pending-workflow"
            className="mt-3 flex flex-col gap-2 rounded-xl border border-primary/30 bg-primary/5 px-3 py-2 sm:flex-row sm:items-center sm:justify-between"
          >
            <p className="text-sm text-foreground">
              {toPersianDigits(myPendingSteps.length)} تصمیم گردش‌کار در انتظار شماست.
            </p>
            <Button
              type="button"
              onClick={() => {
                const first = myPendingSteps[0];
                if (first?.workflowInstanceId) {
                  setWfDecision({
                    instanceId: first.workflowInstanceId,
                    stepInstanceId: first.id,
                    stepName: first.stepName,
                  });
                }
              }}
              data-testid="commerce-detail-pending-workflow-open"
              className="h-9 w-fit text-xs"
            >
              بررسی و تصمیم‌گیری
            </Button>
          </div>
        )}

        <dl className="mt-4 grid grid-cols-1 gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-xl border border-border bg-secondary/30 p-3">
            <dt className="text-xs text-muted-foreground">درخواست‌کننده</dt>
            <dd className="mt-1 text-foreground">
              {commerceDisplayName(purchase.requester.profile, purchase.requester.id)}
            </dd>
          </div>
          <div className="rounded-xl border border-border bg-secondary/30 p-3">
            <dt className="text-xs text-muted-foreground">جمع کل</dt>
            <dd className="mt-1 text-foreground">
              {commerceMoneyLabel(purchase.totalAmount, purchase.currency)}
            </dd>
          </div>
          <div className="rounded-xl border border-border bg-secondary/30 p-3">
            <dt className="text-xs text-muted-foreground">تعداد ردیف</dt>
            <dd className="mt-1 text-foreground">{toPersianDigits(lineCount)}</dd>
          </div>
          <div className="rounded-xl border border-border bg-secondary/30 p-3">
            <dt className="text-xs text-muted-foreground">آخرین به‌روزرسانی</dt>
            <dd className="mt-1 text-foreground" title={purchase.updatedAt}>
              {commerceDateLabel(purchase.updatedAt)}
            </dd>
          </div>
        </dl>

        {purchase.supplierId && (
          <p className="mt-3 text-xs text-muted-foreground">
            تأمین‌کننده: <span dir="ltr">{purchase.supplierId}</span>
          </p>
        )}
      </CommerceCard>

      {feedback && (
        <CommerceFeedback
          message={feedback.message}
          tone={feedback.tone}
          testId="commerce-detail-feedback"
        />
      )}

      {closeRefusals.length > 0 && (
        <div
          data-testid="commerce-detail-close-refusals"
          className="mt-3 rounded-xl border border-destructive/30 bg-destructive/5 px-3 py-2"
        >
          <p className="text-sm font-medium text-foreground">سند قابل بستن نیست:</p>
          <ul className="mt-1 list-disc space-y-1 ps-5 text-xs text-muted-foreground">
            {closeRefusals.map((refusal, index) => (
              <li key={index}>{refusal}</li>
            ))}
          </ul>
        </div>
      )}

      {/* THE WORKFLOW-STEP DECISION SURFACE — open for one step at a time (UI-6).
          Mounted above the tabs so the My Tasks deep link lands on it regardless
          of which tab it arrived through. */}
      {wfDecision && purchase && (
        <div className="mt-4">
          <CommerceWorkflowStepDecisionPanel
            instanceId={wfDecision.instanceId}
            stepInstanceId={wfDecision.stepInstanceId}
            stepName={wfDecision.stepName}
            documentNumber={purchase.documentNumber}
            onDecided={() => {
              // A recorded step decision can advance/settle the run and activate
              // commercial approvals — all three reads are stale now.
              setWfDecision(null);
              setInboxToken((token) => token + 1);
              reloadSection('workflow');
              reloadSection('approvals');
              setFeedback({ message: 'تصمیم گردش‌کار ثبت شد.', tone: 'ok' });
            }}
            onStale={() => {
              setInboxToken((token) => token + 1);
              reloadSection('workflow');
            }}
            onClose={() => setWfDecision(null)}
          />
        </div>
      )}

      <div
        role="tablist"
        aria-label="بخش‌های سند درخواست خرید"
        className="mt-6 mb-4 flex gap-2 overflow-x-auto border-b border-border"
      >
        {TABS.map((tab, index) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              ref={(node) => {
                tabRefs.current[index] = node;
              }}
              type="button"
              role="tab"
              id={`commerce-tab-${tab.id}`}
              aria-selected={isActive}
              aria-controls={`commerce-tabpanel-${tab.id}`}
              tabIndex={isActive ? 0 : -1}
              onClick={() => handleTabChange(tab.id)}
              onKeyDown={(event) => handleTabKeyDown(event, index)}
              data-testid={`commerce-detail-tab-${tab.id}`}
              className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                isActive
                  ? 'border-primary font-medium text-primary'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {activeTab === 'overview' && (
        <div role="tabpanel" id="commerce-tabpanel-overview" aria-labelledby="commerce-tab-overview">
          <CommerceCard title="چرخه‌های سند" testId="commerce-detail-lifecycle">
            <p className="mb-4 text-xs text-muted-foreground">
              هر چرخه مستقل است؛ وضعیت یکی، وضعیت دیگری را تعیین نمی‌کند.
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div
                className="rounded-xl border border-border p-3"
                data-testid="commerce-lifecycle-document"
              >
                <p className="text-xs text-muted-foreground">وضعیت سند</p>
                <div className="mt-2">
                  <CommerceDocumentStatusBadge status={purchase.status} />
                </div>
              </div>

              <div
                className="rounded-xl border border-border p-3"
                data-testid="commerce-lifecycle-payment"
              >
                <p className="text-xs text-muted-foreground">پرداخت</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {sections.payments.status === 'loading' && !sections.payments.data ? (
                    <span className="text-xs text-muted-foreground">در حال بار‌گذاری…</span>
                  ) : sections.payments.status === 'error' && !sections.payments.data ? (
                    <span className="text-xs text-muted-foreground">در دسترس نیست</span>
                  ) : (
                    <>
                      <CommercePaymentStatusBadge
                        status={sections.payments.data?.paymentStatus.status ?? null}
                      />
                      <span className="text-xs text-muted-foreground">
                        {decimalDisplayLabel(
                          sections.payments.data?.paymentStatus.paidAmount ?? null
                        )}
                        {' از '}
                        {decimalDisplayLabel(
                          sections.payments.data?.paymentStatus.totalAmount ?? null
                        )}
                      </span>
                    </>
                  )}
                </div>
              </div>

              <div
                className="rounded-xl border border-border p-3"
                data-testid="commerce-lifecycle-receiving"
              >
                <p className="text-xs text-muted-foreground">دریافت</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {sections.receipts.status === 'loading' && !sections.receipts.data ? (
                    <span className="text-xs text-muted-foreground">در حال بار‌گذاری…</span>
                  ) : sections.receipts.status === 'error' && !sections.receipts.data ? (
                    <span className="text-xs text-muted-foreground">در دسترس نیست</span>
                  ) : (
                    (() => {
                      const rows = sections.receipts.data?.lines ?? [];
                      const full = rows.filter(
                        (r) => r.receivingStatus === 'FULLY_RECEIVED'
                      ).length;
                      const worst =
                        rows.length === 0
                          ? null
                          : rows.some((r) => r.receivingStatus === 'PARTIALLY_RECEIVED')
                            ? 'PARTIALLY_RECEIVED'
                            : rows.some((r) => r.receivingStatus === 'NOT_RECEIVED')
                              ? 'NOT_RECEIVED'
                              : 'FULLY_RECEIVED';
                      return (
                        <>
                          {worst && <CommerceReceivingStatusBadge status={worst} />}
                          <span className="text-xs text-muted-foreground">
                            {toPersianDigits(full)} از {toPersianDigits(rows.length)} ردیف کامل
                          </span>
                        </>
                      );
                    })()
                  )}
                </div>
              </div>

              <div
                className="rounded-xl border border-border p-3"
                data-testid="commerce-lifecycle-returns"
              >
                <p className="text-xs text-muted-foreground">مرجوعی</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  {sections.returns.status === 'loading' && !sections.returns.data ? (
                    <span className="text-xs text-muted-foreground">در حال بار‌گذاری…</span>
                  ) : sections.returns.status === 'error' && !sections.returns.data ? (
                    <span className="text-xs text-muted-foreground">در دسترس نیست</span>
                  ) : (sections.returns.data?.returns ?? []).length === 0 ? (
                    <span className="text-xs text-muted-foreground">مرجوعی‌ای ثبت نشده است</span>
                  ) : (
                    (() => {
                      const returns = sections.returns.data?.returns ?? [];
                      return (
                        <>
                          <CommerceReturnStateBadge state={returns[returns.length - 1].state} />
                          <span className="text-xs text-muted-foreground">
                            {toPersianDigits(returns.length)} مرجوعی
                          </span>
                        </>
                      );
                    })()
                  )}
                </div>
              </div>
            </div>
            <div
              className="mt-3 rounded-xl border border-border p-3"
              data-testid="commerce-lifecycle-commercial"
            >
              <p className="text-xs text-muted-foreground">بازرگانی</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                {sections.approvals.status === 'loading' && !sections.approvals.data ? (
                  <span className="text-xs text-muted-foreground">در حال بار‌گذاری…</span>
                ) : sections.approvals.status === 'error' && !sections.approvals.data ? (
                  <span className="text-xs text-muted-foreground">در دسترس نیست</span>
                ) : (sections.approvals.data?.approvals ?? []).length === 0 ? (
                  <span className="text-xs text-muted-foreground">
                    برای این سند تأیید بازرگانی ثبت نشده است
                  </span>
                ) : (
                  <span className="text-xs text-muted-foreground">
                    {toPersianDigits(
                      (sections.approvals.data?.approvals ?? []).filter(
                        (approval) => approval.status === 'PENDING'
                      ).length
                    )}
                    {' در انتظار تصمیم · '}
                    {toPersianDigits((sections.approvals.data?.approvals ?? []).length)} تأیید
                  </span>
                )}
              </div>
            </div>

            {/*
             * PHASE UI-6 (C2/GAP-1): the document's workflow runs — the §11 read
             * (`GET /commerce/workflow-instances?subjectId=<doc>`) rendered as
             * persisted: run status, the pinned version's name, and each step's
             * status + stored approver. The PENDING step IS the current stage —
             * no next-step is guessed, the resolvedApproverId is shown raw (the
             * module's convention everywhere approvers render).
             */}
            {sections.workflow.status === 'error' && !sections.workflow.data ? (
              <p className="mt-4 text-xs text-destructive" role="alert">
                {sections.workflow.error}
              </p>
            ) : (sections.workflow.data?.items.length ?? 0) === 0 ? (
              <p className="mt-4 text-xs text-muted-foreground">
                {sections.workflow.status === 'loading'
                  ? 'در حال بار‌گذاری گردش کار…'
                  : 'برای این سند گردش کاری ثبت نشده است.'}
              </p>
            ) : (
              <div
                className="mt-4 space-y-3"
                data-testid="commerce-lifecycle-workflow"
              >
                {(sections.workflow.data?.items ?? []).map((run) => (
                  <div key={run.id} className="rounded-xl border border-border p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-medium text-foreground">
                        {run.version.definition.name}
                      </span>
                      <span className="text-xs text-muted-foreground" dir="ltr">
                        {run.version.versionLabel}
                      </span>
                      <span
                        className="rounded-md bg-muted px-2 py-0.5 text-xs text-foreground"
                        data-testid={`commerce-workflow-run-status-${run.id}`}
                      >
                        {WORKFLOW_RUN_STATUS_LABELS[run.status] ?? run.status}
                      </span>
                    </div>
                    <ul className="mt-2 divide-y divide-border">
                      {run.steps.map((step) => (
                        <li
                          key={step.id}
                          className="flex flex-wrap items-center justify-between gap-2 py-1.5"
                          data-testid={`commerce-workflow-step-${step.id}`}
                        >
                          <span className="text-xs text-foreground">{step.stepName}</span>
                          <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            <span
                              className={
                                step.status === 'PENDING'
                                  ? 'font-medium text-amber-600'
                                  : step.status === 'APPROVED'
                                    ? 'font-medium text-emerald-600'
                                    : step.status === 'REJECTED'
                                      ? 'font-medium text-destructive'
                                      : ''
                              }
                            >
                              {WORKFLOW_STEP_STATUS_LABELS[step.status] ?? step.status}
                            </span>
                            {step.resolvedApproverId ? (
                              <span dir="ltr">{step.resolvedApproverId}</span>
                            ) : null}
                            {step.decidedAt ? (
                              <span title={step.decidedAt}>
                                {commerceInstantLabel(step.decidedAt)}
                              </span>
                            ) : null}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </CommerceCard>

          <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-xl border border-border p-3">
              <p className="text-xs text-muted-foreground">جمع اقلام (بدون مالیات)</p>
              <p className="mt-1 text-sm text-foreground">
                {commerceMoneyLabel(purchase.subtotalAmount, purchase.currency)}
              </p>
            </div>
            <div className="rounded-xl border border-border p-3">
              <p className="text-xs text-muted-foreground">مالیات</p>
              <p className="mt-1 text-sm text-foreground">
                {commerceMoneyLabel(purchase.taxAmount, purchase.currency)}
              </p>
            </div>
            <div className="rounded-xl border border-border p-3">
              <p className="text-xs text-muted-foreground">جمع کل</p>
              <p className="mt-1 text-sm text-foreground">
                {commerceMoneyLabel(purchase.totalAmount, purchase.currency)}
              </p>
            </div>
          </div>
        </div>
      )}
      {activeTab === 'lines' && (
        <div role="tabpanel" id="commerce-tabpanel-lines" aria-labelledby="commerce-tab-lines">
          <CommerceCard title="ردیف‌های سند" testId="commerce-detail-lines">
            <CommercePurchaseLinesTable
              lines={purchase.lines}
              receiving={sections.receipts.data?.lines ?? null}
              receivingState={
                sections.receipts.status === 'ready'
                  ? 'ready'
                  : sections.receipts.status === 'error'
                    ? 'error'
                    : 'loading'
              }
              assignments={sections.assignments.data?.assignments ?? null}
            />
          </CommerceCard>
        </div>
      )}

      {activeTab === 'commercial' && (
        <div
          role="tabpanel"
          id="commerce-tabpanel-commercial"
          aria-labelledby="commerce-tab-commercial"
        >
          <CommerceCard title="بازرگانی" testId="commerce-detail-commercial">
            <CommerceCommercialSection
              assignmentsState={sections.assignments}
              approvalsState={sections.approvals}
              groupsState={sections.groups}
              purchaseLines={purchase.lines}
              documentNumber={purchase.documentNumber}
              currentUserId={user?.userId ?? user?.sub ?? null}
              canApprove={canApprove}
              canManage={canManage}
              initialDecisionId={decisionId}
              onRetry={() => {
                reloadSection('assignments');
                reloadSection('approvals');
              }}
              onMutated={() => reloadSection('assignments')}
              onDecisionRecorded={() => reloadSection('approvals')}
            />
          </CommerceCard>
        </div>
      )}

      {activeTab === 'quotations' && (
        <div role="tabpanel" id="commerce-tabpanel-quotations" aria-labelledby="commerce-tab-quotations">
          <CommerceCard title="استعلام‌ها و تأیید قیمت" testId="commerce-detail-quotations">
            <CommerceQuotationsSection
              documentId={documentId}
              state={sections.quotations}
              canManage={canQuote}
              currentUserId={user?.userId ?? user?.sub ?? null}
              onRetry={() => reloadSection('quotations')}
              onMutated={() => reloadSection('quotations')}
            />
          </CommerceCard>
        </div>
      )}

      {activeTab === 'payments' && (
        <div role="tabpanel" id="commerce-tabpanel-payments" aria-labelledby="commerce-tab-payments">
          <CommerceCard title="پرداخت‌ها" testId="commerce-detail-payments">
            <CommercePaymentsSection
              documentId={documentId}
              state={sections.payments}
              canManage={canManage}
              onRetry={() => reloadSection('payments')}
              onMutated={() => reloadSection('payments')}
            />
          </CommerceCard>
        </div>
      )}

      {activeTab === 'payment-plans' && (
        <div
          role="tabpanel"
          id="commerce-tabpanel-payment-plans"
          aria-labelledby="commerce-tab-payment-plans"
        >
          <CommerceCard title="دستور‌های پرداخت" testId="commerce-detail-payment-plans">
            <CommercePaymentPlansSection
              documentId={documentId}
              state={sections.paymentPlans}
              canManage={canManage}
              canApprove={canApprove}
              onRetry={() => reloadSection('paymentPlans')}
              onMutated={() => {
                // Executing a stage appends a payment row — both tabs must
                // refetch so the projection and the history stay honest.
                reloadSection('paymentPlans');
                reloadSection('payments');
              }}
            />
          </CommerceCard>
        </div>
      )}

      {activeTab === 'receipts' && (
        <div role="tabpanel" id="commerce-tabpanel-receipts" aria-labelledby="commerce-tab-receipts">
          <CommerceCard title="دریافت‌ها" testId="commerce-detail-receipts">
            <CommerceReceiptsSection
              documentId={documentId}
              state={sections.receipts}
              purchaseLines={purchase.lines}
              canManage={canManage}
              onRetry={() => reloadSection('receipts')}
              onMutated={() => reloadSection('receipts')}
            />
          </CommerceCard>
          {(() => {
            // PHASE W2-C (GAP-J): the integration strip — THIS document's
            // Commerce→Inventory postings, filtered by the document's own line
            // ids (the queue is tenant-wide; the join key is purchaseLineId).
            // The strip answers «رسید به انبار ثبت شد؟» with the durable
            // posting row itself — PENDING/POSTED/FAILED plus the stored
            // failure reason — never a guess from receipt state. Retry is the
            // server-idempotent repair act, gated by commerce.manage.
            const lineIds = new Set(purchase.lines.map((line) => line.id));
            const rows = (sections.postings.data?.postings ?? []).filter((posting) =>
              lineIds.has(posting.purchaseLineId)
            );
            const kindLabel = (kind: string) =>
              kind === 'RECEIPT'
                ? 'رسید انبار'
                : kind === 'RETURN_DISPATCH'
                  ? 'خروج مرجوعی'
                  : 'جبران دریافت';
            const statusLabel = (status: string) =>
              status === 'POSTED' ? 'ثبت‌شده' : status === 'FAILED' ? 'ناموفق' : 'در انتظار';
            return (
              <CommerceCard title="وضعیت ثبت در انبار" testId="commerce-detail-postings">
                {sections.postings.status === 'error' && !sections.postings.data ? (
                  <p className="text-sm text-destructive" role="alert">
                    {sections.postings.error}
                  </p>
                ) : rows.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    ردیف انبارشدنی در این سند ثبت یکپارچه‌سازی انبار ندارد.
                  </p>
                ) : (
                  <ul className="divide-y divide-border" data-testid="commerce-postings-list">
                    {rows.map((posting) => (
                      <li
                        key={posting.id}
                        className="flex flex-wrap items-center justify-between gap-2 py-2"
                      >
                        <div className="min-w-0">
                          <span className="text-sm text-foreground">{kindLabel(posting.kind)}</span>
                          <span className="mx-2 text-xs text-muted-foreground">
                            {toPersianDigits(posting.quantity)} {posting.unit || ''}
                          </span>
                          <span
                            className={
                              posting.status === 'FAILED'
                                ? 'text-xs font-medium text-destructive'
                                : posting.status === 'POSTED'
                                  ? 'text-xs font-medium text-emerald-600'
                                  : 'text-xs font-medium text-amber-600'
                            }
                          >
                            {statusLabel(posting.status)}
                          </span>
                          {posting.lastError ? (
                            <span className="block truncate text-xs text-muted-foreground">
                              {posting.lastError}
                            </span>
                          ) : null}
                        </div>
                        {posting.status === 'FAILED' && canManage ? (
                          <Button
                            className="bg-transparent px-3 py-1 text-xs text-foreground ring-1 ring-border hover:bg-muted"
                            disabled={retryingPostingId !== null}
                            onClick={() => {
                              setRetryingPostingId(posting.id);
                              void retryCommerceInventoryPosting(posting.id)
                                .catch((err: unknown) =>
                                  setFeedback({
                                    message: commerceActionErrorMessage(
                                      err,
                                      'تلاش مجدد ثبت انبار با خطا مواجه شد.'
                                    ),
                                    tone: 'danger',
                                  })
                                )
                                .finally(() => {
                                  setRetryingPostingId(null);
                                  reloadSection('postings');
                                });
                            }}
                          >
                            {retryingPostingId === posting.id ? 'در حال تلاش…' : 'تلاش مجدد'}
                          </Button>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </CommerceCard>
            );
          })()}
        </div>
      )}

      {activeTab === 'returns' && (
        <div role="tabpanel" id="commerce-tabpanel-returns" aria-labelledby="commerce-tab-returns">
          <CommerceCard title="مرجوعی‌ها" testId="commerce-detail-returns">
            <CommerceReturnsSection
              documentId={documentId}
              state={sections.returns}
              receiptsState={sections.receipts}
              paymentsState={sections.payments}
              purchaseLines={purchase.lines}
              canManage={canManage}
              onRetry={() => reloadSection('returns')}
              onMutated={() => reloadSection('returns')}
              onPaymentsMutated={() => reloadSection('payments')}
            />
          </CommerceCard>
        </div>
      )}
      {activeTab === 'events' && (
        <div role="tabpanel" id="commerce-tabpanel-events" aria-labelledby="commerce-tab-events">
          {/* PHASE W3.2: ONE TRACEABLE PATH, THREE TRUTH SOURCES — the merged
              stream below marks every item's layer (status / audit / posting)
              instead of blending them. The two cards under it remain the raw
              per-layer views; nothing here is synthesized from client reads. */}
          <CommerceCard title="تاریخچه و ردیابی" testId="commerce-detail-history" className="mb-4">
            <p className="mb-3 text-xs text-muted-foreground">
              رویداد‌های واقعی سند از سه منبع معتبر — تغییر وضعیت‌ها، ممیزی و
              عملیات یکپارچه‌سازی انبار — با امکان فیلتر در سمت سرور.
            </p>

            {sections.history.data?.coverage.audit.status === 'unavailable' && (
              <p
                className="mb-3 rounded-xl border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                data-testid="commerce-history-audit-down"
              >
                منبع ممیزی در حال حاضر در دسترس نیست؛ فهرست زیر ناقص است و رویداد‌های ممیزی را
                نمایش نمی‌دهد.
              </p>
            )}
            {sections.history.data?.coverage.audit.status === 'ok' &&
              sections.history.data.coverage.audit.truncatedFamilies.length > 0 && (
                <p
                  className="mb-3 rounded-xl border border-border bg-secondary/40 px-3 py-2 text-xs text-muted-foreground"
                  data-testid="commerce-history-truncated"
                >
                  بخشی از تاریخچه به دلیل حجم بالا محدود شد؛ برای مشاهدهٔ کامل از فیلتر‌ها
                  استفاده کنید.
                </p>
              )}

            <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="commerce-history-filters">
              {(
                [
                  ['', 'همه'],
                  ['status', 'تغییر وضعیت'],
                  ['audit', 'ممیزی'],
                  ['posting', 'یکپارچه‌سازی'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value || 'all'}
                  type="button"
                  onClick={() => {
                    setHistorySource(value);
                    setHistoryPage(1);
                  }}
                  aria-pressed={historySource === value}
                  data-testid={`commerce-history-source-${value || 'all'}`}
                  className={`rounded-full border px-3 py-1 text-xs transition ${
                    historySource === value
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border text-muted-foreground hover:bg-secondary'
                  }`}
                >
                  {label}
                </button>
              ))}
              <span className="mx-1 h-4 w-px bg-border" aria-hidden />
              {(
                [
                  ['', 'همهٔ نتایج'],
                  ['succeeded', 'موفق'],
                  ['failed', 'ناموفق'],
                  ['pending', 'در انتظار'],
                ] as const
              ).map(([value, label]) => (
                <button
                  key={value || 'all'}
                  type="button"
                  onClick={() => {
                    setHistoryOutcome(value);
                    setHistoryPage(1);
                  }}
                  aria-pressed={historyOutcome === value}
                  data-testid={`commerce-history-outcome-${value || 'all'}`}
                  className={`rounded-full border px-3 py-1 text-xs transition ${
                    historyOutcome === value
                      ? 'border-primary bg-primary/10 text-primary'
                      : 'border-border text-muted-foreground hover:bg-secondary'
                  }`}
                >
                  {label}
                </button>
              ))}
              <span className="mx-1 h-4 w-px bg-border" aria-hidden />
              <Button
                type="button"
                className="h-8 text-xs"
                disabled={historyExporting}
                onClick={() => void exportHistory()}
                data-testid="commerce-history-export"
              >
                {historyExporting ? 'در حال آماده‌سازی…' : 'خروجی CSV'}
              </Button>
            </div>
            <div
              className="mb-3 flex flex-wrap items-center gap-2"
              data-testid="commerce-history-advanced-filters"
            >
              <input
                type="text"
                value={historyAction}
                onChange={(event) => {
                  setHistoryAction(event.target.value);
                  setHistoryPage(1);
                }}
                placeholder="کد عملیات (action)"
                aria-label="فیلتر عملیات"
                data-testid="commerce-history-filter-action"
                className="h-8 w-40 rounded-lg border border-border bg-background px-2 text-xs"
                dir="ltr"
              />
              <input
                type="text"
                value={historyActorId}
                onChange={(event) => {
                  setHistoryActorId(event.target.value);
                  setHistoryPage(1);
                }}
                placeholder="شناسهٔ کاربر"
                aria-label="فیلتر کاربر"
                data-testid="commerce-history-filter-actor"
                className="h-8 w-40 rounded-lg border border-border bg-background px-2 text-xs"
                dir="ltr"
              />
              <input
                type="date"
                value={historyFrom}
                onChange={(event) => {
                  setHistoryFrom(event.target.value);
                  setHistoryPage(1);
                }}
                aria-label="از تاریخ"
                data-testid="commerce-history-filter-from"
                className="h-8 rounded-lg border border-border bg-background px-2 text-xs"
              />
              <input
                type="date"
                value={historyTo}
                onChange={(event) => {
                  setHistoryTo(event.target.value);
                  setHistoryPage(1);
                }}
                aria-label="تا تاریخ"
                data-testid="commerce-history-filter-to"
                className="h-8 rounded-lg border border-border bg-background px-2 text-xs"
              />
            </div>
            {historyExportNote && (
              <p className="mb-3 text-xs text-muted-foreground" data-testid="commerce-history-export-note">
                {historyExportNote}
              </p>
            )}

            {sections.history.status === 'loading' && <CoreLoading lines={4} />}
            {sections.history.status === 'error' && (
              <CoreError
                message={sections.history.error ?? 'خطا'}
                onRetry={() => reloadSection('history')}
              />
            )}
            {sections.history.data && sections.history.data.items.length === 0 && (
              <p className="text-sm text-muted-foreground" data-testid="commerce-history-empty">
                {historySource || historyOutcome
                  ? 'رویدادی با این فیلتر‌ها یافت نشد.'
                  : 'رویدادی برای این سند ثبت نشده است.'}
              </p>
            )}
            {sections.history.data && sections.history.data.items.length > 0 && (
              <>
                <ul data-testid="commerce-history-list" className="divide-y divide-border">
                  {sections.history.data.items.map((item) => {
                    const expanded = expandedHistoryId === item.id;
                    return (
                      <li key={item.id} className="py-2">
                        <button
                          type="button"
                          className="flex w-full flex-wrap items-center justify-between gap-2 text-start"
                          aria-expanded={expanded}
                          data-testid={`commerce-history-item-${item.id}`}
                          onClick={() =>
                            setExpandedHistoryId(expanded ? null : item.id)
                          }
                        >
                          <span className="text-sm text-foreground">
                            <span
                              className={`ms-1 inline-block rounded-full px-2 py-0.5 text-[10px] ${
                                item.source === 'audit'
                                  ? 'bg-secondary text-secondary-foreground'
                                  : item.source === 'posting'
                                    ? 'bg-primary/10 text-primary'
                                    : 'bg-accent text-accent-foreground'
                              }`}
                            >
                              {commerceHistorySourceLabel(item.source)}
                            </span>{' '}
                            {commercePurchaseHistoryItemLabel(item)}
                            {item.outcome !== 'succeeded' && (
                              <span
                                className={`ms-2 text-xs ${
                                  item.outcome === 'failed'
                                    ? 'text-destructive'
                                    : 'text-muted-foreground'
                                }`}
                              >
                                ({commerceHistoryOutcomeLabel(item.outcome)})
                              </span>
                            )}
                            {item.actorUserId && (
                              <span className="ms-2 text-xs text-muted-foreground">
                                {item.actorProfile
                                  ? `${item.actorProfile.firstName ?? ''} ${item.actorProfile.lastName ?? ''}`.trim() ||
                                    item.actorUserId
                                  : item.actorUserId}
                              </span>
                            )}
                          </span>
                          <span className="text-xs text-muted-foreground" title={item.occurredAt}>
                            {commerceInstantLabel(item.occurredAt)}
                          </span>
                        </button>
                        {expanded && (
                          <div
                            className="mt-2 rounded-xl border border-border bg-secondary/30 px-3 py-2 text-xs text-muted-foreground"
                            data-testid={`commerce-history-detail-${item.id}`}
                          >
                            <dl className="grid grid-cols-1 gap-1 sm:grid-cols-2">
                              <div>
                                <dt className="inline">کد رویداد: </dt>
                                <dd className="inline" dir="ltr">
                                  {item.action}
                                </dd>
                              </div>
                              {item.source === 'status' && (
                                <div>
                                  <dt className="inline">وضعیت: </dt>
                                  <dd className="inline">
                                    {item.fromStatus === null || item.fromStatus === undefined
                                      ? 'ایجاد اولیه'
                                      : commerceDocumentStatusLabel(item.fromStatus)}{' '}
                                    ← {commerceDocumentStatusLabel(item.toStatus ?? '')}
                                  </dd>
                                </div>
                              )}
                              {item.resource && (
                                <div>
                                  <dt className="inline">منبع ممیزی: </dt>
                                  <dd className="inline" dir="ltr">
                                    {item.resource}
                                  </dd>
                                </div>
                              )}
                              {item.resourceId && (
                                <div>
                                  <dt className="inline">شناسهٔ مرجع: </dt>
                                  <dd className="inline break-all" dir="ltr">
                                    {item.resourceId}
                                  </dd>
                                </div>
                              )}
                              {item.changedFields && item.changedFields.length > 0 && (
                                <div>
                                  <dt className="inline">فیلد‌های تغییرکرده: </dt>
                                  <dd className="inline" dir="ltr">
                                    {item.changedFields.join(', ')}
                                  </dd>
                                </div>
                              )}
                              {item.reason && (
                                <div>
                                  <dt className="inline">علت ثبت‌شده: </dt>
                                  <dd className="inline">{item.reason}</dd>
                                </div>
                              )}
                              {item.attempts !== undefined && (
                                <div>
                                  <dt className="inline">تعداد تلاش: </dt>
                                  <dd className="inline">{toPersianDigits(item.attempts)}</dd>
                                </div>
                              )}
                              {item.attemptNo !== undefined && (
                                <div>
                                  <dt className="inline">تلاش شماره: </dt>
                                  <dd className="inline">{toPersianDigits(item.attemptNo)}</dd>
                                </div>
                              )}
                              {item.lastError && (
                                <div className="sm:col-span-2">
                                  <dt className="inline text-destructive">آخرین خطا: </dt>
                                  <dd className="inline text-destructive" dir="ltr">
                                    {item.lastError}
                                  </dd>
                                </div>
                              )}
                              {item.movementId && (
                                <div>
                                  <dt className="inline">شناسهٔ حرکت انبار: </dt>
                                  <dd className="inline break-all" dir="ltr">
                                    {item.movementId}
                                  </dd>
                                </div>
                              )}
                            </dl>
                          </div>
                        )}
                      </li>
                    );
                  })}
                </ul>
                {sections.history.data.total > sections.history.data.pageSize && (
                  <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
                    <span>
                      صفحه {toPersianDigits(sections.history.data.page)} از{' '}
                      {toPersianDigits(
                        Math.ceil(sections.history.data.total / sections.history.data.pageSize)
                      )}{' '}
                      ({toPersianDigits(sections.history.data.total)} رویداد)
                    </span>
                    <div className="flex gap-2">
                      <Button
                        type="button"
                        className="h-8 text-xs"
                        disabled={historyPage <= 1}
                        onClick={() => setHistoryPage((page) => Math.max(1, page - 1))}
                        data-testid="commerce-history-prev"
                      >
                        قبلی
                      </Button>
                      <Button
                        type="button"
                        className="h-8 text-xs"
                        disabled={
                          historyPage * sections.history.data.pageSize >=
                          sections.history.data.total
                        }
                        onClick={() => setHistoryPage((page) => page + 1)}
                        data-testid="commerce-history-next"
                      >
                        بعدی
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
          </CommerceCard>

          <CommerceCard title="تاریخچهٔ وضعیت" testId="commerce-detail-status-events" className="mb-4">
            {sections.statusEvents.status === 'loading' && <CoreLoading lines={3} />}
            {sections.statusEvents.status === 'error' && (
              <CoreError
                message={sections.statusEvents.error ?? 'خطا'}
                onRetry={() => reloadSection('statusEvents')}
              />
            )}
            {sections.statusEvents.data && sections.statusEvents.data.items.length === 0 && (
              <p className="text-sm text-muted-foreground" data-testid="commerce-status-events-empty">
                رویداد وضعیتی ثبت نشده است.
              </p>
            )}
            {sections.statusEvents.data && sections.statusEvents.data.items.length > 0 && (
              <ul data-testid="commerce-status-events-list" className="divide-y divide-border">
                {sections.statusEvents.data.items.map((event) => (
                  <li
                    key={event.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                  >
                    <span className="text-sm text-foreground">
                      {event.fromStatus === null
                        ? 'ایجاد اولیه'
                        : commerceDocumentStatusLabel(event.fromStatus)}{' '}
                      ←{' '}
                      {commerceDocumentStatusLabel(event.toStatus)}
                      {event.actorUserId && (
                        <span className="ms-2 text-xs text-muted-foreground" dir="ltr">
                          {event.actorUserId}
                        </span>
                      )}
                    </span>
                    <span className="text-xs text-muted-foreground" title={event.occurredAt}>
                      {commerceInstantLabel(event.occurredAt)}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </CommerceCard>

          <CommerceCard title="رویداد‌های ممیزی" testId="commerce-detail-events">
            <p className="mb-4 text-xs text-muted-foreground">
              رویداد‌های ثبت‌شدهٔ ممیزی برای همین سند — فقط رکورد‌های واقعی سامانهٔ ممیزی؛
              خوانش ناموفق ممیزی با خطا اعلام می‌شود و به‌صورت فهرست خالی نمایش داده نمی‌شود.
            </p>
            {sections.timeline.status === 'loading' && <CoreLoading lines={3} />}
            {sections.timeline.status === 'error' && (
              <CoreError
                message={sections.timeline.error ?? 'خطا'}
                onRetry={() => reloadSection('timeline')}
              />
            )}
            {sections.timeline.data && sections.timeline.data.items.length === 0 && (
              <p className="text-sm text-muted-foreground" data-testid="commerce-events-empty">
                رویداد ممیزی برای این سند ثبت نشده است.
              </p>
            )}
            {sections.timeline.data && sections.timeline.data.items.length > 0 && (
              <>
                <ul data-testid="commerce-events-list" className="divide-y divide-border">
                  {sections.timeline.data.items.map((item) => (
                    <li key={item.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                      <span className="text-sm text-foreground">
                        {commercePurchaseAuditActionLabel(item.action)}
                        {!item.success && (
                          <span className="ms-2 text-xs text-destructive">(ناموفق)</span>
                        )}
                        {item.actorId && (
                          <span className="ms-2 text-xs text-muted-foreground" dir="ltr">
                            {item.actorId}
                          </span>
                        )}
                      </span>
                      <span className="text-xs text-muted-foreground" title={item.createdAt}>
                        {commerceInstantLabel(item.createdAt)}
                      </span>
                    </li>
                  ))}
                </ul>
                {sections.timeline.data.total > sections.timeline.data.pageSize && (
                  <div className="mt-3 flex items-center justify-between text-xs text-muted-foreground">
                    <span>
                      صفحه {toPersianDigits(sections.timeline.data.page)} از{' '}
                      {toPersianDigits(
                        Math.ceil(sections.timeline.data.total / sections.timeline.data.pageSize)
                      )}{' '}
                      ({toPersianDigits(sections.timeline.data.total)} رویداد)
                    </span>
                    <div className="flex gap-2">
                      <Button
                        type="button"

                        className="h-8 text-xs"
                        disabled={timelinePage <= 1}
                        onClick={() => setTimelinePage((page) => Math.max(1, page - 1))}
                        data-testid="commerce-events-prev"
                      >
                        قبلی
                      </Button>
                      <Button
                        type="button"

                        className="h-8 text-xs"
                        disabled={
                          timelinePage * sections.timeline.data.pageSize >=
                          sections.timeline.data.total
                        }
                        onClick={() => setTimelinePage((page) => page + 1)}
                        data-testid="commerce-events-next"
                      >
                        بعدی
                      </Button>
                    </div>
                  </div>
                )}
              </>
            )}
          </CommerceCard>
        </div>
      )}

      <CommerceConfirmDialog
        open={confirmSubmit}
        testId="commerce-detail-confirm-submit"
        title="ارسال درخواست خرید"
        description="سند از پیش‌نویس خارج و برای بررسی بعدی ثبت می‌شود."
        consequences="پس از ارسال، سند دیگر قابل ویرایش نیست و امکان بازگشت به پیش‌نویس وجود ندارد."
        confirmLabel="ارسال درخواست"
        pending={submitPending}
        onConfirm={() => void handleSubmit()}
        onCancel={() => setConfirmSubmit(false)}
      />

      <CommerceConfirmDialog
        open={confirmClose}
        testId="commerce-detail-confirm-close"
        title="تکمیل و بستن سند درخواست خرید"
        description="سند فقط در صورت تکمیل کامل دریافت اقلام و تسویهٔ کامل تعهدات پرداخت بسته می‌شود؛ این قضاوت نهایی را سرور انجام می‌دهد."
        consequences="پس از بستن، وضعیت سند «بسته‌شده» می‌شود و این گذار در تاریخچه و ممیزی ثبت می‌گردد."
        confirmLabel="تکمیل و بستن"
        pending={closePending}
        onConfirm={() => void handleClose()}
        onCancel={() => setConfirmClose(false)}
      />

      <CommerceConfirmDialog
        open={confirmReopen}
        testId="commerce-detail-confirm-reopen"
        title="بازگردانی سند به پیش‌نویس"
        description="سند رد‌شده دوباره به پیش‌نویس برمی‌گردد و تا زمان ارسال دوباره قابل ویرایش می‌شود."
        consequences="رد قبلی از بین نمی‌رود و در تاریخچه می‌ماند؛ سند باید دوباره ارسال شود و امکان رد دوم وجود دارد."
        confirmLabel="بازگردانی به پیش‌نویس"
        pending={reopenPending}
        onConfirm={() => void handleReopen()}
        onCancel={() => setConfirmReopen(false)}
      />
    </div>
  );
}
