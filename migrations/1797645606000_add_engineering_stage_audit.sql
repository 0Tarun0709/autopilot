-- Up Migration
-- Stage telemetry never advances a run and remains attributable after lease loss.
CREATE TABLE engineering_attempts (
  token uuid PRIMARY KEY,
  run_id uuid NOT NULL REFERENCES engineering_dispatch (run_id),
  execution integer NOT NULL CHECK (execution BETWEEN 1 AND 3),
  UNIQUE (run_id, execution)
);
CREATE TABLE engineering_stage_audit (
  token uuid NOT NULL REFERENCES engineering_attempts (token),
  role text NOT NULL CHECK (role IN ('investigate', 'implement')),
  payload jsonb NOT NULL CHECK (octet_length(payload::text) <= 16384),
  PRIMARY KEY (token, role)
);

-- Down Migration
DROP TABLE engineering_stage_audit;
DROP TABLE engineering_attempts;
