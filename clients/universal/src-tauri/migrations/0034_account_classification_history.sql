ALTER TABLE account_categories ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0,1));

CREATE TRIGGER history_user_institutions_insert AFTER INSERT ON user_institutions
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  UPDATE history_changes SET before_image = NULL WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'user_institutions' AND row_key = json_array(NEW.id);
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'user_institutions', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'user_institutions' AND row_key = json_array(NEW.id));
END;
CREATE TRIGGER history_user_institutions_update BEFORE UPDATE ON user_institutions
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'user_institutions', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'name', OLD.name, 'country', OLD.country, 'institution_type', OLD.institution_type, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'user_institutions' AND row_key = json_array(OLD.id));
END;
CREATE TRIGGER history_user_institutions_delete BEFORE DELETE ON user_institutions
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'user_institutions', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'name', OLD.name, 'country', OLD.country, 'institution_type', OLD.institution_type, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'user_institutions' AND row_key = json_array(OLD.id));
END;

CREATE TRIGGER history_account_categories_insert AFTER INSERT ON account_categories
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  UPDATE history_changes SET before_image = NULL WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_categories' AND row_key = json_array(NEW.id);
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'account_categories', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_categories' AND row_key = json_array(NEW.id));
END;
CREATE TRIGGER history_account_categories_update BEFORE UPDATE ON account_categories
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'account_categories', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'parent_id', OLD.parent_id, 'built_in_key', OLD.built_in_key, 'name', OLD.name, 'sort_order', OLD.sort_order, 'created_at', OLD.created_at, 'hidden', OLD.hidden)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_categories' AND row_key = json_array(OLD.id));
END;
CREATE TRIGGER history_account_categories_delete BEFORE DELETE ON account_categories
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'account_categories', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'parent_id', OLD.parent_id, 'built_in_key', OLD.built_in_key, 'name', OLD.name, 'sort_order', OLD.sort_order, 'created_at', OLD.created_at, 'hidden', OLD.hidden)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_categories' AND row_key = json_array(OLD.id));
END;

CREATE TRIGGER history_account_tags_insert AFTER INSERT ON account_tags
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'account_tags', json_array(NEW.account_id, NEW.tag_id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_tags' AND row_key = json_array(NEW.account_id, NEW.tag_id));
END;
CREATE TRIGGER history_account_tags_update BEFORE UPDATE ON account_tags
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'account_tags', json_array(OLD.account_id, OLD.tag_id), json_object('account_id', OLD.account_id, 'tag_id', OLD.tag_id)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_tags' AND row_key = json_array(OLD.account_id, OLD.tag_id));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'account_tags', json_array(NEW.account_id, NEW.tag_id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_tags' AND row_key = json_array(NEW.account_id, NEW.tag_id)) AND (NEW.account_id IS NOT OLD.account_id COLLATE BINARY OR NEW.tag_id IS NOT OLD.tag_id COLLATE BINARY);
END;
CREATE TRIGGER history_account_tags_delete BEFORE DELETE ON account_tags
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'account_tags', json_array(OLD.account_id, OLD.tag_id), json_object('account_id', OLD.account_id, 'tag_id', OLD.tag_id)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_tags' AND row_key = json_array(OLD.account_id, OLD.tag_id));
END;

CREATE TRIGGER history_crypto_holdings_insert AFTER INSERT ON crypto_holdings
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  UPDATE history_changes SET before_image = NULL WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'crypto_holdings' AND row_key = json_array(NEW.id);
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'crypto_holdings', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'crypto_holdings' AND row_key = json_array(NEW.id));
END;
CREATE TRIGGER history_crypto_holdings_update BEFORE UPDATE ON crypto_holdings
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'crypto_holdings', json_array(OLD.id), json_object('id', OLD.id, 'account_id', OLD.account_id, 'crypto_asset_id', OLD.crypto_asset_id, 'quantity', OLD.quantity, 'cost_basis', OLD.cost_basis, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'crypto_holdings' AND row_key = json_array(OLD.id));
END;
CREATE TRIGGER history_crypto_holdings_delete BEFORE DELETE ON crypto_holdings
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'crypto_holdings', json_array(OLD.id), json_object('id', OLD.id, 'account_id', OLD.account_id, 'crypto_asset_id', OLD.crypto_asset_id, 'quantity', OLD.quantity, 'cost_basis', OLD.cost_basis, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'crypto_holdings' AND row_key = json_array(OLD.id));
END;

CREATE TRIGGER history_payment_instruments_insert AFTER INSERT ON payment_instruments
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'payment_instruments', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'payment_instruments' AND row_key = json_array(NEW.id));
END;
CREATE TRIGGER history_payment_instruments_update BEFORE UPDATE ON payment_instruments
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'payment_instruments', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'remote_id', OLD.remote_id, 'account_id', OLD.account_id, 'instrument_type', OLD.instrument_type, 'label', OLD.label, 'last4', OLD.last4, 'archived_at', OLD.archived_at, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'payment_instruments' AND row_key = json_array(OLD.id));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'payment_instruments', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'payment_instruments' AND row_key = json_array(NEW.id)) AND (NEW.id IS NOT OLD.id COLLATE BINARY);
END;
CREATE TRIGGER history_payment_instruments_delete BEFORE DELETE ON payment_instruments
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'payment_instruments', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'remote_id', OLD.remote_id, 'account_id', OLD.account_id, 'instrument_type', OLD.instrument_type, 'label', OLD.label, 'last4', OLD.last4, 'archived_at', OLD.archived_at, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'payment_instruments' AND row_key = json_array(OLD.id));
END;

