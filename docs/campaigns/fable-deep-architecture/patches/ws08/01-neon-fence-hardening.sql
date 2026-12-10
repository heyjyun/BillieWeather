-- PROPOSED (WS08 patch 01, part 1; apply to the Neon standby only, as the schema owner). Safe on its own at any time:
-- no application change is needed. Idempotent. Part 2 (the role default) is 01b-neon-role-read-only-default.sql.
-- The fence row only moves forward, and a claim can only name 'cloud' for a strictly newer epoch.
CREATE OR REPLACE FUNCTION billie_release.write_fence_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.epoch < OLD.epoch THEN
    RAISE EXCEPTION 'write_fence epoch may not go backwards (% -> %)', OLD.epoch, NEW.epoch USING ERRCODE = '25006';
  END IF;
  IF NEW.epoch = OLD.epoch AND NEW.writer IS DISTINCT FROM OLD.writer AND NEW.writer <> 'none' THEN
    RAISE EXCEPTION 'write_fence writer may only change with a newer epoch' USING ERRCODE = '25006';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS write_fence_guard ON billie_release.write_fence;
CREATE TRIGGER write_fence_guard BEFORE UPDATE ON billie_release.write_fence FOR EACH ROW EXECUTE FUNCTION billie_release.write_fence_guard();
