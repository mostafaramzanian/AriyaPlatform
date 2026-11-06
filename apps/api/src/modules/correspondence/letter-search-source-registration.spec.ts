import { readFileSync } from 'fs';
import { join } from 'path';
import { Module } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import {
  SEARCH_SOURCE_PORT,
  type SearchSourceDescriptor,
} from '../../platform/search-source/search-source.contract';
import { SearchSourceService } from '../../platform/search-source/search-source.service';
import { InboxSourceModule } from '../../platform/home-inbox/inbox-source.module';
import { SearchModule } from '../../search/search.module';
import { CorrespondenceModule } from './correspondence.module';
import { LetterSearchSourceService } from './letter-search-source.service';

/**
 * PHASE SEARCH-CORRESPONDENCE-3A: `correspondence.letter` IS REGISTERED BY THE COMMITTED MODULE.
 *
 * WHY THIS SPEC EXISTS
 * --------------------
 * The metadata, body-text and attachment-filename passages were implemented, unit-tested and measured
 * end-to-end in `test/correspondence-search-source.e2e-spec.ts` — but the adapter was for a while a
 * file no production module named: `LetterSearchSourceService` existed, its spec passed, and
 * `CorrespondenceModule` never listed it as a provider. Most behavioural tests still passed, because
 * each of them either imported the module (which then injected nothing, the injection being optional)
 * or drove the adapter directly; nothing asserted the one fact that makes the feature REAL in a
 * deployment — that the application's own module graph constructs the adapter, so its constructor runs
 * `port.register(this)` and the platform registry knows the source at all.
 *
 * That gap is exactly the failure this spec closes. It is written against the PRODUCTION module — no
 * hand-built imitation, no `overrideProvider`, no provider added here — and it fails if the
 * registration is removed from `correspondence.module.ts`, if the adapter stops being constructible
 * from the module's own dependency list, or if a second registration ever appears.
 *
 * WHAT IT DELIBERATELY DOES NOT TOUCH
 * -----------------------------------
 * No database, no HTTP, no MinIO: the permission grants, the per-letter authorization and the Persian
 * retrieval behaviour are the E2E suite's subject. This file is about COMPOSITION only, which is why
 * it runs in milliseconds and why it is the test a reviewer runs to see the source is wired.
 */

const MODULE_FILE = join(__dirname, 'correspondence.module.ts');
const moduleSource = readFileSync(MODULE_FILE, 'utf8');

/** The source this module owns — the ONE key its registration may introduce. */
const SOURCE_KEY = 'correspondence.letter';

/**
 * Comment lines are dropped before any assertion: the module's own header DOCUMENTS the registration
 * in prose ("`LetterSearchSourceService` is a provider HERE"), and a guard that matched prose could
 * pass while the actual decorator had lost the provider. Only code counts.
 */
function codeLines(source: string): string[] {
  return source.split('\n').filter((line) => {
    const trimmed = line.trim();
    return (
      trimmed.length > 0 &&
      !trimmed.startsWith('//') &&
      !trimmed.startsWith('/*') &&
      !trimmed.startsWith('*') &&
      !trimmed.startsWith('*/')
    );
  });
}

