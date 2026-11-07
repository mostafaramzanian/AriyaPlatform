-- UserPreference.windowsNotificationBatchSize: the ONLY desktop-notification
-- preference the platform exposes — how many notification items (1–5) one
-- Windows popup carries. Default 1 preserves the pre-existing behaviour
-- (one popup per item) for every existing row, so the migration is purely
-- additive: no value is rewritten, no row is deleted.

ALTER TABLE "UserPreference"
  ADD COLUMN "windowsNotificationBatchSize" INTEGER NOT NULL DEFAULT 1;

-- Same belt-and-braces as `UserPreference_textScale_allowed`: the DTO and the
-- service both refuse out-of-range values, and the CHECK is the last layer for
-- any write that bypasses the API.
ALTER TABLE "UserPreference" ADD CONSTRAINT "UserPreference_windowsNotificationBatchSize_range"
  CHECK ("windowsNotificationBatchSize" BETWEEN 1 AND 5);
