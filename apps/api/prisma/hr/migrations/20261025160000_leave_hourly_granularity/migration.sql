CREATE TYPE "LeaveGranularity" AS ENUM ('DAILY', 'HOURLY');
ALTER TABLE "LeaveType" ADD COLUMN "granularity" "LeaveGranularity" NOT NULL DEFAULT 'DAILY';
ALTER TABLE "LeaveRequest" ADD COLUMN "start_time" VARCHAR(5);
ALTER TABLE "LeaveRequest" ADD COLUMN "end_time" VARCHAR(5);
ALTER TABLE "LeaveRequest" ADD CONSTRAINT "LeaveRequest_hourly_check"
  CHECK (
    (start_time IS NULL AND end_time IS NULL)
    OR (start_time IS NOT NULL AND end_time IS NOT NULL
        AND start_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        AND end_time   ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'
        AND start_time < end_time)
  );
