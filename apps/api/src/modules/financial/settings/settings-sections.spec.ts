import { Permissions, PermissionsByDomain } from '../../../auth/rbac/constants/permissions';
import {
  FINANCIAL_SETTINGS_SECTIONS,
  FINANCIAL_SETTINGS_TAB_PERMISSIONS,
  canEditFinancialSettingsSection,
  canOpenFinancialSettings,
  findFinancialSettingsSection,
} from './settings-sections';

/**
 * FS-1 — THE THIRTEEN SECTIONS: the tab's contract, proved from the catalogue itself.
 *
 * WHY THESE ASSERTIONS EXIST AT ALL
 * --------------------------------
 * The catalogue is DATA, and data drifts: a section added with a typo'd permission would render
 * an editor nobody can save, and a `PREPARED` section that quietly acquired a scope would ship
 * a form with no engine behind it. Each test below pins one of those failure modes:
 *
 *   * exactly thirteen sections, four of them live (FS-2A / C3 added the chart of accounts, and
 *     FS-2B / D6 the analytical dimensions);
 *   * every advertised permission is a member of the FINANCIAL domain (the only permission
 *     strings that exist), so a rename cannot leave an orphan gate;
 *   * the tab gate is the eight settings remits and NOT the check-request ones — a clerk with
 *     `financial.check.read` must not reach the configuration surface;
 *   * `PREPARED` means no editor (`scope === null`), and `ACTIVE` means one.
 */
describe('financial settings — the section catalogue', () => {
  it('has exactly fourteen sections, and the four live editors follow the overview', () => {
    expect(FINANCIAL_SETTINGS_SECTIONS).toHaveLength(14);
    // WP-FINANCIAL-CONFIGURATION put `configuration-overview` in front of everything: it is the
    // screen that says what is configured and what is not, so it is the one a reader lands on.
    // The LIVE editors remain a run of FOUR right after it (FS-2A / C3 added the chart, FS-2B /
    // D6 the dimensions).
    expect(FINANCIAL_SETTINGS_SECTIONS[0].key).toBe('configuration-overview');
    expect(FINANCIAL_SETTINGS_SECTIONS.slice(1, 5).map((section) => section.key)).toEqual([
      'entity-settings',
      'fiscal-calendar',
      'chart-of-accounts',
      'analytical-dimensions',
    ]);
    expect(
      FINANCIAL_SETTINGS_SECTIONS.filter((section) => section.state === 'ACTIVE').map(
        (section) => section.scope
      )
    ).toEqual([
      'ENTITY_SETTINGS',
      'FISCAL_CALENDAR',
      'CHART_OF_ACCOUNTS',
      'ANALYTICAL_DIMENSIONS',
    ]);
  });

  it('marks the two previewable sections PREVIEW, with no scope and no editor', () => {
    // `PREVIEW` is not a synonym for `ACTIVE`: the engine answers questions, nothing is stored.
    // A section may only claim it while publishing a mapping is impossible (`§P§17-A`), and the
    // assertion is that the catalogue never gives a preview a version scope — a scope is what an
    // editor writes.
    const preview = FINANCIAL_SETTINGS_SECTIONS.filter(
      (section) => section.state === 'PREVIEW'
    );
    expect(preview.map((section) => section.key)).toEqual([
      'configuration-overview',
      'accounting-rules',
    ]);
    for (const section of preview) {
      expect({ key: section.key, scope: section.scope }).toEqual({ key: section.key, scope: null });
    }
  });

  it('marks every remaining section PREPARED with no editor and no scope', () => {
    const prepared = FINANCIAL_SETTINGS_SECTIONS.filter(
      (section) => section.state === 'PREPARED'
    );
    // Eight, not thirteen: FS-2A / C3 moved `chart-of-accounts`, FS-2B / D6 moved
    // `analytical-dimensions`, and WP-FINANCIAL-CONFIGURATION moved `accounting-rules` into the
    // previewable set while adding `configuration-overview` to it.
    expect(prepared).toHaveLength(8);
    for (const section of prepared) {
      // A PREPARED section must not name a scope: a scope is what an editor writes, and there is
      // no editor. This is the mechanism that keeps a half-built section from looking live.
      expect({ key: section.key, scope: section.scope }).toEqual({
        key: section.key,
        scope: null,
      });
    }
    for (const section of FINANCIAL_SETTINGS_SECTIONS.filter((s) => s.state === 'ACTIVE')) {
      expect(section.scope).not.toBeNull();
    }
  });

  it('uses unique, stable, kebab-case keys and never a Persian title as a key', () => {
    const keys = FINANCIAL_SETTINGS_SECTIONS.map((section) => section.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const key of keys) expect(key).toMatch(/^[a-z]+(-[a-z]+)*$/);
  });

  it('gives every section a title and a description in Persian', () => {
    for (const section of FINANCIAL_SETTINGS_SECTIONS) {
      expect(section.title.trim().length).toBeGreaterThan(0);
      expect(section.description.trim().length).toBeGreaterThan(0);
      // A Persian title: at least one Arabic-script letter. A Latin-only title would mean an
      // untranslated placeholder shipped to the screen.
      expect(section.title).toMatch(/[\u0600-\u06FF]/);
    }
  });

  it('advertises only permissions that exist in the FINANCIAL domain', () => {
    const financial = new Set<string>(PermissionsByDomain.FINANCIAL);
    for (const section of FINANCIAL_SETTINGS_SECTIONS) {
      expect({ key: section.key, known: financial.has(section.managePermission) }).toEqual({
        key: section.key,
        known: true,
      });
    }
  });

  it('gates the tab on the eight settings remits — and never on a check-request one', () => {
    expect([...FINANCIAL_SETTINGS_TAB_PERMISSIONS].sort()).toEqual(
      [
        Permissions.FINANCIAL_SETTINGS_READ,
        Permissions.FINANCIAL_SETTINGS_MANAGE,
        Permissions.FINANCIAL_CHART_MANAGE,
        Permissions.FINANCIAL_DIMENSIONS_MANAGE,
        Permissions.FINANCIAL_ACCOUNTING_RULES_MANAGE,
        Permissions.FINANCIAL_PAYROLL_RULES_MANAGE,
        Permissions.FINANCIAL_TAX_RULES_MANAGE,
        Permissions.FINANCIAL_INTEGRATION_MANAGE,
      ].sort()
    );
    const checkRemits = Object.values(Permissions).filter((permission) =>
      permission.startsWith('financial.check.')
    );
    expect(checkRemits.length).toBeGreaterThan(0);
    for (const permission of checkRemits) {
      expect(FINANCIAL_SETTINGS_TAB_PERMISSIONS).not.toContain(permission);
    }
  });
});

