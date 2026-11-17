import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  ACCOUNTING_BOOK_POLICY_GATEWAY,
  type AccountingBookPolicyGateway,
  type AccountingBookPolicyRequestSubject,
} from '../../../bridges/accounting-book-policy.contract';
import { FinancialAuditGateway } from '../financial-audit.gateway';
import { FINANCIAL_AUDIT_RESOURCE } from '../financial.constants';
import type { FinancialActor } from '../financial-actor';
import {
  FINANCIAL_POLICY_ERROR,
  bookOverrideAllowed,
  findFinancialPolicyArea,
} from '../policy/financial-policy';
import {
  resolveBookPolicy,
  type BookOverrideDescriptor,
  type BookPolicyResolution,
} from '../policy/financial-policy.book-resolution';
import type { PolicyVersionDescriptor } from '../policy/financial-policy.resolution';
import {
  eventAccountMappingContextFromSnapshot,
  validateEventAccountMapping,
  type PolicyFinding,
} from '../policy/financial-policy.validation';
import { FinancialReferenceReaderService } from '../reference/financial-reference-reader.service';
import {
  isoDay,
  normalizeAccountingRulesInput,
  parseDay,
  toCandidate,
  type AccountingRulesInput,
  type AccountingRulesPayload,
  type AccountingRulesWindow,
} from './accounting-rules';
import { FINANCIAL_SETTINGS_ERROR } from './settings';
import {
  FinancialSettingsRepository,
  TENANT_CONFIGURATION_BOOK_SCOPE,
  type FinancialConfigurationBookScope,
  type FinancialConfigurationVersionWithPayload,
} from './settings.repository';
import {
  FINANCIAL_SETTINGS_AUDIT_ACTION,
  FinancialSettingsService,
  toVersionView,
  type FinancialConfigurationVersionView,
  type FinancialLifecycleOptions,
} from './settings.service';

/** The Book facts a Book-scoped act runs against — ALWAYS produced by Accounting, never by a client. */
export interface ResolvedBookContext {
  readonly accountingBookId: string;
  readonly bookScope: FinancialConfigurationBookScope & {
    bookLegalEntityId: string;
    bookFramework: string;
  };
  readonly legalEntityName: string;
  readonly framework: string;
  readonly chartVersionId: string;
}

/** Everything a Book route needs to know about who is asking. `claims` are the verified token claims. */
export interface FinancialBookSubject {
  readonly actor: FinancialActor;
  readonly claims: unknown;
}

const EVENT_ACCOUNT_MAPPING = 'event-account-mapping';

/**
 * FL-015 — the `ACCOUNTING_RULES` application surface for the Tenant and for Books.
 *
 * WHAT IT REUSES, AND WHY THAT IS THE DESIGN:
 *   * lifecycle and four-eyes approval → `FinancialSettingsService` (no second approval path);
 *   * effective-source resolution → `resolveBookPolicy` (no second resolver);
 *   * account and dimension validation → `validateEventAccountMapping` against the PINNED chart's
 *     published `financial-reference/v1` snapshot (no second validator);
 *   * Book identity, Book access, chart acceptance and register ownership → Accounting, through the
 *     neutral `ACCOUNTING_BOOK_POLICY_GATEWAY` (Financial reads no Accounting table).
 */
@Injectable()
export class FinancialAccountingRulesService {
  constructor(
    private readonly repository: FinancialSettingsRepository,
    private readonly settings: FinancialSettingsService,
    private readonly reference: FinancialReferenceReaderService,
    private readonly audit: FinancialAuditGateway,
    @Optional()
    @Inject(ACCOUNTING_BOOK_POLICY_GATEWAY)
    private readonly gateway?: AccountingBookPolicyGateway
  ) {}

  /* ----------------------------- Book identity ----------------------------- */

