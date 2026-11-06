import {
  letterArchivePassageId,
  letterArchivePassageIds,
  letterAttachmentPassageId,
  letterAttachmentPassageIds,
  letterChunkEntityId,
  letterChunkRemovalIds,
  letterContentPassageId,
  letterContentPassageIds,
  letterContentRemovalIds,
  // PHASE SEARCH-CORRESPONDENCE-11: the fifth family's id, its range of one, and its parser.
  letterDatePassageId,
  letterDatePassageIds,
  parseLetterArchivePassageId,
  parseLetterAttachmentPassageId,
  parseLetterChunkEntityId,
  parseLetterContentPassageId,
  parseLetterDatePassageId,
  parseLetterPassageId,
  MAX_ATTACHMENT_CONTENT_CHUNKS,
  MAX_LETTER_SEARCH_CHUNKS,
} from './letter-search-passages';
import { MAX_SEARCH_ENTITY_ID_LENGTH } from '../../platform/search-source/search-source.contract';

/**
 * PHASE SEARCH-CORRESPONDENCE-3 — PASSAGE IDENTITY, BOTH FAMILIES, INCLUDING THE MALFORMED ONES.
 *
 * WHY THIS FILE EXISTS AT ALL. Passage identity used to be pinned only through the adapter's own suite, and
 * this phase makes the id space TWO-FAMILIED. An id is now the thing that decides three separate questions —
 * which letter is re-read for authorization, which attachment row must also exist, and which row a DELETE
 * names — so a parse that is merely "usually right" fails in three different ways at once: an authorization
 * answered about the wrong entity, a stale passage that cannot be withdrawn, or a live passage deleted by
 * mistake.
 *
 * WHAT IT PINS
 *   1. the id a body passage has is UNCHANGED, so no row minted by phases 1 and 2 is orphaned by this phase;
 *   2. the two families are DISJOINT IN BOTH DIRECTIONS, by alphabet rather than by length;
 *   3. every malformed shape is `null` — never a partially-trusted id, and never a "best effort" parent.
 *
 * WHAT IT DOES NOT PIN: that a row reaches `SearchDocument`, that authorization consults the attachment, or
 * that real PostgreSQL retrieval finds a file name. Those are the adapter suite's and the HTTP E2E suite's.
 */
