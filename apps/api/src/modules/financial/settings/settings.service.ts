import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { FinancialAuditGateway } from '../financial-audit.gateway';
import { FINANCIAL_AUDIT_RESOURCE } from '../financial.constants';
import type { FinancialActor } from '../financial-actor';
import { FinancialChartService } from '../chart/chart.service';
import { FinancialSettingsRepository } from './settings.repository';
import type {
  FinancialConfigurationBookScope,
  FinancialConfigurationPublishGate,
  FinancialConfigurationVersionWithPayload,
} from './settings.repository';
import { accountingRulesViewOf, type FinancialAccountingRulesView } from './accounting-rules-view';
// FS-1 CLOSURE (F-001/F-003) — the two refusal bodies the write boundary also throws. They are VALUE
// imports from the repository, not a second copy of the wording: the service refuses first (readably)
// and the repository refuses again at the write, and a caller must not be able to tell which one
// answered. Two literals for one rule is how two layers of one contract drift apart.
import { notEditableVersion, versionNotFound } from './settings.repository';
import { FINANCIAL_CHART_SCOPE } from '../chart/chart';
// FS-2B / D3 — TYPE-ONLY, deliberately. `dimension.service.ts` imports this file's audit verbs at
// RUNTIME, so a value import here would close a module cycle; `import type` is erased. The arm's
// shape is the dimension service's own wire type, REUSED rather than re-declared, so the settings
// read and the dimension surface cannot drift about what a ladder says.
import type { FinancialDimensionPayloadView } from '../dimension/dimension.service';
import { FINANCIAL_SETTINGS_SECTIONS, type FinancialSettingsSection } from './settings-sections';
import {
  FINANCIAL_SETTINGS_ERROR,
  assertConfigurationTransition,
  canTransition,
  formatEffectiveDate,
  normalizeEntitySettingsInput,
  normalizeFiscalCalendarInput,
  parseEffectiveDate,
} from './settings';
import type {
  FinancialConfigurationScope,
  FinancialConfigurationStatus,
  FinancialEntitySettingsInput,
  FinancialFiscalCalendarInput,
} from './settings';

/**
 * FS-1 — FINANCIAL SETTINGS: the application surface of the configuration lifecycle.
 *
 * WHAT THIS SERVICE IS RESPONSIBLE FOR, AND WHAT IT MUST NOT DO
 * -----------------------------------------------------------
 * It owns the ORDER of a lifecycle act: load the version tenant-scoped (or 404), refuse an act
 * the current state does not allow (409), validate the payload with the domain, ask the
 * repository to write it, then record the event on the platform trail. It does not build SQL
 * (the repository does), does not decide syntax (the DTO does), and does not decide which
 * permission the caller holds (the guard does — `@Roles` on the controller is metadata the
 * global `RolesGuard` enforces before this code runs).
 *
 * EVERY ACT IS AUDITED, with the before/after it actually changed. Configuration is the kind of
 * data whose history matters more than its current value («چه کسی واحد پول پایه را به تومان
 * تغییر داد، و کِی»), and the envelope's `tenantId` comes from the resolved actor, never from
 * the body.
 *
 * 404 BEFORE 409, ALWAYS. A version id that resolves to no row of THIS tenant is "not found"
 * even when the caller guessed a real id elsewhere — the two answers must not differ, or the
 * error code itself becomes the cross-tenant oracle the isolation design exists to deny.
 */

/** The audit `action` verbs of the configuration lifecycle — a closed vocabulary. */
export const FINANCIAL_SETTINGS_AUDIT_ACTION = {
  CREATE: 'configuration.create',
  UPDATE: 'configuration.update',
  VALIDATE: 'configuration.validate',
  APPROVE: 'configuration.approve',
  PUBLISH: 'configuration.publish',
  ARCHIVE: 'configuration.archive',
} as const;

/** One currency, as the wire sees it. */
export interface FinancialCurrencyView {
  code: string;
  label: string;
  isBase: boolean;
}

