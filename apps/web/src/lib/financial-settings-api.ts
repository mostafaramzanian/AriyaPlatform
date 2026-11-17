import { coreGet, corePost, corePut } from './core-http';

/**
 * FS-1 — FINANCIAL SETTINGS: the configuration client for apps/web.
 *
 * MIRRORS THE BACKEND CONTRACT EXACTLY — every route below was read off
 * `apps/api/src/modules/financial/settings/settings.controller.ts` before it was written:
 *
 *   GET  /financial/settings/sections                       (the 13-section catalogue)
 *   GET  /financial/settings/current?scope=...              (the version in force, or null)
 *   GET  /financial/settings/versions?scope=&status=        (the version history)
 *   GET  /financial/settings/versions/:id                   (one version + its payload)
 *   POST /financial/settings/entity-settings/versions       (new DRAFT, 201)
 *   PUT  /financial/settings/entity-settings/versions/:id   (replace a DRAFT payload)
 *   POST /financial/settings/fiscal-calendar/versions       (new DRAFT, 201)
 *   PUT  /financial/settings/fiscal-calendar/versions/:id   (replace a DRAFT payload)
 *   POST /financial/settings/versions/:id/validate          (DRAFT -> VALIDATED)
 *   POST /financial/settings/versions/:id/approve           (VALIDATED -> APPROVED, four-eyes)
 *   POST /financial/settings/versions/:id/publish           ({ effectiveFrom })
 *   POST /financial/settings/versions/:id/archive           (-> ARCHIVED)
 *
 * WHAT IS DELIBERATELY ABSENT, AND WHY
 * ------------------------------------
 *  * NO `tenantId` ANYWHERE. The actor is derived server-side by `resolveFinancialActor(req)`
 *    and the global pipe runs with `forbidNonWhitelisted`, so a request carrying one is refused
 *    rather than silently scoped.
 *  * NO `status`, `versionNumber`, `effectiveTo` or `supersededById` on any write: the routes
 *    own each transition, the number is server-assigned, and the end date plus the successor
 *    pointer are written by the publish of the NEXT version and by nothing else.
 *  * NO `effectiveFrom` except on `publish` — a date that meant anything earlier would be a way
 *    to make a draft in force without publishing it.
 *  * NO delete: a version is retired by ARCHIVING it, which is why the history stays readable.
 *
 * `core-http` is used exclusively, so there is one session mechanism, one error mapping and one
 * response-envelope rule for the whole surface.
 */

/** Mirrors `FinancialConfigurationScope`. */
export type FinancialConfigurationScope = 'ENTITY_SETTINGS' | 'FISCAL_CALENDAR';

/**
 * Mirrors `FinancialConfigurationVersionStatus` — `DRAFT -> VALIDATED -> APPROVED -> PUBLISHED ->
 * ARCHIVED` since `§P§17-C`/`§P§17-E`. NO `SUPERSEDED` member, because being replaced is not a
 * state: a superseded version stays PUBLISHED and is recognised by its `effectiveTo` and the
 * successor's `supersededById`.
 */
export type FinancialConfigurationStatus =
  | 'DRAFT'
  | 'VALIDATED'
  | 'APPROVED'
  | 'PUBLISHED'
  | 'ARCHIVED';

/** Mirrors `FinancialSettingsSectionState`. `PREVIEW` = a real engine, no durable half. */
export type FinancialSettingsSectionState = 'ACTIVE' | 'PREVIEW' | 'PREPARED';

/** One section of the catalogue the SERVER returns — the tab never invents one. */
export interface FinancialSettingsSection {
  key: string;
  title: string;
  description: string;
  state: FinancialSettingsSectionState;
  /** The permission that authorizes EDITING the section. Reading it needs `financial.settings.read`. */
  managePermission: string;
  /** The scope whose editor writes the section, or `null` when no editor exists yet. */
  scope: FinancialConfigurationScope | null;
}