  async resolveBook(
    subject: FinancialBookSubject,
    accountingBookId: string,
    intent: 'READ' | 'MANAGE'
  ): Promise<ResolvedBookContext> {
    const result = await this.requireGateway().resolve(
      this.subjectOf(subject),
      accountingBookId,
      intent
    );
    if (result.outcome === 'REFUSED') {
      if (result.code === 'ACCOUNTING_BOOK_REQUIRES_CONFIGURATION') {
        throw new ConflictException({
          statusCode: 409,
          code: FINANCIAL_SETTINGS_ERROR.BOOK_REQUIRES_CONFIGURATION,
          message:
            'The accounting book exists but its legal entity, framework or chart is not configured.',
        });
      }
      throw new NotFoundException({
        statusCode: 404,
        code: FINANCIAL_SETTINGS_ERROR.BOOK_NOT_FOUND,
        message: 'That accounting book does not exist or is not available to you.',
      });
    }
    return {
      accountingBookId: result.book.accountingBookId,
      bookScope: {
        bookLegalEntityId: result.book.legalEntityId,
        bookFramework: result.book.framework,
      },
      legalEntityName: result.book.legalEntityName,
      framework: result.book.framework,
      chartVersionId: result.book.chartVersionId,
    };
  }

  async listBooks(subject: FinancialBookSubject, afterBookId?: string) {
    return this.requireGateway().list(this.subjectOf(subject), afterBookId);
  }

  /* ----------------------------- drafts ----------------------------- */

  async createDraft(
    subject: FinancialBookSubject,
    book: ResolvedBookContext | null,
    areaKey: string,
    input: AccountingRulesInput,
    windowInput: { effectiveTo?: unknown; returnToTenantFrom?: unknown },
    notes: string | null
  ): Promise<FinancialConfigurationVersionView> {
    this.assertAreaAt(areaKey, book);
    const payload = normalizeAccountingRulesInput(input, book ? 'BOOK' : 'TENANT');
    const window = this.windowOf(windowInput, book);
    const scope = book?.bookScope ?? TENANT_CONFIGURATION_BOOK_SCOPE;
    await this.assertChartPin(subject.actor.tenantId, payload.chartVersionId);
    const draft = await this.repository.findDraft(
      subject.actor.tenantId,
      'ACCOUNTING_RULES',
      scope
    );
    if (draft) {
      throw new ConflictException({
        statusCode: 409,
        code: FINANCIAL_SETTINGS_ERROR.DRAFT_EXISTS,
        draftId: draft.id,
        draftVersionNumber: draft.versionNumber,
        message: 'An open draft already exists for this scope; finish or archive it first.',
      });
    }
    const created = await this.repository.createAccountingRulesVersion(
      subject.actor.tenantId,
      subject.actor.userId,
      scope,
      payload,
      window,
      normalizeNotes(notes)
    );
    await this.record(subject.actor, FINANCIAL_SETTINGS_AUDIT_ACTION.CREATE, created, null, book);
    return toVersionView(created);
  }

  async updateDraft(
    subject: FinancialBookSubject,
    book: ResolvedBookContext | null,
    id: string,
    input: AccountingRulesInput,
    windowInput: { effectiveTo?: unknown; returnToTenantFrom?: unknown },
    notes: string | null
  ): Promise<FinancialConfigurationVersionView> {
    const scope = book?.bookScope ?? TENANT_CONFIGURATION_BOOK_SCOPE;
    const before = await this.requireRulesVersion(subject.actor, id, scope);
    const payload = normalizeAccountingRulesInput(input, book ? 'BOOK' : 'TENANT');
    await this.assertChartPin(subject.actor.tenantId, payload.chartVersionId);
    const updated = await this.repository.replaceAccountingRulesPayload(
      subject.actor.tenantId,
      id,
      scope,
      payload,
      this.windowOf(windowInput, book),
      normalizeNotes(notes)
    );
    if (!updated) throw notFound(id);
    await this.record(subject.actor, FINANCIAL_SETTINGS_AUDIT_ACTION.UPDATE, updated, before, book);
    return toVersionView(updated);
  }

  async list(actor: FinancialActor, book: ResolvedBookContext | null) {
    const rows = await this.repository.listAccountingRuleVersions(
      actor.tenantId,
      book?.bookScope ?? TENANT_CONFIGURATION_BOOK_SCOPE
    );
    return rows.map(toVersionView);
  }

  async get(actor: FinancialActor, book: ResolvedBookContext | null, id: string) {
    return toVersionView(
      await this.requireRulesVersion(actor, id, book?.bookScope ?? TENANT_CONFIGURATION_BOOK_SCOPE)
    );
  }

  /* ----------------------------- lifecycle (reused) ----------------------------- */