/** One configuration version, as the wire sees it. */
export interface FinancialConfigurationVersionView {
  id: string;
  scope: FinancialConfigurationScope;
  versionNumber: number;
  status: FinancialConfigurationStatus;
  /** The day this version took effect, or `null` while it is not (yet) in force. */
  effectiveFrom: string | null;
  /** EXCLUSIVE end: the first day a successor governs. `null` means "still in force". */
  effectiveTo: string | null;
  /** The successor that replaced this version, when one did. */
  supersededById: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  validatedAt: string | null;
  /**
   * `§P§17-E` — when the independent approval happened, and by whom. `approvedByUserId` goes out
   * because ADR-0007 §7's rule is "creator and approver are IDENTIFIABLE": hiding the approver's
   * identity would make the stored evidence answer a question the reader is not allowed to ask.
   */
  approvedAt: string | null;
  approvedByUserId: string | null;
  publishedAt: string | null;
  archivedAt: string | null;
  /**
   * The transitions the SERVER allows from the current state, so a client renders affordances
   * from the lifecycle table instead of re-deriving it (and drifting from it).
   */
  canValidate: boolean;
  canApprove: boolean;
  canPublish: boolean;
  canArchive: boolean;
  entitySettings: {
    legalName: string;
    baseCurrency: string;
    displayCurrency: string;
    currencyDisplayPolicy: string;
    decimalPrecision: number;
    numberFormat: string;
    calendarSystem: string;
    exchangeRateEntryMode: string;
    activeBranchName: string | null;
    currencies: FinancialCurrencyView[];
  } | null;
  fiscalCalendar: {
    fiscalYear: number;
    startMonth: number;
    startDay: number;
    periodCount: number;
    hasAdjustmentPeriod: boolean;
  } | null;
  /**
   * FS-2B / D3 — the `ANALYTICAL_DIMENSIONS` payload, or `null` for every other scope.
   *
   * ADDITIVE AND SCOPED: revision 2.4 gives the dimension scope no read route of its own, so this
   * is where a client reads the ladder — the same `GET /financial/settings/versions/:id` that
   * already answers for `ENTITY_SETTINGS` and `FISCAL_CALENDAR`. The other scopes' answers are
   * unchanged (`dimension: null`), which is why this arm cannot break an FS-1 client.
   */
  dimension: FinancialDimensionPayloadView | null;
  /**
   * FL-015 — the version's Book scope (Accounting's natural pair) or `null` for a Tenant version, the
   * override's return-to-Tenant day, and who created it (so a reviewer sees why self-approval is refused).
   */
  book: { legalEntityId: string; framework: string } | null;
  returnToTenantFrom: string | null;
  createdByUserId: string | null;
  /** FL-015 — the `ACCOUNTING_RULES` payload with its digest, or `null` for every other scope. */
  accountingRules: FinancialAccountingRulesView | null;
}

/**
 * FL-015 — how a lifecycle act is scoped. The DEFAULT is the Tenant scope `(NULL, NULL)`: a generic
 * route can never reach a Book row. A Book route passes the pair Accounting resolved, never one the
 * client stated, and the accounting-rules route supplies its certification and marks itself.
 */
export interface FinancialLifecycleOptions {
  readonly bookScope?: FinancialConfigurationBookScope;
  readonly route?: 'ACCOUNTING_RULES';
  readonly certify?: (version: FinancialConfigurationVersionWithPayload) => Promise<void>;
}

/**
 * An `ACCOUNTING_RULES` version is managed under `financial.accounting.rules.manage` with chart and Book
 * certification. The generic settings routes (guarded by `financial.settings.manage`) must not move it.
 */
function assertLifecycleRoute(
  version: FinancialConfigurationVersionWithPayload,
  options: FinancialLifecycleOptions
): void {
  if (version.scope === 'ACCOUNTING_RULES' && options.route !== 'ACCOUNTING_RULES') {
    throw new ConflictException({
      statusCode: 409,
      code: FINANCIAL_SETTINGS_ERROR.TRANSITION,
      message: 'Accounting rule versions are managed through the accounting-rules routes.',
    });
  }
}

@Injectable()
export class FinancialSettingsService {
  private readonly logger = new Logger(FinancialSettingsService.name);

  constructor(
    private readonly repository: FinancialSettingsRepository,
    private readonly audit: FinancialAuditGateway,
    private readonly chart: FinancialChartService
  ) {}

  /** The section catalogue the tab renders. Static by design — see `settings-sections.ts`. */
  sections(): readonly FinancialSettingsSection[] {
    return FINANCIAL_SETTINGS_SECTIONS;
  }

