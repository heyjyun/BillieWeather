-- User-entered private asset records use native minor units. An absent price or balance is unknown.
CREATE TABLE local_fixed_assets (
  uuid TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 100),
  category TEXT NOT NULL CHECK(category IN ('real_estate','vehicle','equipment','precious_metals','other')),
  asset_use TEXT NOT NULL DEFAULT 'unspecified' CHECK(asset_use IN ('unspecified','personal','investment','business','mixed')),
  currency TEXT NOT NULL CHECK(currency GLOB '[A-Z][A-Z][A-Z]'),
  ownership_bps INTEGER NOT NULL DEFAULT 10000 CHECK(ownership_bps BETWEEN 1 AND 10000),
  financing_status TEXT NOT NULL DEFAULT 'unspecified' CHECK(financing_status IN ('unspecified','fully_owned','financed')),
  acquired_on TEXT CHECK(acquired_on IS NULL OR (length(acquired_on)=10 AND date(acquired_on,'+0 days') IS acquired_on)),
  purchase_minor INTEGER CHECK(purchase_minor BETWEEN 0 AND 999999999999999),
  costs_minor INTEGER CHECK(costs_minor BETWEEN 0 AND 999999999999999),
  include_in_net_worth INTEGER NOT NULL DEFAULT 1 CHECK(include_in_net_worth IN (0,1)),
  disposed_on TEXT CHECK(disposed_on IS NULL OR (length(disposed_on)=10 AND date(disposed_on,'+0 days') IS disposed_on)),
  disposal_method TEXT CHECK(disposal_method IN ('sale','trade_in','donation','retirement','write_off','other')),
  proceeds_minor INTEGER CHECK(proceeds_minor BETWEEN 0 AND 999999999999999),
  disposal_costs_minor INTEGER CHECK(disposal_costs_minor BETWEEN 0 AND 999999999999999),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1),
  CHECK(disposed_on IS NULL OR acquired_on IS NULL OR disposed_on>=acquired_on),
  CHECK((disposed_on IS NULL)=(disposal_method IS NULL))
) STRICT;
CREATE TABLE local_asset_valuations (
  uuid TEXT PRIMARY KEY NOT NULL,
  asset_uuid TEXT NOT NULL REFERENCES local_fixed_assets(uuid) ON DELETE RESTRICT,
  valued_on TEXT NOT NULL CHECK(valued_on IS NULL OR (length(valued_on)=10 AND date(valued_on,'+0 days') IS valued_on)),
  value_minor INTEGER NOT NULL CHECK(value_minor BETWEEN 0 AND 999999999999999),
  basis TEXT NOT NULL CHECK(basis IN ('owner_estimate','professional_appraisal','completed_sale')),
  note TEXT NOT NULL DEFAULT '' CHECK(length(note)<=500)
) STRICT;
CREATE INDEX local_asset_valuations_by_date ON local_asset_valuations(asset_uuid,valued_on);
-- One bank liability can contribute at most 100% of its actual outstanding balance across associated assets.
CREATE TABLE local_asset_loans (
  asset_uuid TEXT NOT NULL REFERENCES local_fixed_assets(uuid) ON DELETE RESTRICT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  debt_share_bps INTEGER NOT NULL CHECK(debt_share_bps BETWEEN 1 AND 10000),
  PRIMARY KEY(asset_uuid,account_id)
) STRICT;
CREATE TRIGGER local_asset_loan_share_insert BEFORE INSERT ON local_asset_loans BEGIN
  SELECT RAISE(ABORT,'invalid_asset_loan') WHERE NOT EXISTS(SELECT 1 FROM accounts WHERE id=NEW.account_id AND account_type='loan')
    OR COALESCE((SELECT SUM(debt_share_bps) FROM local_asset_loans WHERE account_id=NEW.account_id AND asset_uuid<>NEW.asset_uuid),0)+NEW.debt_share_bps>10000;
END;
CREATE TRIGGER local_asset_loan_share_update BEFORE UPDATE ON local_asset_loans BEGIN
  SELECT RAISE(ABORT,'invalid_asset_loan') WHERE NOT EXISTS(SELECT 1 FROM accounts WHERE id=NEW.account_id AND account_type='loan')
    OR COALESCE((SELECT SUM(debt_share_bps) FROM local_asset_loans WHERE account_id=NEW.account_id AND NOT (account_id=OLD.account_id AND asset_uuid=OLD.asset_uuid)),0)+NEW.debt_share_bps>10000;
