-- Up Migration
-- Scope pending work and retain one acknowledgment intent per issue.
CREATE TABLE github_issue_work (
  installation_id bigint NOT NULL,
  repository_id bigint NOT NULL,
  issue_number bigint NOT NULL,
  run_id uuid NOT NULL UNIQUE REFERENCES runs (id),
  revision text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'canceled')),
  cancellation_reason text,
  comment_id bigint,
  create_started boolean NOT NULL DEFAULT false,
  PRIMARY KEY (installation_id, repository_id, issue_number),
  FOREIGN KEY (installation_id, repository_id)
    REFERENCES github_repositories (installation_id, id)
);

-- Down Migration
DROP TABLE github_issue_work;
