-- Adds example metadata to the demo campaign (id 1, flagged "demo": true) so
-- the voting page shows what metadata can drive: candidate parameters, policy
-- tags and a branding colour on each option, plus a disclosure line on the
-- campaign.
--
-- Only touches the demo campaign, and only when it still carries the demo
-- flag, so a real client's campaign 1 is never modified. New keys are merged
-- underneath the stored metadata, so any key already set wins and nothing is
-- overwritten.

UPDATE "campaigns"
SET "metadata" = '{
        "disclosure": "Demo poll for illustration. Votes are counted only within this campaign."
    }'::jsonb || "metadata"
WHERE "id" = 1 AND "metadata" @> '{"demo": true}'::jsonb;

UPDATE "options" AS "o"
SET "metadata" = "extra"."metadata"::jsonb || "o"."metadata"
FROM "campaigns" AS "c",
(
    VALUES
        ('Built for the long way round', '{
            "candidate": { "tone": "Reflective", "bestFor": "Touring packs" },
            "policyTags": ["slow travel", "multi-day"],
            "branding": { "color": "#4f7a62" }
        }'),
        ('Weather is just a suggestion', '{
            "candidate": { "tone": "Playful", "bestFor": "Rain shells" },
            "policyTags": ["waterproof", "humour"],
            "branding": { "color": "#3d6a8c" }
        }'),
        ('Pack light. Go further.', '{
            "candidate": { "tone": "Direct", "bestFor": "Ultralight range" },
            "policyTags": ["ultralight", "performance"],
            "branding": { "color": "#c2552d" }
        }'),
        ('The trail doesn''t check your inbox', '{
            "candidate": { "tone": "Wry", "bestFor": "Weekend kits" },
            "policyTags": ["weekend", "escape"],
            "branding": { "color": "#8a6a2f" }
        }')
) AS "extra" ("title", "metadata")
WHERE "o"."campaign_id" = "c"."id"
    AND "c"."id" = 1
    AND "c"."metadata" @> '{"demo": true}'::jsonb
    AND "o"."title" = "extra"."title";