describe('letter search passage identity', () => {
  const LETTER = '2f9d3a1c-6b4e-4f1a-9a2b-7c8d9e0f1a2b';
  const ATTACHMENT = '8c1f0d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f';

  describe('the body family — unchanged by this phase', () => {
    it('mints `${letterId}#${index}` and reads it back', () => {
      expect(letterChunkEntityId(LETTER, 0)).toBe(`${LETTER}#0`);
      expect(letterChunkEntityId(LETTER, 7)).toBe(`${LETTER}#7`);
      expect(parseLetterChunkEntityId(`${LETTER}#7`)).toEqual({ letterId: LETTER, chunkIndex: 7 });
    });

    it('names every passage a letter could have, so a shrinking body cannot leave a tail behind', () => {
      const ids = letterChunkRemovalIds(LETTER);

      expect(ids).toHaveLength(MAX_LETTER_SEARCH_CHUNKS);
      expect(ids[0]).toBe(`${LETTER}#0`);
      expect(ids[ids.length - 1]).toBe(`${LETTER}#${MAX_LETTER_SEARCH_CHUNKS - 1}`);
      // The whole range round-trips, so `discard` can always name what `project` could have written.
      for (const id of ids) expect(parseLetterChunkEntityId(id)).not.toBeNull();
    });

    it('refuses an index at or beyond the ceiling, and anything that is not a small index', () => {
      expect(parseLetterChunkEntityId(`${LETTER}#${MAX_LETTER_SEARCH_CHUNKS}`)).toBeNull();
      expect(parseLetterChunkEntityId(`${LETTER}#999`)).toBeNull();
      expect(parseLetterChunkEntityId(`${LETTER}#0001`)).toBeNull();
      expect(parseLetterChunkEntityId(`${LETTER}#-1`)).toBeNull();
      expect(parseLetterChunkEntityId(`${LETTER}#1a`)).toBeNull();
    });
  });

  describe('the attachment family', () => {
    it('mints `${letterId}#a${attachmentId}` and reads it back', () => {
      const id = letterAttachmentPassageId(LETTER, ATTACHMENT);

      expect(id).toBe(`${LETTER}#a${ATTACHMENT}`);
      expect(parseLetterAttachmentPassageId(id)).toEqual({
        letterId: LETTER,
        attachmentId: ATTACHMENT,
      });
    });

    it('is DISJOINT from the body family in BOTH directions', () => {
      // A body id is never an attachment id...
      expect(parseLetterAttachmentPassageId(`${LETTER}#0`)).toBeNull();
      expect(parseLetterAttachmentPassageId(`${LETTER}#119`)).toBeNull();
      // ...and an attachment id is never a body id, EVEN WHEN its selector is all digits, which is the case a
      // length check would get wrong and the `a` marker gets right.
      expect(parseLetterChunkEntityId(`${LETTER}#a12`)).toBeNull();
      expect(parseLetterChunkEntityId(`${LETTER}#a${ATTACHMENT}`)).toBeNull();
    });

    it('carries the attachment id UNCHANGED, so the passage maps back to the authoritative row', () => {
      // Hyphens and hexadecimal both survive; nothing is lower-cased, trimmed or interpreted.
      const mixed = 'A1b2-C3d4-E5f6-7890-1234567890ab';

      expect(parseLetterAttachmentPassageId(letterAttachmentPassageId(LETTER, mixed))).toEqual({
        letterId: LETTER,
        attachmentId: mixed,
      });
    });

    it('is STABLE across re-indexing — the same pair always mints the same id', () => {
      expect(letterAttachmentPassageId(LETTER, ATTACHMENT)).toBe(
        letterAttachmentPassageId(LETTER, ATTACHMENT)
      );
      // ...and an id is determined by the PAIR, so two attachments cannot collide...
      expect(letterAttachmentPassageId(LETTER, ATTACHMENT)).not.toBe(
        letterAttachmentPassageId(LETTER, `${ATTACHMENT}x`)
      );
      // ...nor can one attachment on two letters.
      expect(letterAttachmentPassageId(LETTER, ATTACHMENT)).not.toBe(
        letterAttachmentPassageId(`${LETTER}x`, ATTACHMENT)
      );
    });

    it('builds one passage per attachment, in the caller order, skipping empty ids', () => {
      expect(letterAttachmentPassageIds(LETTER, [ATTACHMENT, '', 'b2'])).toEqual([
        `${LETTER}#a${ATTACHMENT}`,
        `${LETTER}#ab2`,
      ]);
      expect(letterAttachmentPassageIds(LETTER, [])).toEqual([]);
    });
  });

  describe('the union parser, and every malformed shape it must refuse', () => {
    it('classifies each family and echoes the owner', () => {
      expect(parseLetterPassageId(`${LETTER}#3`)).toEqual({
        kind: 'BODY',
        letterId: LETTER,
        chunkIndex: 3,
      });
      expect(parseLetterPassageId(`${LETTER}#a${ATTACHMENT}`)).toEqual({
        kind: 'ATTACHMENT',
        letterId: LETTER,
        attachmentId: ATTACHMENT,
      });
    });

    it.each([
      ['empty', ''],
      ['no separator', LETTER],
      ['empty selector', `${LETTER}#`],
      ['leading separator', `#${ATTACHMENT}`],
      ['bare letter id and marker', `${LETTER}#a`],
      ['unknown kind letter', `${LETTER}#b${ATTACHMENT}`],
      ['unknown kind symbol', `${LETTER}#:${ATTACHMENT}`],
      ['selector with punctuation', `${LETTER}#a${ATTACHMENT}!`],
      ['selector with a space', `${LETTER}#a${ATTACHMENT} x`],
      ['selector with a second separator', `${LETTER}#a#${ATTACHMENT}`],
      ['selector past its bound', `${LETTER}#a${'x'.repeat(65)}`],
      ['control character in the owner', `${LETTER}\u0007#a${ATTACHMENT}`],
      ['whitespace in the owner', `two words#a${ATTACHMENT}`],
      ['tab in the owner', `\t${LETTER}#a${ATTACHMENT}`],
      ['a second separator in the owner', `a#b#a${ATTACHMENT}`],
      ['owner past the platform entity bound', `${'L'.repeat(129)}#a${ATTACHMENT}`],
    ])('refuses a malformed id: %s', (_label, entityId) => {
      expect(parseLetterPassageId(entityId)).toBeNull();
      expect(parseLetterAttachmentPassageId(entityId)).toBeNull();
    });

    it('mints an id the real domain always fits inside the platform bound', () => {
      // The SHAPE this module actually mints: a UUID letter and a UUID attachment — 36 + 1 + 1 + 36 = 74,
      // comfortably inside the platform's 128-character row bound, so the bound is headroom and not a design
      // limit. The over-long synthetic ids the case table above exercises are REFUSED by the parser rather than
      // truncated to fit, which is the fail-closed direction.
      const real = letterAttachmentPassageId(LETTER, ATTACHMENT);

      expect(real).toHaveLength(74);
      expect(real.length).toBeLessThanOrEqual(MAX_SEARCH_ENTITY_ID_LENGTH);
      expect(parseLetterAttachmentPassageId(real)).not.toBeNull();
      expect(parseLetterAttachmentPassageId(`${'L'.repeat(120)}#a${'A'.repeat(64)}`)).toBeNull();
    });
  });
});
/* =========================================================================================================
 * PHASE SEARCH-CORRESPONDENCE-4: THE THIRD FAMILY
 *
 * The same three questions as the other two — is the id derivable, is it disjoint, does every malformed shape
 * fail closed — plus one this family owns: its own CEILING is part of its grammar, because a passage id is
 * removal evidence and an id naming window 400 is not one this module could ever have minted.
 * ====================================================================================================== */