  lifecycleOptions(
    subject: FinancialBookSubject,
    book: ResolvedBookContext | null
  ): FinancialLifecycleOptions {
    return {
      route: 'ACCOUNTING_RULES',
      ...(book ? { bookScope: book.bookScope } : {}),
      certify: (version) => this.certify(subject, version, book),
    };
  }

  validate(subject: FinancialBookSubject, book: ResolvedBookContext | null, id: string) {
    return this.settings.validate(subject.actor, id, this.lifecycleOptions(subject, book));
  }

  approve(subject: FinancialBookSubject, book: ResolvedBookContext | null, id: string) {
    const { certify: _certify, ...options } = this.lifecycleOptions(subject, book);
    return this.settings.approve(subject.actor, id, options);
  }

  publish(
    subject: FinancialBookSubject,
    book: ResolvedBookContext | null,
    id: string,
    effectiveFrom: string
  ) {
    return this.settings.publish(
      subject.actor,
      id,
      effectiveFrom,
      this.lifecycleOptions(subject, book)
    );
  }

  archive(subject: FinancialBookSubject, book: ResolvedBookContext | null, id: string) {
    const { certify: _certify, ...options } = this.lifecycleOptions(subject, book);
    return this.settings.archive(subject.actor, id, options);
  }

  /* ----------------------------- certification ----------------------------- */

  /**
   * THE CHART AND REFERENCE GATE, run at VALIDATE and again at PUBLISH. Refuses with every finding at
   * once (422), so a reviewer sees the whole list. For a Book it ALSO asks Accounting whether the chart
   * pin is the Book's own, accepted chart and whether every account and register is the Book's.
   */
  async certify(
    subject: FinancialBookSubject,
    version: FinancialConfigurationVersionWithPayload,
    book: ResolvedBookContext | null
  ): Promise<void> {
    const payload = version.accountingRulePayloads?.[0];
    if (!payload) throw notFound(version.id);
    const findings: PolicyFinding[] = [];

    if (book) {
      if (!version.effectiveTo || !version.returnToTenantFrom) {
        findings.push({
          code: FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_WINDOW_INVALID,
          field: 'effectiveTo',
          message:
            'A Book override must state both its end date and the date the Tenant policy resumes.',
        });
      }
      if (payload.chartVersionId !== book.chartVersionId) {
        throw unprocessable([
          {
            code: FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_CHART_MISMATCH,
            field: 'chartVersionId',
            message: `The override names chart ${payload.chartVersionId}, but the Book is bound to chart ${book.chartVersionId}.`,
          },
        ]);
      }
    }

    const snapshot = await this.reference
      .readPublishedSnapshot({ tenantId: version.tenantId, chartVersionId: payload.chartVersionId })
      .catch((error: unknown) => {
        throw unprocessable([
          {
            code: FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_CHART_UNSTATED,
            field: 'chartVersionId',
            message:
              error instanceof Error
                ? `The pinned chart is not a published chart: ${error.message}`
                : 'The pinned chart is not a published chart.',
          },
        ]);
      });
    const entity = await this.repository.findInForce(
      version.tenantId,
      'ENTITY_SETTINGS',
      new Date()
    );
    const baseCurrency = entity?.entitySettings?.baseCurrency;
    if (!baseCurrency) {
      throw new ConflictException({
        statusCode: 409,
        code: 'POLICY_BASE_CONFIGURATION_UNAVAILABLE',
        message: 'No base financial configuration is in force, so the mapping cannot be validated.',
      });
    }
    const context = eventAccountMappingContextFromSnapshot(snapshot, baseCurrency);
    const mappings = (accountingRulesPayloadOf(version) as AccountingRulesPayload).mappings;
    for (const mapping of mappings) {
      const result = validateEventAccountMapping(toCandidate(mapping), context);
      findings.push(
        // FL-015: a Tenant mapping has no register by rule; the validator's register check applies to Books.
        ...result.errors.filter(
          (finding) => book || finding.code !== FINANCIAL_POLICY_ERROR.JOURNAL_REQUIRED
        )
      );
    }

    if (book) {
      const accountIds = mappings.flatMap((mapping) =>
        mapping.lines.map((line) => line.accountIdentityId)
      );
      const journals = [...new Set(mappings.map((mapping) => mapping.journalId))];
      for (const journalId of journals.length ? journals : [null]) {
        const checked = await this.requireGateway().checkReferences(
          this.subjectOf(subject),
          book.accountingBookId,
          { accountIdentityIds: accountIds, journalId }
        );
        if (checked.outcome !== 'CHECKED') throw notFoundBook();
        const check = checked.check;
        if (!check.chartAccepted) {
          findings.push({
            code: FINANCIAL_POLICY_ERROR.BOOK_CHART_UNKNOWN,
            field: 'chartVersionId',
            message:
              'Accounting has not accepted this chart for the Book (no reference projection exists).',
          });
        }
        for (const id of check.unknownAccountIdentityIds) {
          findings.push({
            code: FINANCIAL_POLICY_ERROR.ACCOUNT_UNKNOWN,
            field: 'accountIdentityId',
            message: `Account ${id} is not in the Book's accepted chart.`,
          });
        }
        for (const id of check.nonPostableAccountIdentityIds) {
          findings.push({
            code: FINANCIAL_POLICY_ERROR.ACCOUNT_NOT_POSTING,
            field: 'accountIdentityId',
            message: `Account ${id} is not posting-capable in the Book's accepted chart.`,
          });
        }
        if (journalId !== null && check.journalBelongsToBook === false) {
          findings.push({
            code: FINANCIAL_POLICY_ERROR.JOURNAL_REQUIRED,
            field: 'journalId',
            message: `Journal ${journalId} is not a register of this Book.`,
          });
        }
      }
    }
    if (findings.length > 0) throw unprocessable(dedupe(findings));
  }

