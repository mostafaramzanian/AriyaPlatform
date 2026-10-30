CREATE TYPE "AnnouncementStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

CREATE TABLE "Announcement" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "status" "AnnouncementStatus" NOT NULL DEFAULT 'DRAFT',
  "publisherId" TEXT,
  "publisherName" TEXT,
  "startsAt" TIMESTAMP(3),
  "endsAt" TIMESTAMP(3),
  "publishedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,
  "version" INTEGER NOT NULL DEFAULT 1,
  CONSTRAINT "Announcement_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Announcement_window_check" CHECK ("endsAt" IS NULL OR "startsAt" IS NULL OR "endsAt" > "startsAt")
);

CREATE INDEX "Announcement_tenantId_status_publishedAt_id_idx"
ON "Announcement" ("tenantId", "status", "publishedAt" DESC, "id");

INSERT INTO "Permission" (id, name, "displayName", domain, description)
VALUES ('announcements-manage', 'announcements.manage', 'Manage Organization Announcements', 'ADMIN',
        'Create, edit, publish and archive announcements within the current tenant')
ON CONFLICT (name) DO NOTHING;
