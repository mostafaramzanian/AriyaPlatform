import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * PHASE UI-5 — the FINAL Commerce frontend gate, written as executable assertions.
 *
 * UI-5 does not add a screen; it hardens the product screens UI-1 → UI-4 built into one
 * experience. The behaviours gained dedicated specs elsewhere (the requester picker in
 * `CommercePurchaseCreateView.spec.tsx`, the pending-decision callout in
 * `CommercePurchaseDetailView.spec.tsx`); what lives HERE are the cross-cutting properties
 * a per-screen test can never see, because they belong to the WHOLE surface:
 *
 *   1. §37  no `tenantId`, no Prisma, no backend module, no browser-side rule evaluation;
 *   2. §1/§3 every `/commerce/**` call answers to a route the backend actually exposes —
 *            and no call names a still-open gap (workflow-instances, line-routing,
 *            summary/KPI, pending queue, search, audit timeline) as if it existed;
 *   3. §33  ONE product term for the document («درخواست خرید» / «سند درخواست خرید»);
 *   4. §24  logical CSS only — no physical left/right anywhere in Commerce styling;
 *   5. §6   navigation coherence — every link points at a route that exists.
 *
 * WHY A SOURCE SCAN. These claims are about ABSENCE — about what the product never asks
 * for and never offers. A rendered test can only observe what appears; the honest way to
 * prove a door does not exist is to read every doorframe. The repo's own convention for
 * boundaries does exactly this (`commerce-gateways.spec.ts`, `commerce-isolation.spec.ts`
 * and the other guard suites all scan source).
 *
 * COMMENTS ARE STRIPPED FIRST. This codebase documents its refusals in prose — its own
 * comments say «NO `tenantId` anywhere» — and a scan that failed on its own documentation
 * would teach the next author to delete the honest comment instead of the real violation.
 * Only block comments and whole-line `//` comments are removed: a string containing `//`
 * (a URL) is never touched.
 */

const COMMERCE_DIR = join(__dirname, '..');
const SRC_DIR = join(COMMERCE_DIR, '..', '..');
const LIB_DIR = join(SRC_DIR, 'lib');

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

/** The Commerce UI sources (its own tests excluded) plus the four Commerce lib modules. */
const UI_FILES = walk(COMMERCE_DIR).filter(
  (file) => !file.includes('__tests__') && /\.(ts|tsx)$/.test(file)
);
const LIB_FILES = ['commerce-api.ts', 'commerce-labels.ts', 'commerce-decimals.ts', 'commerce-pending-api.ts'].map((name) =>
  join(LIB_DIR, name)
);

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

const SOURCES = [...UI_FILES, ...LIB_FILES].map((file) => ({
  name: relative(SRC_DIR, file).replace(/\\/g, '/'),
  code: stripComments(readFileSync(file, 'utf8')),
}));

/** One file's comment-free source, by file-name suffix. */
function source(name: string): string {
  const found = SOURCES.find((entry) => entry.name.endsWith(name));
  if (!found) throw new Error(`source not found: ${name}`);
  return found.code;
}

const offenders = (pattern: RegExp) =>
  SOURCES.filter(({ code }) => pattern.test(code)).map(({ name }) => name);