  /* ----------------------------- effective policy ----------------------------- */

  /**
   * THE EFFECTIVE POLICY FOR ONE BOOK, AREA AND DAY — composed from persisted rows and `resolveBookPolicy`.
   * The Book's chart is admitted to the resolver only when Accounting has accepted it; otherwise the
   * resolver receives `null` and refuses with `POLICY_BOOK_CHART_UNKNOWN` (fail closed).
   */
  async effective(
    subject: FinancialBookSubject,
    book: ResolvedBookContext,
    areaKey: string,
    businessDate: string
  ) {
    parseDay(businessDate, 'businessDate');
    const area = findFinancialPolicyArea(areaKey);
    const tenantId = subject.actor.tenantId;
    const acceptance = await this.requireGateway().checkReferences(
      this.subjectOf(subject),
      book.accountingBookId,
      {
        accountIdentityIds: [],
        journalId: null,
      }
    );
    if (acceptance.outcome !== 'CHECKED') throw notFoundBook();

    const scope = area?.scope ?? null;
    const tenantRows = scope ? await this.repository.listVersions(tenantId, { scope }) : [];
    const bookRows = scope
      ? await this.repository.listVersions(tenantId, { scope }, book.bookScope)
      : [];
    const tenantVersions: PolicyVersionDescriptor[] = tenantRows.map((row) => ({
      id: row.id,
      scope: row.scope,
      versionNumber: row.versionNumber,
      status: row.status,
      effectiveFrom: isoDay(row.effectiveFrom),
      effectiveTo: isoDay(row.effectiveTo),
      chartVersionId: row.accountingRulePayloads?.[0]?.chartVersionId ?? null,
    }));
    const overrides: BookOverrideDescriptor[] = bookRows
      .filter((row) => row.status !== 'ARCHIVED')
      .map((row) => ({
        bookId: book.accountingBookId,
        areaKey,
        versionId: row.id,
        status: row.status,
        effectiveFrom: isoDay(row.effectiveFrom) ?? '',
        effectiveTo: isoDay(row.effectiveTo),
        chartVersionId: row.accountingRulePayloads?.[0]?.chartVersionId ?? null,
        returnToTenantFrom: isoDay(row.returnToTenantFrom),
      }))
      // A row that never took effect (never published) has no start day; the resolver ignores
      // non-PUBLISHED rows for governance but would read an empty start as a malformed window.
      .filter((row) => row.status === 'PUBLISHED' || row.effectiveFrom !== '');

    const resolution: BookPolicyResolution = resolveBookPolicy(
      {
        tenantId,
        bookId: book.accountingBookId,
        areaKey,
        businessDate,
        tenantChartVersionId: null,
        bookChartVersionId: acceptance.check.chartAccepted ? book.chartVersionId : null,
      },
      tenantVersions,
      overrides
    );
    const governing =
      resolution.outcome === 'RESOLVED' && resolution.versionId
        ? ([...tenantRows, ...bookRows].find((row) => row.id === resolution.versionId) ?? null)
        : null;
    const governingView = governing ? toVersionView(governing) : null;
    return {
      book: {
        accountingBookId: book.accountingBookId,
        legalEntityId: book.bookScope.bookLegalEntityId,
        legalEntityName: book.legalEntityName,
        framework: book.framework,
        chartVersionId: book.chartVersionId,
        chartAccepted: acceptance.check.chartAccepted,
      },
      areaKey,
      ownership: area?.ownership ?? null,
      overrideAllowed: area ? bookOverrideAllowed(area) : false,
      businessDate,
      resolution,
      governingVersion: governingView,
      // FL-015: the register is never inherited. An inherited Tenant mapping carries none, so the Book's
      // register remains unresolved until the Book states one (fail closed, never a default).
      journalRegister:
        governingView?.book && governingView.accountingRules
          ? {
              outcome: 'RESOLVED' as const,
              source: 'BOOK' as const,
              journalIds: [
                ...new Set(governingView.accountingRules.mappings.map((m) => m.journalId)),
              ],
            }
          : { outcome: 'REFUSED' as const, code: FINANCIAL_POLICY_ERROR.NO_BOOK_POLICY },
    };
  }