  /** Every version of the tenant, newest first within each scope. */
  async list(
    actor: FinancialActor,
    filter: { scope?: FinancialConfigurationScope; status?: FinancialConfigurationStatus }
  ): Promise<FinancialConfigurationVersionView[]> {
    const versions = await this.repository.listVersions(actor.tenantId, filter);
    return versions.map(toVersionView);
  }

  /** One version — 404 when it is not this tenant's. */
  async get(actor: FinancialActor, id: string): Promise<FinancialConfigurationVersionView> {
    const version = await this.requireVersion(actor, id);
    return toVersionView(version);
  }

  /**
   * The version governing a DAY (today by default) for a scope.
   *
   * `null` is a legitimate answer — a tenant that has only ever drafted a configuration has
   * nothing in force — so the route reports `null` rather than 404, and the UI can say «در حال
   * حاضر نسخه منتشر‌شده‌ای وجود ندارد» instead of implying the configuration is missing.
   */
  async current(
    actor: FinancialActor,
    scope: FinancialConfigurationScope,
    day: Date = todayUtcMidnight()
  ): Promise<FinancialConfigurationVersionView | null> {
    const version = await this.repository.findInForce(actor.tenantId, scope, day);
    return version ? toVersionView(version) : null;
  }

  /** Creates a draft base-configuration version. One open draft per scope, by rule. */
  async createEntitySettings(
    actor: FinancialActor,
    input: FinancialEntitySettingsInput,
    notes: string | null
  ): Promise<FinancialConfigurationVersionView> {
    await this.assertNoOpenDraft(actor, 'ENTITY_SETTINGS');
    const payload = normalizeEntitySettingsInput(input);
    const created = await this.repository.createEntitySettingsVersion(
      actor.tenantId,
      actor.userId,
      payload,
      normalizeNotes(notes)
    );
    await this.record(actor, FINANCIAL_SETTINGS_AUDIT_ACTION.CREATE, created);
    return toVersionView(created);
  }

  /** Creates a draft fiscal-calendar version. One open draft per scope, by rule. */
  async createFiscalCalendar(
    actor: FinancialActor,
    input: FinancialFiscalCalendarInput,
    notes: string | null
  ): Promise<FinancialConfigurationVersionView> {
    await this.assertNoOpenDraft(actor, 'FISCAL_CALENDAR');
    const payload = normalizeFiscalCalendarInput(input);
    const created = await this.repository.createFiscalCalendarVersion(
      actor.tenantId,
      actor.userId,
      payload,
      normalizeNotes(notes)
    );
    await this.record(actor, FINANCIAL_SETTINGS_AUDIT_ACTION.CREATE, created);
    return toVersionView(created);
  }

  /**
   * Replaces a DRAFT base-configuration payload.
   *
   * DRAFT ONLY, and that is the publish-immutability rule in code: once a version is VALIDATED
   * the payload somebody certified may not change under it, and once PUBLISHED the payload is
   * the record of what governed. A correction after that is a NEW version — the same discipline
   * Commerce's workflow versions and HR's policy versions enforce.
   */
  async updateEntitySettingsDraft(
    actor: FinancialActor,
    id: string,
    input: FinancialEntitySettingsInput,
    notes: string | null
  ): Promise<FinancialConfigurationVersionView> {
    const version = await this.requireVersion(actor, id);
    assertVersionScope(version, 'ENTITY_SETTINGS');
    assertDraft(version);

    const payload = normalizeEntitySettingsInput(input);
    const updated = await this.repository.replaceEntitySettingsPayload(
      actor.tenantId,
      id,
      payload,
      normalizeNotes(notes)
    );
    if (!updated) throw missingVersion(id);

    await this.record(actor, FINANCIAL_SETTINGS_AUDIT_ACTION.UPDATE, updated, version);
    return toVersionView(updated);
  }

