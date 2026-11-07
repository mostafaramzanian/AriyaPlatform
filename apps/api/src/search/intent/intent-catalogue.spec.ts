import { existsSync } from 'fs';
import { resolve } from 'path';
import { Permissions } from '../../auth/rbac/constants/permissions';
import { INTENT_CATALOGUE } from './intent-catalogue';
import { isWellFormedSpan, vocabularyTokens } from './intent-vocabulary';
import { normalizeSearchText } from '../persian-normalize';

/**
 * PHASE P-INTENT (committed in PHASE SEARCH-14): what the CATALOGUE claims, checked against the
 * code that owns each claim.
 *
 * Every field of an `IntentDefinition` is required to be TRUE (see its own comment), and a comment
 * cannot check anything. This file does, in the order of severity:
 *
 *   1. THE ROUTE EXISTS ON DISK. A suggestion that navigates to a 404 is worse than no suggestion.
 *   2. THE PERMISSION IS DECLARED. A gate string that RBAC does not know is one no actor can ever
 *      hold, so the availability stage would refuse the entry forever and the capability would look
 *      BROKEN rather than unconfigured.
 *   3. THE MODULE AND FEATURE TRAVEL TOGETHER, and appear only where a controller really gates.
 *   4. THE VOCABULARY IS USABLE: a span is at least two normalized words, and every vocabulary item
 *      normalizes to something stable.
 *
 * This spec runs in the API process and reads the web app's source tree. That is a wart and it is
 * the honest one: `route` is a claim about a page in ANOTHER workspace, and checking it against a
 * hand-maintained copy of the route list would check nothing at all.
 */
describe('the intent catalogue', () => {
  const WEB_APP_ROOT = resolve(__dirname, '../../../../web/src/app');

  it('points every entry at a page that EXISTS', () => {
    for (const entry of INTENT_CATALOGUE) {
      expect(entry.route.startsWith('/admin/')).toBe(true);

      const page = `${resolve(WEB_APP_ROOT, entry.route.replace(/^\/+/, ''))}/page.tsx`;
      expect(existsSync(page)).toBe(true);
    }
  });

  it('names only permissions the RBAC catalogue actually declares', () => {
    const declared = new Set<string>(Object.values(Permissions));

    for (const entry of INTENT_CATALOGUE) {
      if (entry.permission === null) continue;
      expect(declared.has(entry.permission)).toBe(true);
    }
  });

  it('carries a module id only where a feature id also exists, and vice versa', () => {
    for (const entry of INTENT_CATALOGUE) {
      expect(entry.moduleId === undefined).toBe(entry.featureId === undefined);
    }

    // The one gate the catalogue can be held to without reading a controller: the two HR
    // destinations declare the module ids `hr.constants.ts` declares. They are LITERALS in the
    // catalogue (see its header) precisely because Core may not import the HR bounded context, so
    // the string is pinned here instead.
    const gated = INTENT_CATALOGUE.filter((entry) => entry.moduleId !== undefined);
    expect(gated.map((entry) => `${entry.moduleId}:${entry.featureId}`)).toEqual([
      'hr:leave',
      'hr:mission',
    ]);
  });

  it('keeps ids unique, and prefixes each one with its own domain', () => {
    const ids = INTENT_CATALOGUE.map((entry) => entry.id);

    expect(new Set(ids).size).toBe(ids.length);

    for (const entry of INTENT_CATALOGUE) {
      expect(entry.id.split('.')[0]).toBe(entry.domain);
    }
  });

  it('holds vocabulary that is a STATEMENT, not a sentence', () => {
    for (const entry of INTENT_CATALOGUE) {
      // A single-word "collocation" is a term, and admitting one as a span would let a common word
      // carry the full span weight instead of the much smaller per-term weight.
      for (const collocation of entry.collocations ?? []) {
        expect(isWellFormedSpan(collocation)).toBe(true);
      }

      for (const utterance of entry.utterances) {
        expect(vocabularyTokens(utterance).length).toBeGreaterThan(0);
      }

      for (const term of entry.terms) {
        expect(vocabularyTokens(term).length).toBeGreaterThan(0);
      }
    }
  });

  it('normalizes every vocabulary item idempotently', () => {
    // NOT byte-equality with the literal, and the difference is deliberate. The normalizer is
    // ALLOWED to fold — «مأموریت» becomes «ماموریت», a ZWNJ disappears — and a catalogue entry is
    // written the way a Persian speaker writes it. What must hold is that normalization is a fixed
    // point after one application, because that is what makes the same entry reachable from a
    // query normalized by the same function.
    const items = INTENT_CATALOGUE.flatMap((entry) => [
      ...entry.terms,
      ...entry.utterances,
      ...(entry.collocations ?? []),
    ]);

    expect(items.length).toBeGreaterThan(0);

    for (const item of items) {
      const once = normalizeSearchText(item);
      expect(normalizeSearchText(once)).toBe(once);
      expect(once).not.toBe('');
    }
  });
});
