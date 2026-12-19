-- Up Migration
-- Explicit local engineering dispatch, separate from the synthetic publisher.
CREATE TABLE engineering_dispatch (
  run_id uuid PRIMARY KEY REFERENCES run_snapshots (run_id),
  backend text NOT NULL,
  image text NOT NULL,
  investigate_guidance text NOT NULL CHECK (investigate_guidance ~ '^[a-f0-9]{64}$'),
  implement_guidance text NOT NULL CHECK (implement_guidance ~ '^[a-f0-9]{64}$'),
  request_budget integer NOT NULL CHECK (request_budget BETWEEN 1 AND 32),
  requests_used integer NOT NULL DEFAULT 0 CHECK (requests_used BETWEEN 0 AND request_budget),
  execution integer NOT NULL DEFAULT 0 CHECK (execution BETWEEN 0 AND 3),
  lease_token uuid,
  lease_until timestamptz,
  result jsonb CHECK (octet_length(result::text) <= 65536),
  CHECK ((lease_token IS NULL) = (lease_until IS NULL)),
  CHECK (result IS NULL OR lease_token IS NULL)
);

-- Down Migration
DROP TABLE engineering_dispatch;
