-- One persisted Notification per (recipient, logical event). A partial index is
-- required because (sourceType, sourceId) are nullable back-references and many
-- rows legitimately have no dedupe identity at all. Prisma's schema language
-- cannot express a WHERE clause, so this index lives in raw SQL and is
-- verified by the service-level P2002 conflict path.
CREATE UNIQUE INDEX IF NOT EXISTS notification_dedupe_uniq
  ON "Notification"("userId", "sourceType", "sourceId")
  WHERE "sourceType" IS NOT NULL AND "sourceId" IS NOT NULL;