describe('letter search passage identity — the attachment CONTENT family', () => {
  const LETTER = '2f9d3a1c-6b4e-4f1a-9a2b-7c8d9e0f1a2b';
  const ATTACHMENT = '8c1f0d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f';

  it('mints `${letter}#c${attachment}_${index}` and parses it back exactly', () => {
    const id = letterContentPassageId(LETTER, ATTACHMENT, 7);

    expect(id).toBe(`${LETTER}#c${ATTACHMENT}_7`);
    expect(parseLetterContentPassageId(id)).toEqual({
      letterId: LETTER,
      attachmentId: ATTACHMENT,
      chunkIndex: 7,
    });
    expect(parseLetterPassageId(id)).toEqual({
      kind: 'CONTENT',
      letterId: LETTER,
      attachmentId: ATTACHMENT,
      chunkIndex: 7,
    });
  });

  it('is DISJOINT from both earlier families, in both directions', () => {
    const content = letterContentPassageId(LETTER, ATTACHMENT, 0);
    const name = letterAttachmentPassageId(LETTER, ATTACHMENT);
    const body = letterChunkEntityId(LETTER, 3);

    // No parser accepts another family's id, which is a property of the ALPHABETS: digits, `a`, `c`.
    expect(parseLetterChunkEntityId(content)).toBeNull();
    expect(parseLetterAttachmentPassageId(content)).toBeNull();
    expect(parseLetterContentPassageId(name)).toBeNull();
    expect(parseLetterContentPassageId(body)).toBeNull();
    expect(parseLetterPassageId(name)?.kind).toBe('ATTACHMENT');
    expect(parseLetterPassageId(body)?.kind).toBe('BODY');
  });

  it('numbers the passage INSIDE the id, so two windows of one file never collide', () => {
    const ids = letterContentPassageIds(LETTER, ATTACHMENT, 3);

    expect(ids).toHaveLength(3);
    expect(new Set(ids).size).toBe(3);
    expect(ids[0]).toBe(letterContentPassageId(LETTER, ATTACHMENT, 0));
    expect(ids[2]).toBe(letterContentPassageId(LETTER, ATTACHMENT, 2));
  });

  it('names the WHOLE possible range for removal, and it is exactly the family ceiling', () => {
    const ids = letterContentRemovalIds(LETTER, ATTACHMENT);

    expect(ids).toHaveLength(MAX_ATTACHMENT_CONTENT_CHUNKS);
    expect(ids[0]).toBe(letterContentPassageId(LETTER, ATTACHMENT, 0));
    expect(ids[ids.length - 1]).toBe(
      letterContentPassageId(LETTER, ATTACHMENT, MAX_ATTACHMENT_CONTENT_CHUNKS - 1)
    );
    // Every one of them parses: an id this module names for deletion must be an id it can also authorize.
    for (const id of ids) expect(parseLetterContentPassageId(id)).not.toBeNull();
  });

  it('fails closed on every malformed shape', () => {
    for (const malformed of [
      `${LETTER}#c${ATTACHMENT}`, // no index
      `${LETTER}#c${ATTACHMENT}_`, // empty index
      `${LETTER}#c_0`, // no attachment
      `${LETTER}#c${ATTACHMENT}_x`, // not a number
      `${LETTER}#c${ATTACHMENT}_1x`,
      `#c${ATTACHMENT}_0`, // no letter
      `${LETTER}#c${ATTACHMENT}_${MAX_ATTACHMENT_CONTENT_CHUNKS}`, // beyond the ceiling
      `${LETTER}#a${ATTACHMENT}`, // the NAME family
      `${LETTER}#0`, // the BODY family
      'nonsense',
      '',
    ]) {
      expect(parseLetterContentPassageId(malformed)).toBeNull();
    }
  });

  it('stays inside the platform’s entity-id bound, which is what lets the id be submitted at all', () => {
    const id = letterContentPassageId(LETTER, ATTACHMENT, MAX_ATTACHMENT_CONTENT_CHUNKS - 1);

    expect(id.length).toBeLessThanOrEqual(MAX_SEARCH_ENTITY_ID_LENGTH);
  });
  describe('the PERSONAL-ARCHIVE family (PHASE SEARCH-CORRESPONDENCE-7)', () => {
    const LETTER = '3f4b0e8a-0f0f-4c3a-9d6f-0c2a8c1d2e3f';
    const ENTRY = 'b1c2d3e4-5f60-4a7b-8c9d-0e1f2a3b4c5d';

    it('mints `${letterId}#f${entryId}` and parses it back unchanged', () => {
      const id = letterArchivePassageId(LETTER, ENTRY);

      expect(id).toBe(`${LETTER}#f${ENTRY}`);
      expect(parseLetterArchivePassageId(id)).toEqual({ letterId: LETTER, archiveEntryId: ENTRY });
    });

    it('is parsed by the ONE dispatcher as its OWN kind, never as an attachment or a content passage', () => {
      // The four families are disjoint by ALPHABET — digits, `a`, `c`, `f` — so this is a property rather than a
      // length check a future constant could invalidate.
      expect(parseLetterPassageId(letterArchivePassageId(LETTER, ENTRY))).toEqual({
        kind: 'ARCHIVE',
        letterId: LETTER,
        archiveEntryId: ENTRY,
      });

      expect(parseLetterPassageId(`${LETTER}#a${ENTRY}`)?.kind).toBe('ATTACHMENT');
      expect(parseLetterPassageId(`${LETTER}#0`)?.kind).toBe('BODY');
      expect(parseLetterAttachmentPassageId(letterArchivePassageId(LETTER, ENTRY))).toBeNull();
      expect(parseLetterArchivePassageId(`${LETTER}#a${ENTRY}`)).toBeNull();
    });

    it('REFUSES every malformed selector this module could not have minted', () => {
      for (const id of [
        `${LETTER}#f`,
        `${LETTER}#f${ENTRY}!`,
        `${LETTER}#f${ENTRY}${ENTRY}${ENTRY}`, // over the selector bound
        `#f${ENTRY}`,
        `has space#f${ENTRY}`,
        `${LETTER}#`,
        LETTER,
        '',
        `${LETTER}#f${ENTRY}#f${ENTRY}`,
      ]) {
        expect(parseLetterArchivePassageId(id)).toBeNull();
      }

      // THE GRAMMAR IS A SHAPE, NOT A UUID CHECK — exactly as it is for the attachment family. `fx-<uuid>` is a legal
      // selector to the parser and names an entry that does not exist to `authorize`, which looks it up and finds
      // nothing. That is a refusal by the authoritative row, not by string matching, and it is the only refusal that
      // cannot be talked around by a well-shaped forgery.
      expect(parseLetterArchivePassageId(`${LETTER}#fx-${ENTRY}`)).toEqual({
        letterId: LETTER,
        archiveEntryId: `x-${ENTRY}`,
      });
    });

    it('stays inside the platform entity-id bound, for the longest legal pair', () => {
      const id = letterArchivePassageId('l'.repeat(36), 'e'.repeat(36));
      expect(id.length).toBeLessThanOrEqual(MAX_SEARCH_ENTITY_ID_LENGTH);
      expect(parseLetterArchivePassageId(id)).not.toBeNull();
    });

    it('builds the ids of many entries in the caller’s order, and drops blanks', () => {
      expect(letterArchivePassageIds(LETTER, [ENTRY, '', ENTRY])).toEqual([
        `${LETTER}#f${ENTRY}`,
        `${LETTER}#f${ENTRY}`,
      ]);
      expect(letterArchivePassageIds(LETTER, [])).toEqual([]);
    });
  });

  describe('the OFFICIAL-DATE family (PHASE SEARCH-CORRESPONDENCE-11)', () => {
    const LETTER = '5a6b7c8d-9e0f-4a1b-8c2d-3e4f5a6b7c8d';

    it('mints `${letterId}#d` — the bare marker, because a letter states exactly ONE date', () => {
      const id = letterDatePassageId(LETTER);

      expect(id).toBe(`${LETTER}#d`);
      expect(parseLetterDatePassageId(id)).toEqual({ letterId: LETTER });
      // The range of one is what `discard` names; it is a range rather than a scalar so every family's withdrawal
      // reads the same way.
      expect(letterDatePassageIds(LETTER)).toEqual([id]);
    });

    it('is parsed by the ONE dispatcher as its OWN kind, and is disjoint from all four other families', () => {
      expect(parseLetterPassageId(letterDatePassageId(LETTER))).toEqual({
        kind: 'DATE',
        letterId: LETTER,
      });

      // FIVE families, FIVE alphabets: 1-3 digits, `a`, `c`, `f`, and the bare `d`. A date passage is never read as
      // another family, and no other family's id is ever read as a date.
      expect(parseLetterDatePassageId(`${LETTER}#0`)).toBeNull();
      expect(parseLetterDatePassageId(`${LETTER}#a${LETTER}`)).toBeNull();
      expect(parseLetterDatePassageId(`${LETTER}#c${LETTER}_0`)).toBeNull();
      expect(parseLetterDatePassageId(`${LETTER}#f${LETTER}`)).toBeNull();

      expect(parseLetterChunkEntityId(letterDatePassageId(LETTER))).toBeNull();
      expect(parseLetterAttachmentPassageId(letterDatePassageId(LETTER))).toBeNull();
      expect(parseLetterContentPassageId(letterDatePassageId(LETTER))).toBeNull();
      expect(parseLetterArchivePassageId(letterDatePassageId(LETTER))).toBeNull();
    });

    it('REFUSES a selector that carries anything beyond the marker', () => {
      for (const id of [
        `${LETTER}#d0`,
        `${LETTER}#d1`,
        `${LETTER}#dx`,
        `${LETTER}#date`,
        `${LETTER}#D`,
        `${LETTER}#`,
        `#d`,
        'letter with space#d',
        `${LETTER}#d#d`,
        '',
      ]) {
        expect(parseLetterDatePassageId(id)).toBeNull();
      }
    });

    it('stays inside the platform entity-id bound, and refuses an owner beyond it', () => {
      const id = letterDatePassageId('l'.repeat(36));
      expect(id.length).toBeLessThanOrEqual(MAX_SEARCH_ENTITY_ID_LENGTH);
      expect(parseLetterDatePassageId(id)).not.toBeNull();

      // The owner is bounded by the same rule every family uses, so an over-long owner is REFUSED rather than
      // truncated to a parent that exists.
      expect(parseLetterDatePassageId(`${'l'.repeat(MAX_SEARCH_ENTITY_ID_LENGTH)}#d`)).toBeNull();
    });
  });
});