  /** Replaces a DRAFT fiscal-calendar payload. DRAFT only, for the same reason. */
  async updateFiscalCalendarDraft(
    actor: FinancialActor,
    id: string,
    input: FinancialFiscalCalendarInput,
    notes: string | null
  ): Promise<FinancialConfigurationVersionView> {
    const version = await this.requireVersion(actor, id);
    assertVersionScope(version, 'FISCAL_CALENDAR');
    assertDraft(version);

    const payload = normalizeFiscalCalendarInput(input);
    const updated = await this.repository.replaceFiscalCalendarPayload(
      actor.tenantId,
      id,
      payload,
      normalizeNotes(notes)
    );
    if (!updated) throw missingVersion(id);

    await this.record(actor, FINANCIAL_SETTINGS_AUDIT_ACTION.UPDATE, updated, version);
    return toVersionView(updated);
  }

  /**
   * DRAFT -> VALIDATED: the version is certified ready to be published.
   *
   * The payload was already validated on every write (create and update both run the domain
   * normalizers), so this act is about the DECISION, not about re-checking values — which is
   * exactly why the state exists: it separates "the draft looks right" from "somebody may now
   * put it in force".
   *
   * FS-2A / C4 — §4.4.2's VALIDATE DISPATCH IS HERE, and it runs BEFORE the stamp. A
   * `CHART_OF_ACCOUNTS` version is handed to the chart's certification gate, which refuses with the
   * chart's own codes and its complete structural report (§6.1's shape, so the screen and the gate
   * cannot disagree). Because the refusal happens above `stampTransition`, a refused certify writes
   * NOTHING: the status stays `DRAFT`, `validatedAt`/`validatedByUserId` stay null, and no audit
   * event is recorded. That ordering is the reason this call is not folded into the repository's
   * update — a stamp-then-check would need the check's failure to undo a written row.
   */
  async validate(
    actor: FinancialActor,
    id: string,
    options: FinancialLifecycleOptions = {}
  ): Promise<FinancialConfigurationVersionView> {
    const version = await this.requireVersion(actor, id, options.bookScope);
    assertLifecycleRoute(version, options);
    assertConfigurationTransition(version.status, 'VALIDATED');
    await this.assertCertifiableScope(actor, version);
    if (options.certify) await options.certify(version);

    const updated = await this.repository.stampTransition(
      actor.tenantId,
      id,
      'VALIDATED',
      { validatedAt: new Date(), validatedByUserId: actor.userId },
      options.bookScope
    );
    await this.record(actor, FINANCIAL_SETTINGS_AUDIT_ACTION.VALIDATE, updated, version);
    return toVersionView(updated);
  }

  /**
   * VALIDATED -> APPROVED: somebody OTHER than the author certifies the version may be published.
   *
   * THE FOUR-EYES RULE, AS CODE (ADR-0007 §7; `§P§17-C` for the state, `§P§17-E` for the columns).
   * Approval is the one lifecycle act whose refusal is about WHO acts rather than about WHAT state
   * the version is in, and it is enforced twice because the two layers answer different questions:
   * here the caller gets the readable `FINANCIAL_SETTINGS_SELF_APPROVAL`, and at the row
   * `FinancialConfigurationVersion_approved_four_eyes_check` makes a self-approved version
   * unrepresentable even to a writer that skips this service.
   *
   * A MACHINE ACTOR CANNOT APPROVE. `userId: null` would write `approved_by_user_id NULL`, which
   * `approved_evidence_check` forbids on an `APPROVED` row — and "approved by nobody identifiable"
   * is not approval under §7 anyway, so the refusal is a 403, not a state conflict.
   */
  async approve(
    actor: FinancialActor,
    id: string,
    options: FinancialLifecycleOptions = {}
  ): Promise<FinancialConfigurationVersionView> {
    const version = await this.requireVersion(actor, id, options.bookScope);
    assertLifecycleRoute(version, options);
    assertConfigurationTransition(version.status, 'APPROVED');

    if (actor.userId === null) {
      throw new ForbiddenException({
        statusCode: 403,
        code: FINANCIAL_SETTINGS_ERROR.APPROVER_REQUIRED,
        message: 'An approval requires an identifiable approver; a machine actor cannot approve.',
      });
    }
    if (version.createdByUserId !== null && version.createdByUserId === actor.userId) {
      throw new BadRequestException({
        statusCode: 400,
        code: FINANCIAL_SETTINGS_ERROR.SELF_APPROVAL,
        message:
          'The author of a configuration version cannot approve it; approval requires a second person.',
      });
    }

    const updated = await this.repository.stampTransition(
      actor.tenantId,
      id,
      'APPROVED',
      { approvedAt: new Date(), approvedByUserId: actor.userId },
      options.bookScope
    );
    await this.record(actor, FINANCIAL_SETTINGS_AUDIT_ACTION.APPROVE, updated, version);
    return toVersionView(updated);
  }

