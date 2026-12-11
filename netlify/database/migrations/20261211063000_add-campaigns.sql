-- Adds campaigns (one per PR-firm client) and makes every option belong to one.
-- Matches `prisma migrate diff` for prisma/schema.prisma, except that
-- options.campaign_id is backfilled before it becomes NOT NULL so the
-- migration also succeeds on a database that already has options.

-- CreateTable
CREATE TABLE "campaigns" (
    "id" SERIAL NOT NULL,
    "manager_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "campaigns_manager_id_idx" ON "campaigns"("manager_id");

-- AlterTable: add the column as nullable first.
ALTER TABLE "options" ADD COLUMN "campaign_id" INTEGER;

-- Backfill: options created before campaigns existed go into one placeholder
-- campaign. Nothing is inserted when the options table is empty.
INSERT INTO "campaigns" ("manager_id", "name")
SELECT 'unassigned', 'Unassigned options'
WHERE EXISTS (SELECT 1 FROM "options");

UPDATE "options"
SET "campaign_id" = (SELECT MIN("id") FROM "campaigns")
WHERE "campaign_id" IS NULL;

ALTER TABLE "options" ALTER COLUMN "campaign_id" SET NOT NULL;

-- CreateIndex
CREATE INDEX "options_campaign_id_idx" ON "options"("campaign_id");

-- AddForeignKey
ALTER TABLE "options" ADD CONSTRAINT "options_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;