describe('PHASE UI-5 — the final Commerce frontend gate', () => {
  describe('§37 — the security boundary of browser code', () => {
    it('never carries a tenantId outside a comment, on any Commerce surface', () => {
      expect(offenders(/tenantId/)).toEqual([]);
    });

    it('imports no Prisma client, no generated client, no backend module, no database package', () => {
      expect(
        offenders(/@prisma|generated\/[a-z-]*client|from ['"].*apps\/api|database\/prisma/)
      ).toEqual([]);
    });

    it('evaluates no workflow, rule or authorization logic in the browser', () => {
      // The condition EDITOR authors `{field, op, value}` leaves for the server to
      // validate — it never decides anything. These are the names of the deciding side.
      expect(
        offenders(
          /evaluateSync|RuleEngineService|canTransitionPurchaseDocument|advanceWorkflow|resolveNextStep|isRuleApplicable|assertMember/
        )
      ).toEqual([]);
    });
  });

  describe('§1/§3 — no capability the backend has not exposed', () => {
    /** The path prefixes of every route `commerce.module.ts` registers. */
    const ALLOWED_ROUTE_PREFIXES = [
      '/commerce/purchase-documents',
      '/commerce/commercial-groups',
      '/commerce/commercial-configurations',
      '/commerce/commercial-assignments',
      '/commerce/commercial-approvals',
      '/commerce/workflow-definitions',
      '/commerce/workflow-versions',
      // PHASE C2 (GAP-1b): the session-scoped pending-decisions inbox — read-only,
      // the tasks screen's and the dashboard count's sole source.
      '/commerce/pending-decisions',
      // PHASE UI-6 (GAP-1, closed by C2): the §11 run reads and the step decision —
      // `workflow-execution.controller.ts` serves all of them under commerce.read /
      // commerce.approve. The client surfaces the persisted run, nothing invented.
      '/commerce/workflow-instances',
      // PHASE C4-R (GAP-3): the completion policy's configuration routes
      // (`commerce/completion-policies`) are a live surface now — the Settings Center's
      // «تکمیل خرید» section reads and writes them.
      '/commerce/completion-policies',
      // PHASE GAP-6: the price-quotation routes — the trail read, the version create and
      // the confirm/return decision are all served by `quotation.controller.ts` now.
      '/commerce/price-quotations',
      // W2-C: the Commerce→Inventory posting read and its idempotent retry —
      // `inventory-posting.controller.ts` serves both under commerce.read / .manage.
      '/commerce/inventory-postings',
    ];

    it('addresses only routes that exist on the server', () => {
      const called = new Set<string>();
      for (const { code } of SOURCES) {
        for (const match of code.matchAll(/['"`](\/commerce\/[A-Za-z0-9/_-]*)/g)) {
          called.add(match[1]);
        }
      }

      expect(called.size).toBeGreaterThan(0);
      expect(
        [...called].filter(
          (path) => !ALLOWED_ROUTE_PREFIXES.some((prefix) => path.startsWith(prefix))
        )
      ).toEqual([]);
    });

    it('names no still-open gap as if it were an API — routing, KPI, queue, search, audit', () => {
      // '/commerce/workflow-instances' (GAP-1) left this list: C2 registered the route
      // and UI-6 renders it — keeping it here would now forbid a REAL capability.
      const deferred = [
        'approvals/pending', // GAP-1b
        'line-routing', // GAP-2
        '/commerce/summary', // GAP-4
        '/commerce/search', // GAP-5
        // PHASE W3 (GAP-7 CLOSED): `GET …/purchase-documents/:id/timeline` and
        // `…/status-events` are real routes rendered by the events tab — the
        // deferred-list entries for them were removed with the implementation.
        '/commerce/notifications', // GAP-9
      ];
      expect(deferred.filter((needle) => SOURCES.some(({ code }) => code.includes(needle)))).toEqual(
        []
      );
    });

    it('the Close control exists AND is gated — W3 implemented the deferred §30 control (GAP-3, closed)', () => {
      // The C4-R brief deferred the close CONTROL; W3 delivered it. What the
      // gate now refuses is a close WITHOUT the server's discipline: no
      // un-confirming button, no client-side eligibility claim, no fabricated
      // reason.
      const detail = source('CommercePurchaseDetailView.tsx');
      expect(detail).toContain('commerce-detail-close');
      expect(detail).toContain('commerce-detail-confirm-close');
      expect(detail).toContain('closeCommercePurchaseDocument');
      // Refusal reasons come from the server's 409 `reasons`, mapped — never
      // invented client-side.
      expect(detail).toContain('commerceClosureRefusalLabel');
      expect(detail).toContain('err.details');
      // The client posts NO body: no actor, tenant or timestamp can be stated.
      const client = source('commerce-api.ts');
      const start = client.indexOf('function closeCommercePurchaseDocument');
      const send = client.slice(start, client.indexOf(');', start) + 2);
      expect(send).not.toMatch(/approverUserId|actorUserId|tenantId|completedAt/);
    });
  });

  describe('§33 — one product vocabulary', () => {
    it('never uses «سند خرید» — the document is the «سند درخواست خرید»', () => {
      expect(offenders(/سند خرید/)).toEqual([]);
    });

    it('qualifies every «خرید جدید» — never a bare synonym for the purchase request', () => {
      const violations: string[] = [];
      for (const { name, code } of SOURCES) {
        const needle = 'خرید جدید';
        let index = code.indexOf(needle);
        while (index !== -1) {
          const before = code.slice(Math.max(0, index - 12), index);
          if (!/(درخواست|فرآیند)\s$/.test(before)) violations.push(`${name}: …${before}${needle}`);
          index = code.indexOf(needle, index + needle.length);
        }
      }
      expect(violations).toEqual([]);
    });

    it('states the SAME create action on Home, the register and the form itself', () => {
      expect(source('CommerceHomeView.tsx')).toContain('درخواست خرید جدید');
      expect(source('CommercePurchaseListView.tsx')).toContain('درخواست خرید جدید');
      expect(source('CommercePurchaseCreateView.tsx')).toContain('درخواست خرید جدید');
    });
  });

  describe('§24 — RTL is a property of the stylesheet, not of the QA run', () => {
    it('uses logical CSS properties only: no physical left/right in any Commerce style', () => {
      expect(
        offenders(
          /(^|[\s"'`])(ml-|mr-|pl-|pr-)([0-9]|px|auto)|text-left|text-right|(^|[\s"'`])left-[0-9]|(^|[\s"'`])right-[0-9]|border-[lr]-|rounded-[lr]-/
        )
      ).toEqual([]);
    });
  });

  describe('§6 — navigation coherence', () => {
    /** Every route `apps/web/src/app/admin/commerce` actually serves. */
    const REAL_ROUTES = [
      '/admin/commerce',
      '/admin/commerce/tasks',
      '/admin/commerce/purchases',
      '/admin/commerce/purchases/new',
      '/admin/commerce/purchases/', // `[id]` — dynamic, matched by prefix
      // SUPPLIER MASTER DATA: the supplier directory, its create form and its
      // `[id]`/`[id]/edit` pages — served under the same prefix as purchases.
      '/admin/commerce/suppliers/',
      '/admin/commerce/suppliers',
      '/admin/settings', // the Settings Center every configuration surface lives in
    ];

    it('links only to routes that exist', () => {
      const hrefs = new Set<string>();
      for (const { code } of SOURCES) {
        for (const match of code.matchAll(/["'`](\/admin\/[A-Za-z0-9/_-]*)["'`]/g)) {
          hrefs.add(match[1]);
        }
        for (const match of code.matchAll(/href=\{`([^`]+)`\}/g)) {
          if (match[1].startsWith('/admin/')) {
            hrefs.add(match[1].replace(/\$\{[^}]+\}/g, 'x'));
          }
        }
      }

      expect(hrefs.size).toBeGreaterThan(0);
      expect(
        [...hrefs].filter(
          (href) =>
            !REAL_ROUTES.some((route) =>
              route.endsWith('/') ? href.startsWith(route) : href === route
            )
        )
      ).toEqual([]);
    });

    it('keeps the register and task destinations the sidebar rail declares', () => {
      const home = source('CommerceHomeView.tsx');
      expect(home).toContain('href="/admin/commerce/purchases"');
      expect(home).toContain('href="/admin/commerce/tasks"');
    });
  });

  describe('§10/§13/§14 — the deferred gaps stay honestly deferred', () => {
    it('My Tasks uses the server-authoritative inbox and claims no complete inbox', () => {
      const tasks = source('CommerceTasksView.tsx');
      expect(tasks).toContain('fetchCommercePendingDecisions');
      expect(tasks).not.toContain('pendingApprovalsForUser');
      expect(tasks).not.toMatch(/همه کارهای (شما|من)/);
    });

    it('Purchase Detail renders the REAL histories — status events + audit timeline (GAP-7, closed)', () => {
      // W3 wired the events tab to the two real reads. What the gate refuses:
      // events fabricated from other sections' data, an empty-as-error collapse,
      // and raw audit payload fields the projection whitelist omits.
      const detail = source('CommercePurchaseDetailView.tsx');
      expect(detail).toContain('fetchCommercePurchaseStatusEvents');
      expect(detail).toContain('fetchCommercePurchaseTimeline');
      expect(detail).toContain('رویداد ممیزی برای این سند ثبت نشده است'); // empty ≠ failed
      expect(detail).not.toMatch(/item\.(oldValue|newValue|ip|userAgent|sessionId|tenantId)/);
    });

    it('the workflow-execution surface renders persisted fields only — nothing fabricated (GAP-1, closed)', () => {
      // C2 registered the §11 routes and UI-6 renders them, so the control EXISTS now.
      // What the gate still refuses is invention: a guessed next step, an ETA the run
      // does not record, a person name the server never returned, a progress measure
      // the vocabulary does not define.
      expect(
        offenders(
          /nextApprover|upcomingStep|assigneeName|assigneeLabel|workflowEta|progressPercent|progress-?bar/i
        )
      ).toEqual([]);
      // The step-decision panel renders what the step carries — it never resolves a
      // person the server did not name (no member-directory lookup for an approver).
      expect(source('CommerceWorkflowStepDecisionPanel.tsx')).not.toContain(
        'useCommerceMemberNames'
      );
      // The decision POST is the DTO and nothing else: decision plus optional comment.
      const client = source('commerce-api.ts');
      const start = client.indexOf('function decideCommerceWorkflowStep');
      const send = client.slice(start, start + 900);
      expect(send).toContain('decision: input.decision');
      expect(send).toContain('decision,');
      expect(send).not.toMatch(/approverUserId|actorUserId|actingUserId|tenantId/);
    });
  });
});