END;
CREATE TABLE local_loan_terms (
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
  effective_on TEXT NOT NULL CHECK(effective_on IS NULL OR (length(effective_on)=10 AND date(effective_on,'+0 days') IS effective_on)),
  principal_minor INTEGER NOT NULL CHECK(principal_minor BETWEEN 1 AND 999999999999999),
  annual_percent TEXT NOT NULL CHECK(length(annual_percent) BETWEEN 1 AND 12
    AND annual_percent NOT GLOB '*[^0-9.]*' AND annual_percent GLOB '[0-9]*'
    AND annual_percent NOT LIKE '%.%.%' AND substr(annual_percent,-1) <> '.'),
  frequency TEXT NOT NULL CHECK(frequency IN ('weekly','biweekly','semimonthly','monthly','quarterly','annually')),
  periods INTEGER NOT NULL CHECK(periods BETWEEN 1 AND 1200),
  first_payment_on TEXT NOT NULL CHECK(first_payment_on>=effective_on) CHECK(first_payment_on IS NULL OR (length(first_payment_on)=10 AND date(first_payment_on,'+0 days') IS first_payment_on)),
  payment_minor INTEGER CHECK(payment_minor BETWEEN 1 AND 999999999999999),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>=1),
  PRIMARY KEY(account_id,effective_on)
) STRICT;

CREATE TRIGGER local_loan_terms_account_insert BEFORE INSERT ON local_loan_terms
WHEN NOT EXISTS (SELECT 1 FROM accounts WHERE id=NEW.account_id AND account_type='loan') BEGIN
  SELECT RAISE(ABORT,'invalid_loan_account');
END;

CREATE TRIGGER local_loan_terms_account_update BEFORE UPDATE OF account_id ON local_loan_terms
WHEN NOT EXISTS (SELECT 1 FROM accounts WHERE id=NEW.account_id AND account_type='loan') BEGIN
  SELECT RAISE(ABORT,'invalid_loan_account');
END;

CREATE TRIGGER local_asset_loan_account_type BEFORE UPDATE OF account_type ON accounts
WHEN NEW.account_type <> 'loan' AND (EXISTS (SELECT 1 FROM local_asset_loans WHERE account_id=OLD.id)
  OR EXISTS (SELECT 1 FROM local_loan_terms WHERE account_id=OLD.id)) BEGIN
  SELECT RAISE(ABORT,'account_has_loan_records');
END;

CREATE TRIGGER history_local_fixed_assets_insert AFTER INSERT ON local_fixed_assets
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_fixed_assets', json_array(NEW.uuid), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_fixed_assets' AND row_key = json_array(NEW.uuid));
END;
CREATE TRIGGER history_local_fixed_assets_update BEFORE UPDATE ON local_fixed_assets
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_fixed_assets', json_array(OLD.uuid), json_object('uuid', OLD.uuid, 'name', OLD.name, 'category', OLD.category, 'asset_use', OLD.asset_use, 'currency', OLD.currency, 'ownership_bps', OLD.ownership_bps, 'financing_status', OLD.financing_status, 'acquired_on', OLD.acquired_on, 'purchase_minor', OLD.purchase_minor, 'costs_minor', OLD.costs_minor, 'include_in_net_worth', OLD.include_in_net_worth, 'disposed_on', OLD.disposed_on, 'disposal_method', OLD.disposal_method, 'proceeds_minor', OLD.proceeds_minor, 'disposal_costs_minor', OLD.disposal_costs_minor, 'version', OLD.version)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_fixed_assets' AND row_key = json_array(OLD.uuid));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_fixed_assets', json_array(NEW.uuid), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_fixed_assets' AND row_key = json_array(NEW.uuid)) AND (NEW.uuid IS NOT OLD.uuid COLLATE BINARY);
END;
CREATE TRIGGER history_local_fixed_assets_delete BEFORE DELETE ON local_fixed_assets
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_fixed_assets', json_array(OLD.uuid), json_object('uuid', OLD.uuid, 'name', OLD.name, 'category', OLD.category, 'asset_use', OLD.asset_use, 'currency', OLD.currency, 'ownership_bps', OLD.ownership_bps, 'financing_status', OLD.financing_status, 'acquired_on', OLD.acquired_on, 'purchase_minor', OLD.purchase_minor, 'costs_minor', OLD.costs_minor, 'include_in_net_worth', OLD.include_in_net_worth, 'disposed_on', OLD.disposed_on, 'disposal_method', OLD.disposal_method, 'proceeds_minor', OLD.proceeds_minor, 'disposal_costs_minor', OLD.disposal_costs_minor, 'version', OLD.version)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_fixed_assets' AND row_key = json_array(OLD.uuid));
END;

CREATE TRIGGER history_local_asset_valuations_insert AFTER INSERT ON local_asset_valuations
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_asset_valuations', json_array(NEW.uuid), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_asset_valuations' AND row_key = json_array(NEW.uuid));
END;
CREATE TRIGGER history_local_asset_valuations_update BEFORE UPDATE ON local_asset_valuations
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_asset_valuations', json_array(OLD.uuid), json_object('uuid', OLD.uuid, 'asset_uuid', OLD.asset_uuid, 'valued_on', OLD.valued_on, 'value_minor', OLD.value_minor, 'basis', OLD.basis, 'note', OLD.note)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_asset_valuations' AND row_key = json_array(OLD.uuid));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_asset_valuations', json_array(NEW.uuid), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_asset_valuations' AND row_key = json_array(NEW.uuid)) AND (NEW.uuid IS NOT OLD.uuid COLLATE BINARY);
END;
CREATE TRIGGER history_local_asset_valuations_delete BEFORE DELETE ON local_asset_valuations
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_asset_valuations', json_array(OLD.uuid), json_object('uuid', OLD.uuid, 'asset_uuid', OLD.asset_uuid, 'valued_on', OLD.valued_on, 'value_minor', OLD.value_minor, 'basis', OLD.basis, 'note', OLD.note)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_asset_valuations' AND row_key = json_array(OLD.uuid));
END;

