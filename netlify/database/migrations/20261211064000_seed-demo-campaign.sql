-- Seeds one demo campaign with four options so the voting page at /vote has
-- something to show out of the box. The page opens campaign 1 by default.
--
-- The campaign is only inserted when no campaign with id 1 exists yet, so this
-- never overwrites a real client's campaign. Afterwards the id sequence is
-- moved past the highest id, so campaigns created later don't collide with the
-- explicitly chosen id. Delete the campaign (its options and votes cascade)
-- once it is no longer needed.

WITH "demo" AS (
    INSERT INTO "campaigns" ("id", "manager_id", "name", "metadata")
    SELECT
        1,
        'demo-manager',
        'Which line should lead the autumn campaign?',
        '{
            "demo": true,
            "client": "Larkspur Outdoor Co.",
            "tagline": "Four slogans are on the shortlist for the September launch. Vote for any you would put on a billboard.",
            "accentColor": "#c2552d"
        }'::jsonb
    WHERE NOT EXISTS (SELECT 1 FROM "campaigns" WHERE "id" = 1)
    RETURNING "id"
)
INSERT INTO "options" ("campaign_id", "title", "metadata")
SELECT "demo"."id", "o"."title", "o"."metadata"::jsonb
FROM "demo"
CROSS JOIN (
    VALUES
        (1, 'Built for the long way round', '{"description": "Leans into slow travel and multi-day routes."}'),
        (2, 'Weather is just a suggestion', '{"description": "Playful; puts the waterproof line front and centre."}'),
        (3, 'Pack light. Go further.', '{"description": "Short and direct; pairs with the ultralight range."}'),
        (4, 'The trail doesn''t check your inbox', '{"description": "Speaks to weekend escapes from desk jobs."}')
) AS "o" ("position", "title", "metadata")
ORDER BY "o"."position";

SELECT setval(
    pg_get_serial_sequence('"campaigns"', 'id'),
    (SELECT MAX("id") FROM "campaigns")
);
