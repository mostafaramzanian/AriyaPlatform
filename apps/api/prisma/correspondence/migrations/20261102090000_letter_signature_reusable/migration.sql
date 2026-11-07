-- Reusable personal signatures: one LetterSignature may back MANY letters.
-- The unique index made a second letter with the same signature impossible.
-- History is now protected in the service layer instead: deleting a signature
-- that any letter references is refused, so ON DELETE SET NULL cannot silently
-- strip a sent letter's visual signature.
DROP INDEX IF EXISTS "Letter_signatureId_key";
