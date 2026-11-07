import { Module } from '@nestjs/common';
import { PrismaModule } from '../database/prisma.module';
import { RbacModule } from '../auth/rbac/rbac.module';
import { PlatformAIModule } from '../platform/ai/platform-ai.module';
import { PlatformSearchSourceModule } from '../platform/search-source/platform-search-source.module';
import { PlatformEntitlementModule } from '../platform/entitlement/platform-entitlement.module';
import { SearchController } from './search.controller';
import { SearchService } from './search.service';
import { SearchRepository } from './search.repository';
import { SearchAuthorizer } from './search-authorizer.service';
import { SearchIndexerService } from './search-indexer.service';
import { IntentAvailabilityService } from './intent/intent-availability.service';
import { IntentEmbeddingService } from './intent/intent-embedding.service';
import { IntentResolverService } from './intent/intent-resolver.service';
import { INTENT_AVAILABILITY_PORT } from './intent/intent.constants';
import { INTENT_RESOLVER } from './intent/intent.types';
// PHASE SEARCH-14 (merged with PHASE P-INTENT) — RELEASE SCOPE: the P-INTENT resolver is now
// WIRED. `SearchService` fills `SearchResponseDto.intents` from it through the `INTENT_RESOLVER`
// token, so the field the committed correspondence acceptance suite asserts
// (`Array.isArray(body.intents)`) is no longer always empty: it carries the capabilities the
// caller's query resembles AND the caller may actually reach. The embedding arm is wired in this
// merged state through `IntentEmbeddingService`, and reports `matchedBy.semantic` honestly when no
// utterance-embedding index is available (`intent-matching.ts` documents that as the reason
// `matchedBy.semantic` is always `false` for a lexical-only match).

/**
 * Phase 49J: Global Search.
 *
 * A CORE capability, registered in CoreAppModule (and AppModule), never in the CMS-only
 * process — it reads eight Core tables and the Core `SearchDocument` projection, none of
 * which exist in `cms_db`.
 *
 * WHY EACH IMPORT IS HERE
 * -----------------------
 * PrismaModule — the repository, the authorizer and the indexer all read Core tables.
 *
 * RbacModule   — the platform's permission seam, and nothing else from it. `PermissionService`
 *                (`intent-availability.service.ts`) answers "does this actor hold the
 *                permission a suggested destination names", and `PermissionSource` (Phase
 *                HR-SEARCH-1, `search.service.ts`) is the SAME port `RolesGuard` asks: it
 *                resolves the actor's effective permission list once per search, from which
 *                the two context flags (`admin.support.manage` for internal ticket comments,
 *                `admin.surveys.manage` for drafts) are derived and which then travels to an
 *                external source as identity. No `@Roles(...)` is enforced on the controller,
 *                so RolesGuard has nothing to do here; the permissions are inputs to the
 *                authorization rules, not a gate on the route.
 *
 * PlatformAIModule — the AI GATEWAY contract (`AI_GATEWAY`), the ONLY AI surface
 *                search may use since Phase AI-ARCH-HARDENING. `SearchService`
 *                embeds queries through it; it applies the configured provider
 *                (or the env bootstrap when no row exists) and hands back a
 *                structured result. Nothing here instantiates a provider, reads
 *                `OPENAI_API_KEY`, or touches `AIProviderConfig` — the AI platform
 *                is consumed through its contract, not imported around.
 *
 * NO StorageModule: search never touches attachments. Storage keys are E-class and are
 * not indexed.
 *
 * NO NotificationModule: search creates nothing and notifies nobody.
 *
 * NO MessagingModule / SupportModule / SurveysModule / CalendarModule, and that is the
 * important one. Search does NOT call those services. It re-implements their READ
 * predicates in `SearchAuthorizer`, deliberately: their read methods each throw on the
 * unauthorized case and would mean one call per candidate, i.e. an N+1 that also cannot
 * express "drop this row silently". Every predicate in the authorizer names the service
 * method it mirrors so the two can be diffed by a reader.
 *
 * `SearchIndexerService` is exported so a script or administrative task can trigger a
 * rebuild. It is deliberately NOT a scheduled job in this phase: with no embedding
 * credential configured, a timer would repeatedly rebuild a corpus whose vectors cannot
 * be computed, and pretending otherwise with a cron entry would be dishonest.
 *
 * PHASE P-SEARCH-SOURCE: `PlatformSearchSourceModule` joins the import list. It is how
 * an INDEPENDENT bounded context's rows participate: the query path consults the
 * registry (`SearchSourceService`) for the weight and the authorization of `EXTERNAL`
 * candidates, and the indexer writes the platform's own rows through the same module's
 * `SearchDocumentWriter`. The import is ONE-WAY — this module reaches the platform
 * seam; the seam never reaches back into search's controller, service or authorizer,
 * and no bounded context needs to import anything from `src/search/**`.
 */
@Module({
  imports: [
    PrismaModule,
    RbacModule,
    PlatformAIModule,
    PlatformSearchSourceModule,
    // PHASE SEARCH-ENTITLEMENT: the ENTITLEMENT seam, and ONLY its port. `SearchService` resolves the
    // set of registered EXTERNAL sources THIS TENANCY may use through `SearchSourceService`, which asks
    // each source's declared `requiredModuleId`/`requiredFeatureId` through the same exported token a
    // route's `@RequiresModule`/`@RequiresFeature` guard consults — so a source's rows cannot outlive
    // the tenant's entitlement to the capability they belong to, and the decision is read from ONE
    // place. `PlatformEntitlementModule` exports `ENTITLEMENT_PORT` and nothing else — the admin
    // surface (`PlatformEntitlementService`, `ModuleFeatureService`) stays unreachable from here.
    // PHASE P-INTENT: the ENTITLEMENT seam, and ONLY its port. The availability stage asks the
    // same question a route's `@RequiresModule`/`@RequiresFeature` guard asks, through the same
    // exported token, so a suggestion cannot outlive the tenant's entitlement to the destination.
    // `PlatformEntitlementModule` exports `ENTITLEMENT_PORT` and nothing else — the admin surface
    // (`PlatformEntitlementService`, `ModuleFeatureService`) stays unreachable from here.
    PlatformEntitlementModule,
  ],
  controllers: [SearchController],
  providers: [
    SearchService,
    SearchRepository,
    SearchAuthorizer,
    SearchIndexerService,
// PHASE SEARCH-14: intent discovery. The RESOLVER is what `SearchService` injects (through
    // `INTENT_RESOLVER`); `IntentAvailabilityService` is its only collaborator and is not exported,
    // because availability is a question about THIS panel's candidates and not a service anything
    // else should be asking.
    // PHASE P-INTENT providers. `useExisting` for the two ports, matching the platform's own
    // convention: ONE instance of each, so there is no second copy of the availability rule or of
    // the resolver to drift from the one under test.
    IntentEmbeddingService,
    IntentAvailabilityService,
    { provide: INTENT_AVAILABILITY_PORT, useExisting: IntentAvailabilityService },
    IntentResolverService,
    { provide: INTENT_RESOLVER, useExisting: IntentResolverService },
  ],
  exports: [SearchService, SearchIndexerService],
})
export class SearchModule {}
