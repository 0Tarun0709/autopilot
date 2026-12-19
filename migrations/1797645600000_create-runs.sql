-- Up Migration
-- Create the minimal domain row used by the transactional queue foundation.
CREATE TABLE runs (
  id uuid PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Down Migration
DROP TABLE runs;
