import { coreGet } from './core-http';

/**
 * Phase MANAGEMENT-DASHBOARD-V1 + UI-1: the read-only client for the Commerce pending-decisions
 * inbox, mirroring `pending-decisions.controller.ts` exactly:
 *
 *   GET /commerce/pending-decisions   (the caller's own inbox, paged)
 *
 * WHAT IS DELIBERATELY ABSENT: no `userId` (the inbox is the session's own), no `tenantId`
 * (resolved server-side), and no write verb. The dashboard reads ONLY `total` from this
 * response (count-only, PII rule); the tasks screen renders `items`.
 */

/** One actionable decision, as the inbox returns it — mirrors the backend's
 * `CommercePendingDecisionItem` exactly. */
export interface CommercePendingDecisionItem {
  /** Which execution route this row belongs to — the ONLY way its fields are interpreted. */
  readonly kind: 'WORKFLOW_STEP' | 'COMMERCIAL_APPROVAL';
  /** The actionable record's own id: the step INSTANCE id, or the approval id. */
  readonly id: string;
  /** Always `PENDING` — the queries select it; a non-pending row is not a task. */
  readonly status: 'PENDING';
  /** When the actionable record was created (ISO 8601). */
  readonly createdAt: string;
  /** The purchase document this decision concerns — `null` only when its opaque reference
   *  resolves to no row this tenant holds (a broken reference, never another tenant). */
  readonly purchaseDocumentId: string | null;
  readonly documentNumber: string | null;
  /** The line the decision concerns: a commercial approval's line, or a LINE-scoped run's. */
  readonly purchaseLineId: string | null;
  readonly workflowInstanceId: string | null;
  /** The configured step's key and its AUTHORED name (from the pinned version's step row). */
  readonly stepKey: string | null;
  readonly stepName: string | null;
  /**
   * The task-card document projection the server resolves in one batched join:
   * requester + profile, cost center, total and the document's own registration
   * instant. `null` only for a reference no tenant row holds — like
   * `purchaseDocumentId`/`documentNumber`, which remain for compatibility.
   */
  readonly document: {
    id: string;
    documentNumber: string;
    status: string;
    requesterId: string;
    requester: {
      id: string;
      firstName: string | null;
      lastName: string | null;
      avatarUrl: string | null;
      jobTitle: string | null;
      department: string | null;
    } | null;
    costCenter: string | null;
    totalAmount: string | null;
    currency: string | null;
    createdAt: string;
  } | null;
}

/** The page the inbox returns. */
export interface CommercePendingDecisionsPage {
  items: CommercePendingDecisionItem[];
  page: number;
  pageSize: number;
  total: number;
}

/** The inbox's total pending count for the calling actor. */
export function fetchCommercePendingDecisionsCount(): Promise<number> {
  return coreGet<CommercePendingDecisionsPage>('/commerce/pending-decisions?pageSize=1').then(
    (page) => page.total
  );
}

/** One page of THIS user's actionable decisions, both systems, tenant-scoped. */
export function fetchCommercePendingDecisions({
  page = 1,
  pageSize = 20,
}: { page?: number; pageSize?: number } = {}): Promise<CommercePendingDecisionsPage> {
  return coreGet<CommercePendingDecisionsPage>(
    `/commerce/pending-decisions?page=${page}&pageSize=${pageSize}`
  );
}