  /* ----------------------------- helpers ----------------------------- */

  private assertAreaAt(areaKey: string, book: ResolvedBookContext | null): void {
    const area = findFinancialPolicyArea(areaKey);
    const allowed =
      areaKey === EVENT_ACCOUNT_MAPPING &&
      area !== undefined &&
      (book === null || bookOverrideAllowed(area));
    if (!allowed) {
      throw new ConflictException({
        statusCode: 409,
        code: FINANCIAL_SETTINGS_ERROR.BOOK_SCOPE_NOT_ALLOWED,
        areaKey,
        ownership: area?.ownership ?? null,
        message: book
          ? 'This policy area cannot be overridden by a Book.'
          : 'Only the event-account mapping is managed through this route.',
      });
    }
  }

  /** The pin must name a chart version of THIS tenant; anything else would be refused by the FK as a 500. */
  private async assertChartPin(tenantId: string, chartVersionId: string): Promise<void> {
    const chart = await this.repository.findVersion(tenantId, chartVersionId);
    if (!chart || chart.scope !== 'CHART_OF_ACCOUNTS') {
      throw unprocessable([
        {
          code: FINANCIAL_POLICY_ERROR.BOOK_OVERRIDE_CHART_UNSTATED,
          field: 'chartVersionId',
          message: 'The mapping must name a chart version of this organisation.',
        },
      ]);
    }
  }

  private windowOf(
    input: { effectiveTo?: unknown; returnToTenantFrom?: unknown },
    book: ResolvedBookContext | null
  ): AccountingRulesWindow {
    if (!book) {
      if (input.effectiveTo != null || input.returnToTenantFrom != null) {
        throw new BadRequestException({
          statusCode: 400,
          code: FINANCIAL_SETTINGS_ERROR.INVALID,
          field: 'returnToTenantFrom',
          message: 'A Tenant version has no override window.',
        });
      }
      return { effectiveTo: null, returnToTenantFrom: null };
    }
    const effectiveTo =
      input.effectiveTo == null ? null : parseDay(input.effectiveTo, 'effectiveTo');
    const returnToTenantFrom =
      input.returnToTenantFrom == null
        ? null
        : parseDay(input.returnToTenantFrom, 'returnToTenantFrom');
    if (effectiveTo && returnToTenantFrom && returnToTenantFrom.getTime() < effectiveTo.getTime()) {
      throw new BadRequestException({
        statusCode: 400,
        code: FINANCIAL_SETTINGS_ERROR.INVALID,
        field: 'returnToTenantFrom',
        message: 'The Tenant policy cannot resume before the override ends.',
      });
    }
    return { effectiveTo, returnToTenantFrom };
  }

  private async requireRulesVersion(
    actor: FinancialActor,
    id: string,
    scope: FinancialConfigurationBookScope
  ): Promise<FinancialConfigurationVersionWithPayload> {
    const version = await this.repository.findVersion(actor.tenantId, id, scope);
    if (!version || version.scope !== 'ACCOUNTING_RULES') throw notFound(id);
    return version;
  }

