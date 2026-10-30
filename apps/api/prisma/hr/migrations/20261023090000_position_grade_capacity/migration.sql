-- AlterTable
ALTER TABLE "Position" ADD COLUMN     "capacity" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN     "grade" INTEGER,
ADD COLUMN     "seniority_band" VARCHAR(32);
