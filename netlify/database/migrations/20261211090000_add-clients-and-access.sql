-- Adds what the admin portal manages: clients (the PR firm's paying
-- customers), client members (which Identity users can see a client's
-- campaigns, and how much of the data), a publishing status on campaigns, and
-- an explicit display order for options.
--
-- Existing data is carried over:
--   - Every existing campaign is linked to a client named after its branding
--     (metadata.branding.name, then metadata.client), so the demo campaign
--     becomes client "Larkspur Outdoor Co.".
--   - Campaigns that were linked to a client through campaigns.manager_id keep
--     their access: each such Identity user becomes an "analyst" member of the
--     campaign's client. manager_id is kept as a legacy column but is no longer
--     used for access, and new campaigns leave it empty.
--   - Existing campaigns stay "live" and existing options keep their order.

-- Clients -------------------------------------------------------------------

CREATE TABLE "clients" (
    "id" SERIAL NOT NULL,
    "name" TEXT NOT NULL,
    "contact_email" TEXT,
    "notes" TEXT NOT NULL DEFAULT '',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "clients_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "clients_name_key" ON "clients"("name");

-- Client members ------------------------------------------------------------
-- access: "viewer" sees results; "analyst" can also export vote-level data.

CREATE TABLE "client_members" (
    "client_id" INTEGER NOT NULL,
    "user_id" TEXT NOT NULL,
    "access" TEXT NOT NULL DEFAULT 'viewer',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "client_members_pkey" PRIMARY KEY ("client_id", "user_id"),
    CONSTRAINT "client_members_access_check" CHECK ("access" IN ('viewer', 'analyst'))
);

CREATE INDEX "client_members_user_id_idx" ON "client_members"("user_id");

ALTER TABLE "client_members" ADD CONSTRAINT "client_members_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Campaigns -----------------------------------------------------------------

ALTER TABLE "campaigns" ADD COLUMN "client_id" INTEGER;
ALTER TABLE "campaigns" ADD COLUMN "status" TEXT NOT NULL DEFAULT 'live';
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_status_check" CHECK ("status" IN ('draft', 'live', 'closed'));
-- Existing campaigns keep a NULL creation time (it is unknown).
ALTER TABLE "campaigns" ADD COLUMN "created_at" TIMESTAMPTZ(6);
ALTER TABLE "campaigns" ALTER COLUMN "created_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "campaigns" ALTER COLUMN "manager_id" DROP NOT NULL;

CREATE INDEX "campaigns_client_id_idx" ON "campaigns"("client_id");

-- A client can't be deleted while campaigns still belong to it.
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_client_id_fkey" FOREIGN KEY ("client_id") REFERENCES "clients"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Options -------------------------------------------------------------------

ALTER TABLE "options" ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;

UPDATE "options" AS "o"
SET "position" = "ranked"."position"
FROM (
    SELECT "id", (ROW_NUMBER() OVER (PARTITION BY "campaign_id" ORDER BY "id") - 1)::int AS "position"
    FROM "options"
) AS "ranked"
WHERE "o"."id" = "ranked"."id";

-- Backfill ------------------------------------------------------------------

INSERT INTO "clients" ("name")
SELECT DISTINCT COALESCE(
    NULLIF(btrim("metadata"->'branding'->>'name'), ''),
    NULLIF(btrim("metadata"->>'client'), ''),
    'Unassigned client'
)
FROM "campaigns"
ON CONFLICT ("name") DO NOTHING;

UPDATE "campaigns" AS "c"
SET "client_id" = "cl"."id"
FROM "clients" AS "cl"
WHERE "c"."client_id" IS NULL
    AND "cl"."name" = COALESCE(
        NULLIF(btrim("c"."metadata"->'branding'->>'name'), ''),
        NULLIF(btrim("c"."metadata"->>'client'), ''),
        'Unassigned client'
    );

-- Only real Identity user ids (UUIDs) can sign in, so placeholders such as
-- 'demo-manager' or 'unassigned' don't become members.
INSERT INTO "client_members" ("client_id", "user_id", "access")
SELECT DISTINCT "client_id", lower("manager_id"), 'analyst'
FROM "campaigns"
WHERE "client_id" IS NOT NULL
    AND "manager_id" ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
ON CONFLICT DO NOTHING;