  /**
   * APPROVED -> PUBLISHED: the version takes effect from a stated day and replaces the one in
   * force.
   *
   * THE SUCCESSOR MUST TAKE EFFECT STRICTLY AFTER THE VERSION IT REPLACES. Publishing a
   * replacement dated before its predecessor would close the incumbent's interval before it
   * opened — a window with a negative length that no reader could interpret, and the one
   * ordering the closure arithmetic assumes. Refused here, before any write.
   *
   * The closure itself is the repository's single transaction (close incumbent, then flip
   * successor), which is also the only order the partial unique index accepts.
   */
  async publish(
    actor: FinancialActor,
    id: string,
    effectiveFrom: string,
    options: FinancialLifecycleOptions = {}
  ): Promise<FinancialConfigurationVersionView> {
    const version = await this.requireVersion(actor, id, options.bookScope);
    assertLifecycleRoute(version, options);
    assertConfigurationTransition(version.status, 'PUBLISHED');

    const day = parseEffectiveDate(effectiveFrom);
    // The publish act re-certifies against the CURRENT chart/Book facts: a chart superseded, a Book
    // re-pinned or an account deactivated after approval must not reach the governing set.
    if (options.certify) await options.certify(version);
    const incumbent = await this.repository.findOpenPublished(
      actor.tenantId,
      version.scope,
      options.bookScope
    );
    if (
      incumbent &&
      incumbent.id !== version.id &&
      incumbent.effectiveFrom &&
      day.getTime() <= incumbent.effectiveFrom.getTime()
    ) {
      throw new ConflictException({
        statusCode: 409,
        code: FINANCIAL_SETTINGS_ERROR.EFFECTIVE_DATE,
        field: 'effectiveFrom',
        message: 'A replacement version must take effect after the version it replaces.',
      });
    }

    // FS-2A / C4 — §4.4.2's PUBLISH DISPATCH. The gate is BUILT here (which decides nothing: it is a
    // closure over the actor and the version id) and RUNS inside the repository's own `$transaction`,
    // as its first statement — see `FinancialSettingsRepository.publish`. Building it here rather than
    // inside the transaction is deliberate: nothing about a chart is read or decided before the
    // transaction opens, so there is no window between "the pin was fine" and "the publish began".
    const publishedAt = new Date();
    const gate = this.publishGateFor(actor, version);
    const published = options.bookScope
      ? await this.repository.publish(
          actor.tenantId,
          id,
          day,
          actor.userId,
          publishedAt,
          gate,
          options.bookScope
        )
      : gate
        ? await this.repository.publish(actor.tenantId, id, day, actor.userId, publishedAt, gate)
        : await this.repository.publish(actor.tenantId, id, day, actor.userId, publishedAt);
    if (!published) throw missingVersion(id);

    await this.record(actor, FINANCIAL_SETTINGS_AUDIT_ACTION.PUBLISH, published, version);
    return toVersionView(published);
  }

  /**
   * §4.4.2's `validate` branch as a scope dispatch — the ONE place a lifecycle act asks a section
   * whether the version may be certified.
   *
   * A SCOPE THAT HAS NO GATE IS NOT A SPECIAL CASE: `ENTITY_SETTINGS` and `FISCAL_CALENDAR` return
   * immediately, exactly as they behaved before this phase, and their certification stays the
   * human decision FS-1 defined it as. The chart is the only scope with structural rules that a
   * database cannot express (§4.3), so it is the only one with something to add — and it adds it
   * by being CALLED, never by reaching into the repository.
   */
  private async assertCertifiableScope(
    actor: FinancialActor,
    version: FinancialConfigurationVersionWithPayload
  ): Promise<void> {
    if (version.scope !== FINANCIAL_CHART_SCOPE) return;
    await this.chart.assertCertifiable(actor, version.id);
  }

