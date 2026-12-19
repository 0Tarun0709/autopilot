-- Up Migration
ALTER TABLE run_tasks ADD COLUMN attempt integer NOT NULL DEFAULT 0 CHECK (attempt BETWEEN 0 AND 3);
ALTER TABLE run_tasks DROP CONSTRAINT run_tasks_pkey;
ALTER TABLE run_tasks ADD PRIMARY KEY (run_id, stage, attempt);
CREATE TABLE run_artifacts (
  run_id uuid NOT NULL,
  stage text NOT NULL,
  attempt integer NOT NULL,
  schema_version integer NOT NULL DEFAULT 1,
  payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 16384),
  digest text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  PRIMARY KEY (run_id, stage, attempt),
  FOREIGN KEY (run_id, stage, attempt) REFERENCES run_tasks (run_id, stage, attempt)
);
CREATE TABLE run_candidates (
  run_id uuid NOT NULL REFERENCES run_snapshots (run_id),
  attempt integer NOT NULL CHECK (attempt BETWEEN 1 AND 3),
  parent integer,
  base_sha text NOT NULL,
  patch_digest text NOT NULL,
  tree_id text NOT NULL,
  PRIMARY KEY (run_id, attempt),
  UNIQUE (run_id, patch_digest),
  UNIQUE (run_id, attempt, tree_id),
  FOREIGN KEY (run_id, parent) REFERENCES run_candidates (run_id, attempt),
  CHECK ((attempt = 1 AND parent IS NULL) OR (attempt > 1 AND parent IS NOT NULL AND parent = attempt - 1))
);
CREATE TABLE run_outcomes (
  run_id uuid PRIMARY KEY REFERENCES run_snapshots (run_id),
  reason text NOT NULL CHECK (reason IN ('recorded', 'ignored', 'needs_information', 'needs_approval', 'deadline', 'lease_exhausted', 'candidate_exhausted', 'budget_exhausted', 'repeated_candidate', 'canceled'))
);
CREATE TABLE recorded_drafts (
  run_id uuid PRIMARY KEY,
  attempt integer NOT NULL,
  tree_id text NOT NULL,
  FOREIGN KEY (run_id, attempt, tree_id) REFERENCES run_candidates (run_id, attempt, tree_id)
);
ALTER TABLE run_snapshots ADD COLUMN offline_budget integer CHECK (offline_budget BETWEEN 0 AND 100);

-- Down Migration
ALTER TABLE run_snapshots DROP COLUMN offline_budget;
DROP TABLE recorded_drafts;
DROP TABLE run_outcomes;
DROP TABLE run_candidates;
DROP TABLE run_artifacts;
DELETE FROM run_tasks WHERE attempt <> 0;
ALTER TABLE run_tasks DROP CONSTRAINT run_tasks_pkey;
ALTER TABLE run_tasks DROP COLUMN attempt;
ALTER TABLE run_tasks ADD PRIMARY KEY (run_id, stage);
