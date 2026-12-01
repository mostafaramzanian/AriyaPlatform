import { CorrespondenceAttachmentService } from '../../modules/correspondence/correspondence-attachment.service';
import { CorrespondenceModule } from '../../modules/correspondence/correspondence.module';
import { CorrespondenceService } from '../../modules/correspondence/correspondence.service';
import {
  PROJECT_CORRESPONDENCE_ATTACHMENTS_READ,
  type ProjectCorrespondenceAttachmentsRead,
} from '../../modules/project/correspondence/correspondence-attachment-read.port';
import {
  PROJECT_CORRESPONDENCE_READ,
  type ProjectCorrespondenceRead,
} from '../../modules/project/correspondence/correspondence-read.port';
import { ProjectCorrespondenceModule } from './project-correspondence.module';

/**
 * R2.5.1 (DEF-R251-1) — A PROVIDER THAT IS NOT EXPORTED IS A PROVIDER THAT DOES NOT EXIST.
 *
 * THE DEFECT THIS PREVENTS, REPRODUCED IN FULL. R2.4 bound a second port here —
 * `PROJECT_CORRESPONDENCE_ATTACHMENTS_READ` — whose factory injects `CorrespondenceAttachmentService`.
 * That service is a provider of `CorrespondenceModule`, but `CorrespondenceModule` exported only
 * `CorrespondenceService`. Nest therefore could not construct the factory, and the failure was NOT a
 * type error, NOT a lint error and NOT a unit-test failure: the application simply refused to start,
 * with
 *
 *     Nest can't resolve dependencies of the PROJECT_CORRESPONDENCE_ATTACHMENTS_READ (?).
 *     Please make sure that the argument CorrespondenceAttachmentService at index [0] is available
 *     in the ProjectCorrespondenceModule context.
 *
 * It survived two missions because every artifact that was actually BOOTED predated the port, and
 * because nothing in the suite ever compared "what a factory injects" with "what the imported
 * modules export". That comparison is the whole of this file.
 *
 * WHY NOT A CONTAINER-BOOTING TEST. `Test.createTestingModule` would need the entire dependency
 * graph — thirteen Prisma clients, Redis, storage, RBAC — to answer a question that is answerable
 * from the decorator metadata alone. This spec reads that metadata, applies Nest's own visibility
 * rule, and fails with the name of the token that would have been unreachable.
 */

const metadata = (key: string, target: unknown): unknown[] =>
  (Reflect.getMetadata(key, target as object) ?? []) as unknown[];

interface FactoryProvider {
  provide: unknown;
  inject?: unknown[];
  useFactory: (...args: never[]) => unknown;
}

/**
 * A provider entry is one of three shapes, and Nest treats them differently:
 *   · a CLASS                     → the class IS the token;
 *   · a factory/alias descriptor   → the token is `provide`;
 *   · a string or symbol           → the value IS the token (a token provider).
 * The first version of this helper assumed only the first two, which made every string/symbol
 * EXPORT look invisible — the helper's own bug, reported by this spec rather than by the product.
 */
function tokensOfProvider(provider: unknown): unknown[] {
  if (typeof provider === 'function') return [provider];
  if (typeof provider === 'object' && provider !== null && 'provide' in provider) {
    return [(provider as FactoryProvider).provide];
  }
  return [provider];
}

function factoryProvidersOf(module: unknown): FactoryProvider[] {
  return metadata('providers', module).filter(
    (provider): provider is FactoryProvider =>
      typeof provider === 'object' &&
      provider !== null &&
      'useFactory' in provider &&
      Array.isArray((provider as FactoryProvider).inject)
  );
}

/**
 * Everything a module can inject: providers it declares itself, plus everything every module it
 * imports EXPORTS. This is the rule Nest applies at startup, stated once.
 */
function injectableFrom(module: unknown): Set<unknown> {
  const reachable = new Set<unknown>();
  for (const provider of metadata('providers', module)) {
    for (const token of tokensOfProvider(provider)) reachable.add(token);
  }
  for (const imported of metadata('imports', module)) {
    for (const exported of metadata('exports', imported)) {
      for (const token of tokensOfProvider(exported)) reachable.add(token);
    }
  }
  return reachable;
}

/** Everything a module itself publishes — the only thing an importer can ever see. */
function exportedBy(module: unknown): Set<unknown> {
  return new Set(metadata('exports', module).flatMap(tokensOfProvider));
}

describe('ProjectCorrespondenceModule — every injected dependency is reachable (R2.5.1)', () => {
  it('CorrespondenceModule exports exactly the services this bridge injects', () => {
    const exported = exportedBy(CorrespondenceModule);

    /* The pair DEF-R251-1 broke. Each assertion names the token, so a future regression reports
     * WHICH dependency became invisible rather than "the application did not start". */
    expect(exported.has(CorrespondenceService)).toBe(true);
    expect(exported.has(CorrespondenceAttachmentService)).toBe(true);
  });

  it('leaves no factory injecting a token that is out of reach', () => {
    const reachable = injectableFrom(ProjectCorrespondenceModule);
    const factories = factoryProvidersOf(ProjectCorrespondenceModule);
    expect(factories.length).toBeGreaterThan(0);

    const unreachable: Array<{ provider: string; token: string }> = [];
    for (const factory of factories) {
      for (const token of factory.inject ?? []) {
        if (!reachable.has(token)) {
          unreachable.push({
            provider: String(factory.provide),
            token: typeof token === 'function' ? token.name : String(token),
          });
        }
      }
    }

    /* An empty array IS the assertion: any entry here is a boot failure waiting for a deployment. */
    expect(unreachable).toEqual([]);
  });

  it('binds BOTH ports and exports both, so a consumer can inject either', () => {
    const provided = new Set(
      metadata('providers', ProjectCorrespondenceModule).flatMap(tokensOfProvider)
    );
    const exported = exportedBy(ProjectCorrespondenceModule);

    for (const token of [PROJECT_CORRESPONDENCE_READ, PROJECT_CORRESPONDENCE_ATTACHMENTS_READ]) {
      expect(provided.has(token)).toBe(true);
      expect(exported.has(token)).toBe(true);
    }
  });

  it('declares the port shapes the factories actually return', () => {
    /* A compile-time assertion kept beside the runtime ones: if either port's shape drifts, the
     * factories in the module stop type-checking and the failure points here. */
    const read: ProjectCorrespondenceRead = { visibleLetter: () => Promise.resolve(null) };
    const attachments: ProjectCorrespondenceAttachmentsRead = {
      readForLetter: () => Promise.resolve(null),
    };
    expect(typeof read.visibleLetter).toBe('function');
    expect(typeof attachments.readForLetter).toBe('function');
  });
});