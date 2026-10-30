-- Message pinning (Telegram-style): a message may be pinned inside its
-- conversation by a member. `pinnedAt` doubles as the flag (NULL = not pinned)
-- and the ordering key for the pinned banner.
-- NOT APPLIED: prepared for approval; run via `prisma migrate deploy` when the
-- matching service/controller/UI change is merged.
ALTER TABLE "Message" ADD COLUMN "pinnedAt" TIMESTAMP(3);
ALTER TABLE "Message" ADD COLUMN "pinnedBy" TEXT;
ALTER TABLE "Message" ADD CONSTRAINT "Message_pinnedBy_fkey"
  FOREIGN KEY ("pinnedBy") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
CREATE INDEX "Message_conversationId_pinnedAt_idx" ON "Message"("conversationId", "pinnedAt" DESC)
  WHERE "pinnedAt" IS NOT NULL;