  /**
   * The gate a publish must run INSIDE its transaction, or `undefined` when the scope has none.
   *
   * `undefined` IS THE FS-1 PATH, and the two calls in `publish` above exist to keep it literally
   * that: a non-chart publish passes five arguments and no gate, byte-for-byte the call FS-1 made
   * before this phase, so nothing about its transaction, its audit event or its tests changed. The
   * chart passes the sixth argument and the gate runs — as the transaction's first statement, which
   * is where §4.4.2 puts it.
   */
  private publishGateFor(
    actor: FinancialActor,
    version: FinancialConfigurationVersionWithPayload
  ): FinancialConfigurationPublishGate | undefined {
    if (version.scope !== FINANCIAL_CHART_SCOPE) return undefined;
    return this.chart.publishGate(actor, version.id);
  }

  /**
   * -> ARCHIVED: retires a version for good. ARCHIVED is terminal.
   *
   * THE VERSION IN FORCE CANNOT BE ARCHIVED. Archiving it would leave the tenant with nothing
   * governing today, and every reader of "what applies?" would fall back to a guess. The way to
   * retire it is to publish its successor, which closes it with a real `effectiveTo` and names
   * the replacement — after which archiving the old row is bookkeeping, not a policy change.
   */
  async archive(
    actor: FinancialActor,
    id: string,
    options: FinancialLifecycleOptions = {}
  ): Promise<FinancialConfigurationVersionView> {
    const version = await this.requireVersion(actor, id, options.bookScope);
    assertLifecycleRoute(version, options);
    assertConfigurationTransition(version.status, 'ARCHIVED');

    if (version.status === 'PUBLISHED' && version.effectiveTo === null) {
      throw new ConflictException({
        statusCode: 409,
        code: FINANCIAL_SETTINGS_ERROR.IN_FORCE,
        message: 'The version in force cannot be archived; publish its successor first.',
      });
    }

    const updated = await this.repository.stampTransition(
      actor.tenantId,
      id,
      'ARCHIVED',
      { archivedAt: new Date(), archivedByUserId: actor.userId },
      options.bookScope
    );
    await this.record(actor, FINANCIAL_SETTINGS_AUDIT_ACTION.ARCHIVE, updated, version);
    return toVersionView(updated);
  }

  /** Loads a version of THIS tenant, or 404 — never "forbidden", never another tenant's row. */
  private async requireVersion(
    actor: FinancialActor,
    id: string,
    bookScope?: FinancialConfigurationBookScope
  ): Promise<FinancialConfigurationVersionWithPayload> {
    const version = await this.repository.findVersion(actor.tenantId, id, bookScope);
    if (!version) throw missingVersion(id);
    return version;
  }

  /** One open draft per scope: a second would make "the draft" ambiguous for every reader. */
  private async assertNoOpenDraft(
    actor: FinancialActor,
    scope: FinancialConfigurationScope
  ): Promise<void> {
    const draft = await this.repository.findDraft(actor.tenantId, scope);
    if (draft) {
      throw new ConflictException({
        statusCode: 409,
        code: FINANCIAL_SETTINGS_ERROR.DRAFT_EXISTS,
        draftId: draft.id,
        draftVersionNumber: draft.versionNumber,
        message: 'An open draft already exists for this scope; finish or archive it first.',
      });
    }
  }

  /**
   * Records one lifecycle act on the platform trail — best-effort, through the module's ONE
   * audit seam.
   *
   * The before/after snapshots are the point: the row already carries WHO and WHEN for each
   * transition, but only the trail answers "what did it say before", which is the question a
   * configuration dispute actually asks.
   */
  private async record(
    actor: FinancialActor,
    action: string,
    version: FinancialConfigurationVersionWithPayload,
    previous?: FinancialConfigurationVersionWithPayload
  ): Promise<void> {
    const before = previous ? snapshotOf(previous) : null;
    const after = snapshotOf(version);
    await this.audit.record(actor, {
      action,
      resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
      resourceId: version.id,
      oldValue: before ?? undefined,
      newValue: after,
      changedFields: before ? changedFieldsBetween(before, after) : Object.keys(after),
    });
  }
}

/**
 * The wire projection of a version row.
 *
 * `effectiveFrom`/`effectiveTo` go out as ISO DAYS, converted through `formatEffectiveDate` so
 * no consumer ever parses a locale string. The three `can*` flags come from the SAME
 * `FINANCIAL_CONFIGURATION_TRANSITIONS` table the service enforces, so a client that renders a
 * disabled button agrees with the server by construction rather than by luck.
 */
