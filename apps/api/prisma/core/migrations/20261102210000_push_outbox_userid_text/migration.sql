-- User.id is an opaque string (e.g. 'super-admin-user'), not a UUID.
ALTER TABLE "PushOutbox" ALTER COLUMN "user_id" TYPE TEXT;
