ALTER TABLE client_members DROP CONSTRAINT client_members_access_check;
ALTER TABLE client_members ADD CONSTRAINT client_members_access_check
    CHECK (access IN ('viewer', 'analyst', 'manager'));

ALTER TABLE campaigns ADD COLUMN participation TEXT NOT NULL DEFAULT 'public';
ALTER TABLE campaigns ALTER COLUMN participation SET DEFAULT 'invite';
UPDATE campaigns SET participation = 'invite' WHERE status = 'draft';
ALTER TABLE campaigns ADD CONSTRAINT campaigns_participation_check
    CHECK (participation IN ('public', 'invite'));
ALTER TABLE campaigns ADD COLUMN civic_sample BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE campaigns ADD COLUMN invite_revision INTEGER NOT NULL DEFAULT 0;
CREATE UNIQUE INDEX campaigns_civic_sample_key ON campaigns (civic_sample) WHERE civic_sample;

CREATE TABLE poll_invites (
    id UUID PRIMARY KEY,
    campaign_id INTEGER NOT NULL REFERENCES campaigns (id) ON DELETE CASCADE,
    revision INTEGER NOT NULL,
    digest TEXT NOT NULL UNIQUE,
    used_at TIMESTAMPTZ(6)
);
CREATE INDEX poll_invites_campaign_id_idx ON poll_invites (campaign_id);

UPDATE campaigns SET status = 'closed', participation = 'invite'
WHERE id = 1 AND manager_id = 'demo-manager'
    AND metadata @> '{"demo": true, "client": "Larkspur Outdoor Co."}'::jsonb;

INSERT INTO clients (name) VALUES ('Alder Creek Water District (sample)')
ON CONFLICT (name) DO NOTHING;

WITH sample AS (
    INSERT INTO campaigns (client_id, name, status, participation, civic_sample, metadata)
    SELECT id, 'What should the water district prioritize next year?', 'live', 'public', TRUE,
        '{"demo": true, "client": "Alder Creek Water District", "tagline": "An example of how a local district can ask residents what matters most.", "jurisdiction": "Alder Creek · Water district", "accentColor": "#246355", "disclosure": "This is a fictional sample, not a scientific survey or an official election ballot."}'::jsonb
    FROM clients WHERE name = 'Alder Creek Water District (sample)'
    RETURNING id
)
INSERT INTO options (campaign_id, title, position, metadata)
SELECT sample.id, choice.title, choice.position, jsonb_build_object('description', choice.description)
FROM sample CROSS JOIN (VALUES
    ('Repair aging water mains', 0, 'Reduce leaks and service interruptions.'),
    ('Expand drought preparedness', 1, 'Plan for dry years and invest in water conservation.'),
    ('Improve water quality monitoring', 2, 'Test more often and make the findings easier to access.'),
    ('Help households afford their bills', 3, 'Explore payment support for residents who need it.')
) AS choice(title, position, description);
