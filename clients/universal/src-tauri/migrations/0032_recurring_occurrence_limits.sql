-- Count scheduled dates, including retained trash, rather than charging twice for transfer legs.
-- Preexisting templates have no occurrencesLimit. Existing linked dates are counted if one is later added.
CREATE TRIGGER recurring_occurrence_limit_insert BEFORE INSERT ON transactions
WHEN NEW.recurring_rule_id IS NOT NULL AND NEW.recurring_on IS NOT NULL BEGIN
  SELECT RAISE(ABORT,'recurring_occurrence_limit') WHERE EXISTS (
    SELECT 1 FROM recurring_rules r WHERE r.id=NEW.recurring_rule_id
      AND json_type(r.template,'$.occurrencesLimit')='integer'
      AND NOT EXISTS (SELECT 1 FROM transactions WHERE recurring_rule_id=r.id AND recurring_on=NEW.recurring_on)
      AND (SELECT COUNT(DISTINCT recurring_on) FROM transactions WHERE recurring_rule_id=r.id)>=json_extract(r.template,'$.occurrencesLimit')
  );
END;
CREATE TRIGGER recurring_occurrence_limit_update BEFORE UPDATE OF recurring_rule_id,recurring_on ON transactions
WHEN NEW.recurring_rule_id IS NOT NULL AND NEW.recurring_on IS NOT NULL AND (OLD.recurring_rule_id IS NOT NEW.recurring_rule_id OR OLD.recurring_on IS NOT NEW.recurring_on) BEGIN
  SELECT RAISE(ABORT,'recurring_occurrence_limit') WHERE EXISTS (
    SELECT 1 FROM recurring_rules r WHERE r.id=NEW.recurring_rule_id
      AND json_type(r.template,'$.occurrencesLimit')='integer'
      AND NOT EXISTS (SELECT 1 FROM transactions WHERE recurring_rule_id=r.id AND recurring_on=NEW.recurring_on AND id<>OLD.id)
      AND (SELECT COUNT(DISTINCT recurring_on) FROM transactions WHERE recurring_rule_id=r.id AND id<>OLD.id)>=json_extract(r.template,'$.occurrencesLimit')
  );
END;
CREATE TRIGGER recurring_occurrence_limit_edit BEFORE UPDATE OF template ON recurring_rules
WHEN json_type(NEW.template,'$.occurrencesLimit')='integer' BEGIN
  SELECT RAISE(ABORT,'recurring_occurrence_limit') WHERE
    json_extract(NEW.template,'$.occurrencesLimit') <
    (SELECT COUNT(DISTINCT recurring_on) FROM transactions WHERE recurring_rule_id=NEW.id);
END;

CREATE TRIGGER recurring_limit_value_insert BEFORE INSERT ON recurring_rules
WHEN json_type(NEW.template,'$.occurrencesLimit') IS NOT NULL
 AND json_type(NEW.template,'$.occurrencesLimit') <> 'null'
 AND (json_type(NEW.template,'$.occurrencesLimit') <> 'integer'
      OR json_extract(NEW.template,'$.occurrencesLimit') NOT BETWEEN 1 AND 9007199254740991) BEGIN
  SELECT RAISE(ABORT,'invalid_recurring_occurrence_limit');
END;

CREATE TRIGGER recurring_limit_value_update BEFORE UPDATE OF template ON recurring_rules
WHEN json_type(NEW.template,'$.occurrencesLimit') IS NOT NULL
 AND json_type(NEW.template,'$.occurrencesLimit') <> 'null'
 AND (json_type(NEW.template,'$.occurrencesLimit') <> 'integer'
      OR json_extract(NEW.template,'$.occurrencesLimit') NOT BETWEEN 1 AND 9007199254740991) BEGIN
  SELECT RAISE(ABORT,'invalid_recurring_occurrence_limit');
END;