CREATE TRIGGER history_account_display_preferences_insert AFTER INSERT ON account_display_preferences
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'account_display_preferences', json_array(NEW.account_id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_display_preferences' AND row_key = json_array(NEW.account_id));
END;
CREATE TRIGGER history_account_display_preferences_update BEFORE UPDATE ON account_display_preferences
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'account_display_preferences', json_array(OLD.account_id), json_object('account_id', OLD.account_id, 'currency_display_mode', OLD.currency_display_mode)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_display_preferences' AND row_key = json_array(OLD.account_id));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'account_display_preferences', json_array(NEW.account_id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_display_preferences' AND row_key = json_array(NEW.account_id)) AND (NEW.account_id IS NOT OLD.account_id COLLATE BINARY);
END;
CREATE TRIGGER history_account_display_preferences_delete BEFORE DELETE ON account_display_preferences
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'account_display_preferences', json_array(OLD.account_id), json_object('account_id', OLD.account_id, 'currency_display_mode', OLD.currency_display_mode)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'account_display_preferences' AND row_key = json_array(OLD.account_id));
END;

CREATE TRIGGER history_credit_facility_profiles_insert AFTER INSERT ON credit_facility_profiles
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'credit_facility_profiles', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'credit_facility_profiles' AND row_key = json_array(NEW.id));
END;
CREATE TRIGGER history_credit_facility_profiles_update BEFORE UPDATE ON credit_facility_profiles
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'credit_facility_profiles', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'remote_id', OLD.remote_id, 'account_id', OLD.account_id, 'shared', OLD.shared, 'available_credit', OLD.available_credit, 'available_credit_on', OLD.available_credit_on, 'outstanding_status', OLD.outstanding_status, 'installment_status', OLD.installment_status, 'source', OLD.source, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'credit_facility_profiles' AND row_key = json_array(OLD.id));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'credit_facility_profiles', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'credit_facility_profiles' AND row_key = json_array(NEW.id)) AND (NEW.id IS NOT OLD.id COLLATE BINARY);
END;
CREATE TRIGGER history_credit_facility_profiles_delete BEFORE DELETE ON credit_facility_profiles
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'credit_facility_profiles', json_array(OLD.id), json_object('id', OLD.id, 'uuid', OLD.uuid, 'remote_id', OLD.remote_id, 'account_id', OLD.account_id, 'shared', OLD.shared, 'available_credit', OLD.available_credit, 'available_credit_on', OLD.available_credit_on, 'outstanding_status', OLD.outstanding_status, 'installment_status', OLD.installment_status, 'source', OLD.source, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'credit_facility_profiles' AND row_key = json_array(OLD.id));
END;

CREATE TRIGGER history_credit_facility_instruments_insert AFTER INSERT ON credit_facility_instruments
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'credit_facility_instruments', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'credit_facility_instruments' AND row_key = json_array(NEW.id));
END;
CREATE TRIGGER history_credit_facility_instruments_update BEFORE UPDATE ON credit_facility_instruments
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'credit_facility_instruments', json_array(OLD.id), json_object('id', OLD.id, 'credit_facility_profile_id', OLD.credit_facility_profile_id, 'payment_instrument_id', OLD.payment_instrument_id, 'currency_code', OLD.currency_code, 'settles_into_currency', OLD.settles_into_currency, 'settlement_mode', OLD.settlement_mode, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'credit_facility_instruments' AND row_key = json_array(OLD.id));
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'credit_facility_instruments', json_array(NEW.id), NULL
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'credit_facility_instruments' AND row_key = json_array(NEW.id)) AND (NEW.id IS NOT OLD.id COLLATE BINARY);
END;
CREATE TRIGGER history_credit_facility_instruments_delete BEFORE DELETE ON credit_facility_instruments
WHEN (SELECT group_id FROM history_state WHERE id = 1) IS NOT NULL
BEGIN
  INSERT INTO history_changes (group_id, table_name, row_key, before_image)
    SELECT (SELECT group_id FROM history_state WHERE id = 1), 'credit_facility_instruments', json_array(OLD.id), json_object('id', OLD.id, 'credit_facility_profile_id', OLD.credit_facility_profile_id, 'payment_instrument_id', OLD.payment_instrument_id, 'currency_code', OLD.currency_code, 'settles_into_currency', OLD.settles_into_currency, 'settlement_mode', OLD.settlement_mode, 'created_at', OLD.created_at)
    WHERE NOT EXISTS (SELECT 1 FROM history_changes WHERE group_id = (SELECT group_id FROM history_state WHERE id = 1) AND table_name = 'credit_facility_instruments' AND row_key = json_array(OLD.id));
END;
