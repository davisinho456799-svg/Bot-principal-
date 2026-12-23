-- Proposal only. Do not run automatically. Requires explicit schema approval.
BEGIN;
SET LOCAL lock_timeout = '2s';
CREATE TABLE monitor_external_deliveries (
  work_id integer NOT NULL REFERENCES monitored_works(id) ON DELETE RESTRICT,
  platform text NOT NULL CHECK(platform='toomics'),
  toon_id text NOT NULL,
  chapter_number numeric(10,4) NOT NULL CHECK(chapter_number BETWEEN 0 AND 999999.9999),
  episode_id text NOT NULL CHECK(episode_id ~ '^[1-9][0-9]{0,17}$'),
  discord_channel_id text NOT NULL,
  batch_id uuid NOT NULL,
  position_index smallint NOT NULL CHECK(position_index BETWEEN 0 AND 9),
  title text NOT NULL,
  images text[] NOT NULL CHECK(cardinality(images) BETWEEN 1 AND 3),
  status text NOT NULL DEFAULT 'VALIDATED' CHECK(status IN
    ('VALIDATED','PROCESSING','SENDING','SENT','UNCERTAIN','FAILED','REVIEW_REQUIRED')),
  attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 3),
  discord_message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  PRIMARY KEY (work_id, chapter_number, discord_channel_id),
  UNIQUE (platform, toon_id, chapter_number, discord_channel_id),
  UNIQUE (platform, toon_id, episode_id, discord_channel_id),
  UNIQUE (batch_id, position_index),
  CHECK ((status='SENT')=(sent_at IS NOT NULL) AND (status='SENT')=(discord_message_id IS NOT NULL))
);
CREATE INDEX monitor_external_pending ON monitor_external_deliveries(status,updated_at) WHERE status <> 'SENT';
COMMIT;