/** One currency the entity works with. */
export interface FinancialCurrencyView {
  code: string;
  label: string;
  isBase: boolean;
}

/** The base-configuration payload as the wire returns it. */
export interface FinancialEntitySettingsView {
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
}

/** The fiscal-calendar payload as the wire returns it — Jalali components, exactly as stated. */
export interface FinancialFiscalCalendarView {
  fiscalYear: number;
  startMonth: number;
  startDay: number;
  periodCount: number;
  hasAdjustmentPeriod: boolean;
}

/** One configuration version, with the transitions the SERVER currently allows. */
export interface FinancialConfigurationVersion {
  id: string;
  scope: FinancialConfigurationScope;
  versionNumber: number;
  status: FinancialConfigurationStatus;
  /** The day the version took effect, or `null` while it is not (yet) in force. */
  effectiveFrom: string | null;
  /** EXCLUSIVE end — the first day a successor governs. `null` means "still in force". */
  effectiveTo: string | null;
  /** The successor that replaced this version, when one did. */
  supersededById: string | null;
  notes: string | null;
  createdAt: string;
  updatedAt: string;
  validatedAt: string | null;
  /** `§P§17-E` — who approved it and when; ADR-0007 §7 makes both identifiable on the wire. */
  approvedAt: string | null;
  approvedByUserId: string | null;
  publishedAt: string | null;
  archivedAt: string | null;
  canValidate: boolean;
  canApprove: boolean;
  canPublish: boolean;
  canArchive: boolean;
  entitySettings: FinancialEntitySettingsView | null;
  fiscalCalendar: FinancialFiscalCalendarView | null;
}

/** The base-configuration write body. `notes` belongs to the VERSION, not to the payload. */
export interface FinancialEntitySettingsInput {
  legalName: string;
  baseCurrency: string;
  displayCurrency: string;
  currencyDisplayPolicy: string;
  decimalPrecision: number;
  numberFormat: string;
  calendarSystem: string;
  exchangeRateEntryMode: string;
  activeBranchName?: string | null;
  currencies?: { code: string; label: string; isBase?: boolean }[];
  notes?: string | null;
}

/** The fiscal-calendar write body — Jalali year, month and day, as the owner reads them. */
export interface FinancialFiscalCalendarInput {
  fiscalYear: number;
  startMonth: number;
  startDay: number;
  periodCount: number;
  hasAdjustmentPeriod?: boolean;
  notes?: string | null;
}

/** The thirteen sections, each with its permission and its state. */
export async function fetchFinancialSettingsSections(): Promise<FinancialSettingsSection[]> {
  const response = await coreGet<{ sections: FinancialSettingsSection[] }>(
    '/financial/settings/sections'
  );
  return response.sections;
}

/** The version governing TODAY for a scope — `null` when nothing has been published yet. */
export async function fetchCurrentFinancialConfiguration(
  scope: FinancialConfigurationScope
): Promise<FinancialConfigurationVersion | null> {
  const response = await coreGet<{ version: FinancialConfigurationVersion | null }>(
    `/financial/settings/current?scope=${encodeURIComponent(scope)}`
  );
  return response.version;
}

/** The version history, newest first within each scope. */
export async function fetchFinancialConfigurationVersions(
  query: { scope?: FinancialConfigurationScope; status?: FinancialConfigurationStatus } = {}
): Promise<FinancialConfigurationVersion[]> {
  const params = new URLSearchParams();
  if (query.scope) params.set('scope', query.scope);
  if (query.status) params.set('status', query.status);
  const suffix = params.toString();
  const response = await coreGet<{ items: FinancialConfigurationVersion[] }>(
    `/financial/settings/versions${suffix ? `?${suffix}` : ''}`
  );
  return response.items;
}

/** One version, with its payload and the transitions the server allows. */
export async function fetchFinancialConfigurationVersion(
  id: string
): Promise<FinancialConfigurationVersion> {
  const response = await coreGet<{ version: FinancialConfigurationVersion }>(
    `/financial/settings/versions/${encodeURIComponent(id)}`
  );
  return response.version;
}