/** The identifiers declared inside one decorator array of `correspondence.module.ts`. */
function decoratorArray(key: string): string[] {
  const match = codeLines(moduleSource)
    .join('\n')
    .match(new RegExp(`${key}:\\s*\\[([^\\]]*)\\]`));
  if (!match) return [];
  return match[1]
    .split(/[,\n]/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

/** Every module specifier the file imports, verbatim. */
function importSpecifiers(): string[] {
  return [...moduleSource.matchAll(/from\s+['"]([^'"]+)['"]/g)].map((match) => match[1]);
}

/**
 * Two composition roots that BOTH import `CorrespondenceModule`. Nest deduplicates a module class into
 * ONE instance per container, so the provider's constructor — and therefore `port.register` — runs
 * once. If that were ever untrue the registry would throw `already registered` while this file
 * compiles, which is precisely the assertion below.
 */
@Module({ imports: [CorrespondenceModule] })
class SiblingRootA {}

@Module({ imports: [CorrespondenceModule, SiblingRootA] })
class SharedRoot {}

describe('correspondence.letter — production source registration', () => {
  describe('the module declaration itself (what a deployment ships)', () => {
    it('names the platform seam in `imports` and the source in `providers`', () => {
      expect(importSpecifiers()).toContain(
        '../../platform/search-source/platform-search-source.module'
      );
      expect(importSpecifiers()).toContain('./letter-search-source.service');

      expect(decoratorArray('imports')).toContain('PlatformSearchSourceModule');
      expect(decoratorArray('providers')).toContain('LetterSearchSourceService');
    });

    it('registers the source EXACTLY once and does not export it', () => {
      // Once: the platform registry refuses a duplicate declaration, so a second provider entry would
      // fail at boot rather than double-index — and this assertion states the intent explicitly.
      const registered = decoratorArray('providers').filter(
        (entry) => entry === 'LetterSearchSourceService'
      );
      expect(registered).toHaveLength(1);

      // NOT exported: a sibling module that could inject the adapter could push projections into this
      // namespace, which is the one thing the seam exists to prevent.
      expect(decoratorArray('exports')).not.toContain('LetterSearchSourceService');
    });

    it('imports the SEAM only — never the Search query capability', () => {
      const specifiers = importSpecifiers();

      // The seam is imported — that is how a bounded context contributes a source at all…
      expect(specifiers).toContain('../../platform/search-source/platform-search-source.module');

      // …and `src/search/**` is NOT. Importing it would hand this business module Core's permission
      // tables and the result envelope, which is the coupling `PlatformSearchSourceModule` exists to
      // avoid; `hr.module.ts` makes the same one-way import for its four sources.
      expect(specifiers).not.toContain('../../search/search.module');
      expect(specifiers.filter((specifier) => specifier.startsWith('../../search/'))).toEqual([]);
    });
  });

  describe('the real production module graph', () => {
    let registry: SearchSourceService;
    let adapter: LetterSearchSourceService;
    /** The port as a bounded context sees it — the SAME object, or the seam is a second registry. */
    let port: unknown;

    beforeAll(async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [
          // THE PRODUCTION MODULE — not a test double of it, and nothing added to its provider list.
          // `InboxSourceModule` is here because `CorrespondenceModule` registers an inbox source with
          // that GLOBAL registry, exactly as the composition root supplies it.
          CorrespondenceModule,
          InboxSourceModule,
          // The query path, so the registry the platform SEARCHES with is proven to be the one this
          // source registered into.
          SearchModule,
        ],
      }).compile();

      registry = moduleRef.get(SearchSourceService);
      port = moduleRef.get(SEARCH_SOURCE_PORT);
      adapter = moduleRef.get(LetterSearchSourceService);
    });

    it('constructs the adapter from the module’s own dependency list', () => {
      expect(adapter).toBeInstanceOf(LetterSearchSourceService);
      expect(adapter.descriptor.key).toBe(SOURCE_KEY);
    });

    it('is discovered by the platform registry — once, with this module’s descriptor', () => {
      const descriptors: SearchSourceDescriptor[] = registry.list();
      const mine = descriptors.filter((descriptor) => descriptor.key === SOURCE_KEY);

      expect(mine).toHaveLength(1);
      expect(mine[0]).toEqual(adapter.descriptor);
      expect(mine[0].ownerModuleId).toBe('correspondence');
      expect(mine[0].identifierFormats).toEqual(['correspondence-letter-number']);
    });

    it('shares ONE registry between the port and the query path', () => {
      // `useExisting`, not `useClass`: a second registry instance would satisfy the port while the
      // search path read an empty map — every query would then return nothing, silently. Identity,
      // not shape, is the assertion.
      expect(port).toBe(registry);
      expect(registry.list().map((descriptor) => descriptor.key)).toContain(SOURCE_KEY);
    });

    it('is available — the source declares no entitlement a tenancy could lack', async () => {
      // The measured finding, pinned: Correspondence has no module/feature gate anywhere (see the
      // controller's guards and `intent-catalogue.ts`), so the source must not invent one. A source
      // that declared an unheld requirement would be permanently invisible — which reads exactly like
      // a broken index.
      expect(adapter.descriptor.requiredModuleId).toBeUndefined();
      expect(adapter.descriptor.requiredFeatureId).toBeUndefined();

      const available = await registry.availableSourceKeys();
      expect(available.has(SOURCE_KEY)).toBe(true);

      // And the merge would not discard it: `null` from the weight resolver means EXCLUDE.
      expect(registry.weightMultiplier(SOURCE_KEY)).toBeGreaterThan(0);
    });

    it('refuses a SECOND registration of the same key', () => {
      // The registry is what makes "exactly once" a property of the system rather than a promise.
      expect(() => registry.register(adapter)).toThrow(/already registered/i);
      expect(registry.list().filter((descriptor) => descriptor.key === SOURCE_KEY)).toHaveLength(1);
    });

    it('stays a single registration when the module is imported through two roots', async () => {
      const moduleRef = await Test.createTestingModule({
        imports: [SharedRoot, InboxSourceModule],
      }).compile();

      const shared = moduleRef.get(SearchSourceService);
      expect(shared.list().filter((descriptor) => descriptor.key === SOURCE_KEY)).toHaveLength(1);
      // One adapter instance per container: a second construction would have thrown at compile time.
      expect(moduleRef.get(LetterSearchSourceService)).toBeInstanceOf(LetterSearchSourceService);
    });
  });
});