describe('financial settings — the access decisions', () => {
  it('opens the tab for ANY one of the eight remits and for nothing else', () => {
    expect(canOpenFinancialSettings([])).toBe(false);
    expect(canOpenFinancialSettings(['financial.check.read'])).toBe(false);
    expect(canOpenFinancialSettings(['users.read'])).toBe(false);
    for (const permission of FINANCIAL_SETTINGS_TAB_PERMISSIONS) {
      expect({ permission, opens: canOpenFinancialSettings([permission]) }).toEqual({
        permission,
        opens: true,
      });
    }
  });

  it('shows a read-only holder every section but lets them edit none', () => {
    const permissions = [Permissions.FINANCIAL_SETTINGS_READ];
    for (const section of FINANCIAL_SETTINGS_SECTIONS) {
      expect(canEditFinancialSettingsSection(section, permissions)).toBe(false);
    }
  });

  it('lets a section remit edit ITS OWN section and not the others', () => {
    const permissions = [Permissions.FINANCIAL_CHART_MANAGE];
    const editable = FINANCIAL_SETTINGS_SECTIONS.filter((section) =>
      canEditFinancialSettingsSection(section, permissions)
    ).map((section) => section.key);
    // The chart remit must not reach the tax rules — that separation is the whole reason the
    // catalogue carries eight strings instead of one.
    expect(editable).toEqual(['chart-of-accounts']);
  });

  it('gives the dimension remit its own section, and not the chart it references (FS-2B / D2)', () => {
    // D2 split the permission the way the chart's is split: the dimension scope is edited by
    // `financial.dimensions.manage`, never by the chart's remit — the two payloads are written by
    // different services and a single key would let either one rewrite the other.
    const permissions = [Permissions.FINANCIAL_DIMENSIONS_MANAGE];
    const editable = FINANCIAL_SETTINGS_SECTIONS.filter((section) =>
      canEditFinancialSettingsSection(section, permissions)
    ).map((section) => section.key);
    expect(editable).toEqual(['analytical-dimensions']);
    expect(findFinancialSettingsSection('analytical-dimensions')?.state).toBe('ACTIVE');
    expect(findFinancialSettingsSection('analytical-dimensions')?.scope).toBe(
      'ANALYTICAL_DIMENSIONS'
    );
  });

  it('finds a section by key and reports an unknown key as absent', () => {
    expect(findFinancialSettingsSection('fiscal-calendar')?.state).toBe('ACTIVE');
    expect(findFinancialSettingsSection('does-not-exist')).toBeUndefined();
  });
});