/** Opens a DRAFT base-configuration version. */
export async function createFinancialEntitySettingsVersion(
  input: FinancialEntitySettingsInput
): Promise<FinancialConfigurationVersion> {
  const response = await corePost<{ version: FinancialConfigurationVersion }>(
    '/financial/settings/entity-settings/versions',
    input
  );
  return response.version;
}

/** Replaces a DRAFT base-configuration payload — a full replacement, not a patch. */
export async function updateFinancialEntitySettingsVersion(
  id: string,
  input: FinancialEntitySettingsInput
): Promise<FinancialConfigurationVersion> {
  const response = await corePut<{ version: FinancialConfigurationVersion }>(
    `/financial/settings/entity-settings/versions/${encodeURIComponent(id)}`,
    input
  );
  return response.version;
}

/** Opens a DRAFT fiscal-calendar version. */
export async function createFinancialFiscalCalendarVersion(
  input: FinancialFiscalCalendarInput
): Promise<FinancialConfigurationVersion> {
  const response = await corePost<{ version: FinancialConfigurationVersion }>(
    '/financial/settings/fiscal-calendar/versions',
    input
  );
  return response.version;
}

/** Replaces a DRAFT fiscal-calendar payload. */
export async function updateFinancialFiscalCalendarVersion(
  id: string,
  input: FinancialFiscalCalendarInput
): Promise<FinancialConfigurationVersion> {
  const response = await corePut<{ version: FinancialConfigurationVersion }>(
    `/financial/settings/fiscal-calendar/versions/${encodeURIComponent(id)}`,
    input
  );
  return response.version;
}

/** DRAFT -> VALIDATED. */
export async function validateFinancialConfigurationVersion(
  id: string
): Promise<FinancialConfigurationVersion> {
  const response = await corePost<{ version: FinancialConfigurationVersion }>(
    `/financial/settings/versions/${encodeURIComponent(id)}/validate`
  );
  return response.version;
}

/**
 * VALIDATED -> APPROVED, by somebody OTHER than the version's author.
 *
 * The server answers `FINANCIAL_SETTINGS_SELF_APPROVAL` when the caller IS the author — the
 * four-eyes rule of ADR-0007 §7 — and `FINANCIAL_SETTINGS_APPROVER_REQUIRED` when no identifiable
 * actor exists. The UI needs no pre-check: the refusal is rendered by code like every other.
 */
export async function approveFinancialConfigurationVersion(
  id: string
): Promise<FinancialConfigurationVersion> {
  const response = await corePost<{ version: FinancialConfigurationVersion }>(
    `/financial/settings/versions/${encodeURIComponent(id)}/approve`
  );
  return response.version;
}

/**
 * APPROVED -> PUBLISHED, effective from the stated ISO day, replacing the version in force.
 *
 * `effectiveFrom` is `YYYY-MM-DD` on PURPOSE: the wire carries an unambiguous calendar day and
 * the FORM renders the choice in Jalali, so the conversion happens once, at the edge, instead of
 * in two places that could disagree.
 */
export async function publishFinancialConfigurationVersion(
  id: string,
  effectiveFrom: string
): Promise<FinancialConfigurationVersion> {
  const response = await corePost<{ version: FinancialConfigurationVersion }>(
    `/financial/settings/versions/${encodeURIComponent(id)}/publish`,
    { effectiveFrom }
  );
  return response.version;
}

/** -> ARCHIVED. The version in force cannot be archived; publish its successor first. */
export async function archiveFinancialConfigurationVersion(
  id: string
): Promise<FinancialConfigurationVersion> {
  const response = await corePost<{ version: FinancialConfigurationVersion }>(
    `/financial/settings/versions/${encodeURIComponent(id)}/archive`
  );
  return response.version;
}