function toVersionView(
  version: FinancialConfigurationVersionWithPayload
): FinancialConfigurationVersionView {
  return {
    id: version.id,
    scope: version.scope,
    versionNumber: version.versionNumber,
    status: version.status,
    effectiveFrom: formatEffectiveDate(version.effectiveFrom),
    effectiveTo: formatEffectiveDate(version.effectiveTo),
    supersededById: version.supersededById ?? null,
    notes: version.notes ?? null,
    createdAt: version.createdAt.toISOString(),
    updatedAt: version.updatedAt.toISOString(),
    validatedAt: version.validatedAt ? version.validatedAt.toISOString() : null,
    approvedAt: version.approvedAt ? version.approvedAt.toISOString() : null,
    approvedByUserId: version.approvedByUserId ?? null,
    publishedAt: version.publishedAt ? version.publishedAt.toISOString() : null,
    archivedAt: version.archivedAt ? version.archivedAt.toISOString() : null,
    canValidate: canTransition(version.status, 'VALIDATED'),
    canApprove: canTransition(version.status, 'APPROVED'),
    canPublish: canTransition(version.status, 'PUBLISHED'),
    canArchive: canTransition(version.status, 'ARCHIVED'),
    ...payloadSnapshot(version),
    // D3 — added HERE, not inside `payloadSnapshot`, which the audit snapshot also consumes: an
    // FS-1 version's trail must not gain a key it never had.
    dimension: dimensionPayloadOf(version),
    book:
      version.bookLegalEntityId && version.bookFramework
        ? { legalEntityId: version.bookLegalEntityId, framework: version.bookFramework }
        : null,
    returnToTenantFrom: formatEffectiveDate(version.returnToTenantFrom),
    createdByUserId: version.createdByUserId ?? null,
    accountingRules: accountingRulesViewOf(version),
  };
}

/**
 * The typed payload of a version, in wire shape — ONE projection, used by the response AND by
 * the audit snapshot.
 *
 * Two copies of this mapping would let the trail and the API disagree about what a version said,
 * which is precisely the question an audit event exists to answer.
 */
function payloadSnapshot(version: FinancialConfigurationVersionWithPayload): {
  entitySettings: FinancialConfigurationVersionView['entitySettings'];
  fiscalCalendar: FinancialConfigurationVersionView['fiscalCalendar'];
} {
  return {
    entitySettings: version.entitySettings
      ? {
          legalName: version.entitySettings.legalName,
          baseCurrency: version.entitySettings.baseCurrency,
          displayCurrency: version.entitySettings.displayCurrency,
          currencyDisplayPolicy: version.entitySettings.currencyDisplayPolicy,
          decimalPrecision: version.entitySettings.decimalPrecision,
          numberFormat: version.entitySettings.numberFormat,
          calendarSystem: version.entitySettings.calendarSystem,
          exchangeRateEntryMode: version.entitySettings.exchangeRateEntryMode,
          activeBranchName: version.entitySettings.activeBranchName ?? null,
          currencies: version.entitySettings.currencies.map((row) => ({
            code: row.code,
            label: row.label,
            isBase: row.isBase,
          })),
        }
      : null,
    fiscalCalendar: version.fiscalCalendar
      ? {
          fiscalYear: version.fiscalCalendar.fiscalYear,
          startMonth: version.fiscalCalendar.startMonth,
          startDay: version.fiscalCalendar.startDay,
          periodCount: version.fiscalCalendar.periodCount,
          hasAdjustmentPeriod: version.fiscalCalendar.hasAdjustmentPeriod,
        }
      : null,
  };
}

/**
 * FS-2B / D3 — the `ANALYTICAL_DIMENSIONS` payload of a version, or `null` when it has none.
 *
 * WHY IT IS A SEPARATE PROJECTION AND NOT A THIRD KEY OF `payloadSnapshot`: that function feeds both
 * the response and the AUDIT snapshot, and adding a `dimension` key there would change the shape of
 * every FS-1 event's `newValue` — a trail change no decision authorises. This arm is response-only;
 * a dimension version's own writes are audited by `FinancialDimensionService` with its own
 * before/after (ceiling and level count), which is the fact an investigator asks that trail for.
 *
 * `dimensionPayloads` is an array because the child's composite FK does not read as "at most one" in
 * Prisma's direction; `[0]` is the payload, an empty array is "absent". The include orders `levels`
 * by `ordinal`, so the ladder goes out in the order the domain judges it — no re-sort here.
 */
