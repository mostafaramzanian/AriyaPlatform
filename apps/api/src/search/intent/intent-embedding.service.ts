import { Inject, Injectable, Logger } from '@nestjs/common';
import { AI_GATEWAY, type AIGatewayContract } from '../../platform/ai/ai-gateway.contract';
import { normalizeSearchText } from '../persian-normalize';
import {
  INTENT_EMBEDDING_CACHE_TTL_MS,
  INTENT_EMBEDDING_FAILURE_COOLDOWN_MS,
  MAX_INTENT_EMBEDDING_BATCH,
  MAX_INTENT_EMBEDDING_TEXTS,
  intentMatchTexts,
} from './intent.constants';
import type { IntentDefinition } from './intent.types';

/** One intent's utterance vectors, ready for cosine comparison against a query vector. */
export interface IntentVectorSet {
  readonly intentId: string;
  readonly vectors: readonly (readonly number[])[];
}

/** The catalogue's vectors, tagged with the EFFECTIVE model that produced them. */
interface IntentVectorCache {
  readonly model: string;
  readonly builtAt: number;
  readonly vectors: Map<string, readonly number[]>;
}

/**
 * PHASE P-INTENT: the catalogue's embeddings, computed ONCE and read from memory thereafter.
 *
 * WARMING IS FIRE-AND-FORGET, AND THAT IS THE CENTRAL DECISION HERE. `warmUp()` starts the
 * background pass and returns immediately; `vectorsFor()` only reads what is already in memory.
 * The first search after a cold start therefore runs the DETERMINISTIC arm (the arm that must pass
 * acceptance) and later searches additionally run the semantic arm. Awaiting the catalogue inside
 * a search request would put up to `MAX_INTENT_EMBEDDING_BATCH` provider round-trips on a user's
 * keystroke — not a trade-off worth shipping.
 *
 * ONE PASS AT A TIME. The in-flight pass is memoized so a burst of concurrent searches starts one
 * warm-up, not one per request. A failure sets a COOLDOWN (`INTENT_EMBEDDING_FAILURE_COOLDOWN_MS`)
 * so an unconfigured deployment does not attempt a doomed call on every keystroke; the cooldown
 * EXPIRES rather than latching, so a credential added by an operator starts working without a
 * restart.
 *
 * INVALIDATION IS BY MODEL, NOT BY TIME. A model change makes every cached vector incomparable
 * with a freshly embedded query — silently comparing two different vector spaces is the worst
 * failure available here — so the cache records the EFFECTIVE model id the gateway reports. The
 * TTL exists only so a long-lived process eventually re-reads vectors it cannot otherwise detect
 * as stale.
 */
@Injectable()
export class IntentEmbeddingService {
  private readonly logger = new Logger(IntentEmbeddingService.name);

  private cache: IntentVectorCache | null = null;
  private warming: Promise<void> | null = null;
  private unavailableUntil = 0;

  constructor(@Inject(AI_GATEWAY) private readonly ai: AIGatewayContract) {}

  /** Starts (or joins) the background warm-up. Never awaited by a request path, never throws. */
  warmUp(definitions: readonly IntentDefinition[]): void {
    if (this.warming) return;
    if (Date.now() < this.unavailableUntil) return;
    if (this.cache && Date.now() - this.cache.builtAt < INTENT_EMBEDDING_CACHE_TTL_MS) return;

    this.warming = this.warm(definitions).finally(() => {
      this.warming = null;
    });
  }

