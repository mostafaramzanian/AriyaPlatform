-- Persistent «last seen» for messaging presence: written by the API when the
-- user's LAST live socket closes. NULL for users who never connected.
ALTER TABLE "User" ADD COLUMN "lastSeenAt" TIMESTAMP(3);
