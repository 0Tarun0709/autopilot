-- Up Migration
-- Store trusted onboarding scope separately from untrusted delivery contents.
CREATE TABLE github_installations (
  id bigint PRIMARY KEY,
  workspace_id uuid NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  UNIQUE (id, workspace_id)
);

CREATE TABLE github_repositories (
  installation_id bigint NOT NULL REFERENCES github_installations (id),
  id bigint NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  PRIMARY KEY (installation_id, id)
);

CREATE TABLE github_deliveries (
  id uuid PRIMARY KEY,
  installation_id bigint NOT NULL,
  workspace_id uuid NOT NULL,
  repository_id bigint,
  event jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  staged_at timestamptz,
  FOREIGN KEY (installation_id, workspace_id)
    REFERENCES github_installations (id, workspace_id),
  FOREIGN KEY (installation_id, repository_id)
    REFERENCES github_repositories (installation_id, id)
);

-- Down Migration
DROP TABLE github_deliveries;
DROP TABLE github_repositories;
DROP TABLE github_installations;
