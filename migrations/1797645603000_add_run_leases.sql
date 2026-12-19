-- Up Migration
-- A pending acknowledgment is not executable until it has a frozen snapshot.
CREATE TABLE run_snapshots (
  run_id uuid PRIMARY KEY REFERENCES github_issue_work (run_id),
  issue_revision text NOT NULL,
  base_sha text NOT NULL CHECK (base_sha ~ '^[0-9a-f]{40}$'),
  policy jsonb NOT NULL,
  verification jsonb NOT NULL,
  environment text NOT NULL,
  deadline timestamptz NOT NULL
);

CREATE TABLE run_tasks (
  run_id uuid NOT NULL REFERENCES run_snapshots (run_id),
  stage text NOT NULL,
  execution integer NOT NULL DEFAULT 0 CHECK (execution BETWEEN 0 AND 3),
  lease_token uuid,
  lease_until timestamptz,
  disposition text CHECK (disposition IN ('actionable', 'ignored', 'needs_information', 'needs_approval')),
  PRIMARY KEY (run_id, stage),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK (disposition IS NULL OR lease_token IS NULL)
);

-- Down Migration
DROP TABLE run_tasks;
DROP TABLE run_snapshots;
