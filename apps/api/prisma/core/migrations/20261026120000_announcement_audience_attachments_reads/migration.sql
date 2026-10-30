-- Extend Organization Announcements: audience targeting (ALL / GROUPS / USERS),
-- per-recipient read state, and attachment metadata. Existing rows keep
-- tenant-wide visibility via "audienceMode" default 'ALL' (no data rewrite).
-- NOTE: the Announcement table uses unmapped camelCase column names; all
-- child tables follow the same convention.

CREATE TYPE "AnnouncementAudienceMode" AS ENUM ('ALL', 'GROUPS', 'USERS');
CREATE TYPE "AnnouncementAttachmentStatus" AS ENUM ('STAGED', 'LINKED');

ALTER TABLE "Announcement"
  ADD COLUMN "audienceMode" "AnnouncementAudienceMode" NOT NULL DEFAULT 'ALL';

ALTER TABLE "Announcement"
  ADD CONSTRAINT "Announcement_id_tenantId_key" UNIQUE ("id", "tenantId");

CREATE INDEX "Announcement_tenantId_status_audienceMode_idx"
  ON "Announcement" ("tenantId", "status", "audienceMode");

CREATE TABLE "AnnouncementUserRecipient" (
  "announcementId" TEXT NOT NULL,
  "tenantId"       TEXT NOT NULL,
  "userId"         TEXT NOT NULL,
  CONSTRAINT "AnnouncementUserRecipient_pkey" PRIMARY KEY ("announcementId", "userId")
);
ALTER TABLE "AnnouncementUserRecipient"
  ADD CONSTRAINT "AnnouncementUserRecipient_announcementId_tenantId_fkey"
  FOREIGN KEY ("announcementId", "tenantId")
  REFERENCES "Announcement" ("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "AnnouncementUserRecipient_tenantId_userId_idx"
  ON "AnnouncementUserRecipient" ("tenantId", "userId");

CREATE TABLE "AnnouncementGroupRecipient" (
  "announcementId" TEXT NOT NULL,
  "tenantId"       TEXT NOT NULL,
  "groupKey"       TEXT NOT NULL,
  CONSTRAINT "AnnouncementGroupRecipient_pkey" PRIMARY KEY ("announcementId", "groupKey")
);
ALTER TABLE "AnnouncementGroupRecipient"
  ADD CONSTRAINT "AnnouncementGroupRecipient_announcementId_tenantId_fkey"
  FOREIGN KEY ("announcementId", "tenantId")
  REFERENCES "Announcement" ("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "AnnouncementGroupRecipient_tenantId_groupKey_idx"
  ON "AnnouncementGroupRecipient" ("tenantId", "groupKey");

CREATE TABLE "AnnouncementReadState" (
  "announcementId" TEXT           NOT NULL,
  "tenantId"       TEXT           NOT NULL,
  "userId"         TEXT           NOT NULL,
  "readAt"         TIMESTAMPTZ(6) NOT NULL,
  CONSTRAINT "AnnouncementReadState_pkey" PRIMARY KEY ("announcementId", "userId")
);
ALTER TABLE "AnnouncementReadState"
  ADD CONSTRAINT "AnnouncementReadState_announcementId_tenantId_fkey"
  FOREIGN KEY ("announcementId", "tenantId")
  REFERENCES "Announcement" ("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "AnnouncementReadState_tenantId_userId_idx"
  ON "AnnouncementReadState" ("tenantId", "userId");

CREATE TABLE "AnnouncementAttachment" (
  "id"             TEXT    NOT NULL DEFAULT gen_random_uuid(),
  "announcementId" TEXT    NOT NULL,
  "tenantId"       TEXT    NOT NULL,
  "uploaderId"     TEXT    NOT NULL,
  "fileName"       TEXT    NOT NULL,
  "mimeType"       TEXT    NOT NULL,
  "sizeBytes"      INTEGER NOT NULL,
  "storageKey"     TEXT    NOT NULL,
  "status"         "AnnouncementAttachmentStatus" NOT NULL DEFAULT 'STAGED',
  "createdAt"      TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
  CONSTRAINT "AnnouncementAttachment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "AnnouncementAttachment_storageKey_key" UNIQUE ("storageKey")
);
ALTER TABLE "AnnouncementAttachment"
  ADD CONSTRAINT "AnnouncementAttachment_announcementId_tenantId_fkey"
  FOREIGN KEY ("announcementId", "tenantId")
  REFERENCES "Announcement" ("id", "tenantId") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "AnnouncementAttachment_tenantId_announcementId_idx"
  ON "AnnouncementAttachment" ("tenantId", "announcementId");
