-- Durable Web Push delivery outbox: one row per notification guarantees at-least-once
-- delivery attempts survive process crashes. Drained by the in-process dispatcher.
CREATE TABLE "PushOutbox" (
    "id" UUID NOT NULL,
    "notification_id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "next_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    "last_error" VARCHAR(500),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT now(),
    CONSTRAINT "PushOutbox_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PushOutbox_notification_id_key" ON "PushOutbox"("notification_id");
CREATE INDEX "PushOutbox_next_at_idx" ON "PushOutbox"("next_at");
