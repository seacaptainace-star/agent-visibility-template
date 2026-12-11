-- Records when each vote is cast, so the client dashboard can show votes over
-- time. Matches `prisma migrate diff` for prisma/schema.prisma, except that the
-- default is set after the column is added: votes cast before this migration
-- keep a NULL timestamp (their real time is unknown) instead of all being
-- stamped with the moment the migration ran.

-- AlterTable
ALTER TABLE "votes" ADD COLUMN "created_at" TIMESTAMPTZ(6);
ALTER TABLE "votes" ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP;