CREATE TRIGGER history_local_asset_loans_insert AFTER INSERT ON local_asset_loans
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_asset_loans', json_array(NEW.asset_uuid, NEW.account_id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_asset_loans' AND row_key = json_array(NEW.asset_uuid, NEW.account_id));
END;
CREATE TRIGGER history_local_asset_loans_update BEFORE UPDATE ON local_asset_loans
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_asset_loans', json_array(OLD.asset_uuid, OLD.account_id), json_object('asset_uuid', OLD.asset_uuid, 'account_id', OLD.account_id, 'debt_share_bps', OLD.debt_share_bps)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_asset_loans' AND row_key = json_array(OLD.asset_uuid, OLD.account_id));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_asset_loans', json_array(NEW.asset_uuid, NEW.account_id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_asset_loans' AND row_key = json_array(NEW.asset_uuid, NEW.account_id)) AND (NEW.asset_uuid IS NOT OLD.asset_uuid COLLATE BINARY OR NEW.account_id IS NOT OLD.account_id COLLATE BINARY);
END;
CREATE TRIGGER history_local_asset_loans_delete BEFORE DELETE ON local_asset_loans
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_asset_loans', json_array(OLD.asset_uuid, OLD.account_id), json_object('asset_uuid', OLD.asset_uuid, 'account_id', OLD.account_id, 'debt_share_bps', OLD.debt_share_bps)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_asset_loans' AND row_key = json_array(OLD.asset_uuid, OLD.account_id));
END;

CREATE TRIGGER history_local_loan_terms_insert AFTER INSERT ON local_loan_terms
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_loan_terms', json_array(NEW.account_id, NEW.effective_on), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_loan_terms' AND row_key = json_array(NEW.account_id, NEW.effective_on));
END;
CREATE TRIGGER history_local_loan_terms_update BEFORE UPDATE ON local_loan_terms
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_loan_terms', json_array(OLD.account_id, OLD.effective_on), json_object('account_id', OLD.account_id, 'effective_on', OLD.effective_on, 'principal_minor', OLD.principal_minor, 'annual_percent', OLD.annual_percent, 'frequency', OLD.frequency, 'periods', OLD.periods, 'first_payment_on', OLD.first_payment_on, 'payment_minor', OLD.payment_minor, 'version', OLD.version)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_loan_terms' AND row_key = json_array(OLD.account_id, OLD.effective_on));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_loan_terms', json_array(NEW.account_id, NEW.effective_on), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_loan_terms' AND row_key = json_array(NEW.account_id, NEW.effective_on)) AND (NEW.account_id IS NOT OLD.account_id COLLATE BINARY OR NEW.effective_on IS NOT OLD.effective_on COLLATE BINARY);
END;
CREATE TRIGGER history_local_loan_terms_delete BEFORE DELETE ON local_loan_terms
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'local_loan_terms', json_array(OLD.account_id, OLD.effective_on), json_object('account_id', OLD.account_id, 'effective_on', OLD.effective_on, 'principal_minor', OLD.principal_minor, 'annual_percent', OLD.annual_percent, 'frequency', OLD.frequency, 'periods', OLD.periods, 'first_payment_on', OLD.first_payment_on, 'payment_minor', OLD.payment_minor, 'version', OLD.version)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'local_loan_terms' AND row_key = json_array(OLD.account_id, OLD.effective_on));
END;

CREATE TRIGGER local_valued_asset_currency BEFORE UPDATE OF currency ON local_fixed_assets
WHEN NEW.currency <> OLD.currency AND (OLD.purchase_minor IS NOT NULL OR OLD.costs_minor IS NOT NULL
  OR OLD.proceeds_minor IS NOT NULL OR OLD.disposal_costs_minor IS NOT NULL
  OR EXISTS (SELECT 1 FROM local_asset_valuations WHERE asset_uuid=OLD.uuid)) BEGIN
  SELECT RAISE(ABORT,'asset_has_currency_evidence');
END;
CREATE TRIGGER local_loan_account_currency BEFORE UPDATE OF currency ON accounts
WHEN NEW.currency <> OLD.currency AND (EXISTS (SELECT 1 FROM local_asset_loans WHERE account_id=OLD.id)
  OR EXISTS (SELECT 1 FROM local_loan_terms WHERE account_id=OLD.id)) BEGIN
  SELECT RAISE(ABORT,'loan_has_currency_evidence');
END;