function dimensionPayloadOf(
  version: FinancialConfigurationVersionWithPayload
): FinancialDimensionPayloadView | null {
  const payload = version.dimensionPayloads?.[0] ?? null;
  if (payload === null) return null;
  return {
    levelCeiling: payload.levelCeiling,
    notes: payload.notes ?? null,
    levels: payload.levels.map((row) => ({
      levelId: row.id,
      levelIdentityId: row.levelIdentityId,
      ordinal: row.ordinal,
      code: row.code,
      title: row.title,
      valueKind: row.valueKind,
      parentLevelId: row.parentLevelId ?? null,
      selfHierarchical: row.selfHierarchical,
      isActive: row.isActive,
    })),
  };
}

/**
 * The audit snapshot of a version: the lifecycle facts plus the payload as it stands.
 *
 * Deliberately NOT the whole row: ids, `tenantId` and the audit stamps are already in the row
 * and in the envelope, and copying them into `newValue` would make every event look like it
 * changed the tenant.
 */
function snapshotOf(version: FinancialConfigurationVersionWithPayload) {
  return {
    status: version.status,
    versionNumber: version.versionNumber,
    effectiveFrom: formatEffectiveDate(version.effectiveFrom),
    effectiveTo: formatEffectiveDate(version.effectiveTo),
    supersededById: version.supersededById ?? null,
    notes: version.notes ?? null,
    ...payloadSnapshot(version),
    // FL-015 — Book scope and accounting-rule provenance join the trail ONLY for the rows that carry
    // them, so an FS-1 event keeps exactly the keys it always had.
    ...(version.bookLegalEntityId
      ? {
          bookLegalEntityId: version.bookLegalEntityId,
          bookFramework: version.bookFramework,
          returnToTenantFrom: formatEffectiveDate(version.returnToTenantFrom),
        }
      : {}),
    ...(version.accountingRulePayloads?.length
      ? { accountingRulesDigest: accountingRulesViewOf(version)?.digest ?? null }
      : {}),
  };
}

export { toVersionView };

/** The snapshot keys whose value actually changed — what the audit event reports as touched. */
function changedFieldsBetween(
  before: Record<string, unknown>,
  after: Record<string, unknown>
): string[] {
  return Object.keys(after).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key])
  );
}

/** A `404` that names no tenant — the answer a foreign id and a missing id share. */
function missingVersion(id: string): NotFoundException {
  // ONE DEFINITION, in the repository beside the write that can also discover the row is gone.
  return versionNotFound(id);
}

/** A scope-specific route must not be usable against the other scope's version. */
function assertVersionScope(
  version: FinancialConfigurationVersionWithPayload,
  expected: FinancialConfigurationScope
): void {
  if (version.scope !== expected) {
    throw new BadRequestException({
      statusCode: 400,
      code: FINANCIAL_SETTINGS_ERROR.INVALID,
      field: 'id',
      message: `This route edits ${expected} versions, and that version is ${version.scope}.`,
    });
  }
}

/** Editing is a DRAFT-only act — the publish-immutability rule, stated once. */
function assertDraft(version: FinancialConfigurationVersionWithPayload): void {
  if (version.status !== 'DRAFT') {
    // ONE DEFINITION: the same object the write boundary throws when the state moves underneath it.
    throw notEditableVersion(version.status);
  }
}

/** An empty note is `null`, not `''` — one representation of "no note". */
function normalizeNotes(notes: string | null | undefined): string | null {
  const trimmed = (notes ?? '').trim();
  return trimmed.length === 0 ? null : trimmed;
}

/**
 * Today as UTC midnight — the shape the `DATE` comparisons use.
 *
 * The `current` route asks "which version governs today", and a UTC-midnight boundary answers
 * that without a timezone conversion that could slip a day in either direction. The calendar
 * module's `APP_TIME_ZONE` remains the authority for DISPLAY; storage stays UTC.
 */
function todayUtcMidnight(now: Date = new Date()): Date {
  return new Date(`${now.toISOString().slice(0, 10)}T00:00:00.000Z`);
}
