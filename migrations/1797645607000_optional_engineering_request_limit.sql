-- Up Migration
-- NULL counts requests without imposing an application-level request quota.
ALTER TABLE engineering_dispatch ALTER COLUMN request_budget DROP NOT NULL;

-- Down Migration
-- Never discard history or reopen an uncapped dispatch with a guessed budget.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM engineering_dispatch WHERE request_budget IS NULL AND (result IS NULL OR requests_used > 32)) THEN
    RAISE EXCEPTION 'Archive active or over-32 uncapped runs before restoring mandatory request limits';
  END IF;
END $$;
UPDATE engineering_dispatch SET request_budget = greatest(1, requests_used) WHERE request_budget IS NULL;
ALTER TABLE engineering_dispatch ALTER COLUMN request_budget SET NOT NULL;