  private requireGateway(): AccountingBookPolicyGateway {
    if (!this.gateway) {
      throw new ServiceUnavailableException({
        statusCode: 503,
        code: FINANCIAL_SETTINGS_ERROR.BOOK_DIRECTORY_UNAVAILABLE,
        message: 'Accounting book identity is not available in this runtime.',
      });
    }
    return this.gateway;
  }

  private subjectOf(subject: FinancialBookSubject): AccountingBookPolicyRequestSubject {
    if (!subject.actor.userId) {
      throw new NotFoundException({
        statusCode: 404,
        code: FINANCIAL_SETTINGS_ERROR.BOOK_NOT_FOUND,
      });
    }
    return {
      tenantId: subject.actor.tenantId,
      userId: subject.actor.userId,
      claims: subject.claims ?? null,
    };
  }

  private async record(
    actor: FinancialActor,
    action: string,
    version: FinancialConfigurationVersionWithPayload,
    previous: FinancialConfigurationVersionWithPayload | null,
    book: ResolvedBookContext | null
  ): Promise<void> {
    const after = toVersionView(version);
    await this.audit.record(actor, {
      action,
      resource: FINANCIAL_AUDIT_RESOURCE.SETTINGS,
      resourceId: version.id,
      oldValue: previous
        ? { digest: toVersionView(previous).accountingRules?.digest ?? null }
        : undefined,
      newValue: {
        status: after.status,
        versionNumber: after.versionNumber,
        scope: after.scope,
        accountingBookId: book?.accountingBookId ?? null,
        book: after.book,
        effectiveTo: after.effectiveTo,
        returnToTenantFrom: after.returnToTenantFrom,
        accountingRulesDigest: after.accountingRules?.digest ?? null,
      },
      changedFields: ['accountingRules'],
    });
  }
}

function accountingRulesPayloadOf(
  version: FinancialConfigurationVersionWithPayload
): AccountingRulesPayload {
  const payload = version.accountingRulePayloads[0];
  return {
    ruleContractVersion: payload.ruleContractVersion,
    chartVersionId: payload.chartVersionId,
    mappings: payload.mappings.map((mapping) => ({
      sourceContext: mapping.sourceContext,
      sourceType: mapping.sourceType,
      sourceState: mapping.sourceState,
      journalId: mapping.journalId ?? null,
      ruleVersion: mapping.ruleVersion,
      amountSource:
        mapping.amountSource as AccountingRulesPayload['mappings'][number]['amountSource'],
      effectiveFrom: mapping.effectiveFrom,
      effectiveTo: mapping.effectiveTo,
      lines: mapping.lines.map((line) => ({
        role: line.role as 'DEBIT' | 'CREDIT',
        accountIdentityId: line.accountIdentityId,
        ordinal: line.ordinal,
        dimensions: line.dimensions.map((d) => ({
          levelIdentityId: d.levelIdentityId,
          valueId: d.valueId,
        })),
      })),
    })),
  };
}

function normalizeNotes(notes: string | null | undefined): string | null {
  const trimmed = typeof notes === 'string' ? notes.trim() : '';
  return trimmed === '' ? null : trimmed.slice(0, 500);
}

function dedupe(findings: PolicyFinding[]): PolicyFinding[] {
  const seen = new Set<string>();
  return findings.filter((finding) => {
    const key = `${finding.code}|${finding.field}|${finding.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function unprocessable(findings: PolicyFinding[]) {
  return new UnprocessableEntityException({
    statusCode: 422,
    code: FINANCIAL_SETTINGS_ERROR.ACCOUNTING_RULES_INVALID,
    findings,
    message: 'The accounting rule version does not validate against its pinned chart.',
  });
}

function notFound(id: string) {
  return new NotFoundException({
    statusCode: 404,
    code: 'FINANCIAL_SETTINGS_VERSION_NOT_FOUND',
    id,
    message: 'That configuration version does not exist.',
  });
}

function notFoundBook() {
  return new NotFoundException({
    statusCode: 404,
    code: FINANCIAL_SETTINGS_ERROR.BOOK_NOT_FOUND,
    message: 'That accounting book does not exist or is not available to you.',
  });
}