  /**
   * The vectors available RIGHT NOW for these definitions.
   *
   * An intent with incomplete cached coverage is absent from the result: the caller treats a
   * missing vector as "no semantic evidence" and falls back to lexical, exactly as a `null` query
   * embedding does one level up. Partial coverage is deliberately NOT used — comparing an intent
   * against an arbitrary subset of its own utterances would make its score depend on warm-up order
   * rather than on the catalogue.
   */
  vectorsFor(definitions: readonly IntentDefinition[]): readonly IntentVectorSet[] {
    const cache = this.cache;
    if (!cache) return [];
    if (Date.now() - cache.builtAt >= INTENT_EMBEDDING_CACHE_TTL_MS) return [];

    const out: IntentVectorSet[] = [];

    for (const definition of definitions) {
      const texts = this.textsFor(definition);
      const vectors: Array<readonly number[]> = [];

      for (const text of texts) {
        const vector = cache.vectors.get(normalizeSearchText(text));
        if (vector) vectors.push(vector);
      }

      if (vectors.length === texts.length) out.push({ intentId: definition.id, vectors });
    }

    return out;
  }

  /** The texts embedded for one intent: utterances first, then terms, capped. */
  private textsFor(definition: IntentDefinition): readonly string[] {
    return intentMatchTexts(definition).slice(0, MAX_INTENT_EMBEDDING_TEXTS);
  }

  /**
   * The catalogue's texts in ROUND-ROBIN order across intents.
   *
   * Round-robin rather than intent-by-intent because of the global cap: taking the first N texts in
   * catalogue order would leave the tail of the table with no vectors at all, making availability
   * of the semantic arm depend on where an entry happens to be typed. Round-robin means the cap
   * costs every intent a little rather than costing the last intents everything.
   */
  private plan(definitions: readonly IntentDefinition[]): readonly string[] {
    const queues = definitions.map((definition) => this.textsFor(definition));
    const planned: string[] = [];
    const seen = new Set<string>();

    for (let depth = 0; planned.length < MAX_INTENT_EMBEDDING_BATCH; depth += 1) {
      let exhausted = true;

      for (const queue of queues) {
        const text = queue[depth];
        if (text === undefined) continue;
        exhausted = false;

        const key = normalizeSearchText(text);
        if (!key || seen.has(key)) continue;

        seen.add(key);
        planned.push(text);

        if (planned.length >= MAX_INTENT_EMBEDDING_BATCH) break;
      }

      if (exhausted) break;
    }

    return planned;
  }

  /**
   * One background pass: embed what is missing, publish what landed.
   *
   * SEQUENTIAL on purpose. A parallel fan-out of up to `MAX_INTENT_EMBEDDING_BATCH` provider calls
   * would hold that many sockets open on a background task that has no deadline; a serial pass
   * finishes slower and cannot disturb the request path it runs beside.
   */
  private async warm(definitions: readonly IntentDefinition[]): Promise<void> {
    const planned = this.plan(definitions);
    if (planned.length === 0) return;

    let model = this.cache?.model ?? '';
    const vectors = this.cache
      ? new Map<string, readonly number[]>(this.cache.vectors)
      : new Map<string, readonly number[]>();

    try {
      for (const text of planned) {
        const key = normalizeSearchText(text);
        if (vectors.has(key)) continue;

        const result = await this.ai.embed(text, { moduleId: 'search' });

        // A different effective model invalidates EVERYTHING: the old vectors live in another
        // space, and mixing the two would compare apples to notional distances.
        if (model && result.model !== model) {
          this.logger.warn(
            `Intent embedding model changed (${model} -> ${result.model}) - rebuilding the cache`
          );
          vectors.clear();
        }

        model = result.model;

        if (result.output.length > 0) vectors.set(key, result.output);
      }
    } catch (error) {
      this.unavailableUntil = Date.now() + INTENT_EMBEDDING_FAILURE_COOLDOWN_MS;
      this.logger.warn(
        `Intent embeddings unavailable - intent discovery serves lexical evidence only: ${
          error instanceof Error ? error.message : 'unknown error'
        }`
      );
    }

    // A PARTIAL pass is still published: every intent whose texts all landed gets its semantic arm
    // now, and a later pass (after the TTL, or after the failure cooldown) fills in the rest.
    if (vectors.size > 0) {
      this.cache = { model, builtAt: Date.now(), vectors };
    }
  }
}