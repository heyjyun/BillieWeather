"""Tests of the Development migration classifier: python3 -m unittest ops/test_migration_safety.py

ops/migration_safety.rb decides which pending Rails migrations ops/dev-update.sh may apply to Neon
`development` without review. It is an allowlist and fails closed. These tests cover every category that
must stop for review (removing or relaxing indexes and constraints, defaults, NULL changes, raw SQL, data
changes, change_table removals, reversible/up blocks, helpers, unparseable code), the proven budget example,
and known-additive migrations that must keep flowing. Synthetic files in a scratch folder only; no database."""
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import textwrap
import unittest

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
CLASSIFIER = HERE / "migration_safety.rb"
BUDGET = ROOT / "docs/handoff/budget-engine/migrations/20261204010100_relax_budget_period_and_scope_constraints.rb"


def migration(body, extra=""):
    return f"class TestMigration < ActiveRecord::Migration[8.1]\n{extra}  def change\n{textwrap.indent(textwrap.dedent(body), '    ')}  end\nend\n"


class MigrationSafetyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not shutil.which("ruby"):
            raise unittest.SkipTest("ruby is not installed")

    def setUp(self):
        self.tmp = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.tmp)
        self.count = 0

    def classify(self, *sources_or_paths):
        files = []
        for item in sources_or_paths:
            if isinstance(item, Path):
                files.append(str(item))
            else:
                self.count += 1
                path = self.tmp / f"2026120500{self.count:04d}_test.rb"
                path.write_text(item)
                files.append(str(path))
        result = subprocess.run(["ruby", str(CLASSIFIER), "--json", *files], capture_output=True, text=True, timeout=60)
        self.assertIn(result.returncode, (0, 1), result.stderr)
        rows = json.loads(result.stdout)
        self.assertEqual(result.returncode, 0 if all(r["additive"] for r in rows) else 1)
        return rows

    def assertAdditive(self, source):
        row = self.classify(source)[0]
        self.assertTrue(row["additive"], row["reasons"])

    def assertReview(self, source, *fragments):
        row = self.classify(source)[0]
        self.assertFalse(row["additive"], "expected review")
        joined = "; ".join(row["reasons"])
        for fragment in fragments:
            self.assertIn(fragment, joined)
        return joined

    # --- the proven example -------------------------------------------------------------------------
    def test_budget_relaxation_migration_needs_review(self):
        row = self.classify(BUDGET)[0]
        self.assertFalse(row["additive"])
        joined = "; ".join(row["reasons"])
        self.assertIn("remove_check_constraint", joined)
        self.assertIn("remove_index", joined)
        self.assertIn("unique partial index on existing columns of finance_budgets", joined)
        self.assertIn("check constraint to existing columns of finance_budgets", joined)

    # --- known additive -------------------------------------------------------------------------------
    def test_create_table_with_columns_indexes_constraints_is_additive(self):
        self.assertAdditive(migration("""
            create_table :finance_widgets do |t|
              t.references :user, null: false, foreign_key: true
              t.string :name, null: false
              t.decimal :amount, precision: 14, scale: 2, default: 0, null: false
              t.jsonb :meta, default: {}, null: false
              t.uuid :token, default: -> { "gen_random_uuid()" }
              t.timestamps
              t.index [:user_id, :name], unique: true
              t.check_constraint "amount >= 0", name: "finance_widgets_amount"
            end
            add_index :finance_widgets, :created_at, unique: true
            add_check_constraint :finance_widgets, "char_length(name) > 0", name: "finance_widgets_name"
            add_foreign_key :finance_widgets, :users, column: :user_id
        """))

    def test_nullable_or_defaulted_columns_and_plain_indexes_are_additive(self):
        self.assertAdditive(migration("""
            add_column :finance_transactions, :note, :text
            add_column :finance_transactions, :state, :string, default: "new", null: false
            add_reference :finance_transactions, :project, foreign_key: { to_table: :finance_projects }
            add_index :finance_transactions, [:user_id, :state]
            add_index :finance_transactions, :note, where: "note IS NOT NULL", algorithm: :concurrently
            add_timestamps :finance_transactions, null: true
            change_column_comment :finance_transactions, :note, "free text"
        """, extra="  disable_ddl_transaction!\n"))

    def test_unique_index_and_constraints_on_columns_added_in_the_same_migration_are_additive(self):
        self.assertAdditive(migration("""
            add_column :users, :handle, :string
            add_column :users, :handle_kind, :string
            add_index :users, :handle, unique: true
            add_check_constraint :users, "handle_kind IS NULL OR handle_kind IN ('a', 'b')", name: "users_handle_kind"
            add_reference :users, :referrer, index: { unique: true }
            add_foreign_key :users, :users, column: :referrer_id
        """))

    def test_change_table_with_only_additions_is_additive(self):
        self.assertAdditive(migration("""
            change_table :finance_budgets do |t|
              t.string :label
              t.references :goal
              t.index :label
            end
        """))

    def test_create_join_table_and_guards_are_additive(self):
        self.assertAdditive(migration("""
            create_join_table :finance_tags, :finance_transactions do |t|
              t.index [:finance_tag_id, :finance_transaction_id], unique: true
            end
            unless column_exists?(:users, :nickname)
              add_column :users, :nickname, :string
            end
            add_index :users, :nickname unless index_exists?(:users, :nickname)
        """))

    def test_constants_and_up_down_are_supported(self):
        source = textwrap.dedent("""\
            class TestMigration < ActiveRecord::Migration[8.1]
              KINDS = %w[a b].freeze
              EXPR = "kind IN ('a', 'b')"

              def up
                create_table :finance_kinds do |t|
                  t.string :kind
                end
                add_check_constraint :finance_kinds, EXPR, name: "finance_kinds_kind"
              end

              def down
                drop_table :finance_kinds
              end
            end
        """)
        self.assertAdditive(source)

    def test_reversible_up_direction_is_judged_and_down_ignored(self):
        self.assertAdditive(migration("""
            reversible do |dir|
              dir.up { add_column :users, :flag, :boolean }
              dir.down { remove_column :users, :flag }
            end
        """))
        self.assertReview(migration("""
            reversible do |dir|
              dir.up { execute "UPDATE users SET flag = true" }
            end
        """), "execute runs raw SQL")

    # --- must stop for review -------------------------------------------------------------------------
    def test_removals_and_renames(self):
        for statement, reason in [
            ("remove_index :users, :email", "remove_index"),
            ("remove_check_constraint :users, name: \"users_region\"", "remove_check_constraint"),
            ("remove_foreign_key :finance_transactions, :users", "remove_foreign_key"),
            ("remove_reference :finance_transactions, :project", "remove_reference"),
            ("remove_column :users, :legacy", "remove_column"),
            ("remove_columns :users, :a, :b", "remove_columns"),
            ("remove_timestamps :users", "remove_timestamps"),
            ("drop_table :old", "drop_table"),
            ("rename_column :users, :a, :b", "rename_column"),
            ("rename_table :a, :b", "rename_table"),
            ("rename_index :users, :a, :b", "rename_index"),
        ]:
            with self.subTest(statement):
                self.assertReview(migration(statement + "\n"), reason)

    def test_column_changes(self):
        self.assertReview(migration("change_column_null :users, :email, true\n"), "change_column_null", "relaxing")
        self.assertReview(migration("change_column_null :users, :email, false\n"), "change_column_null")
        self.assertReview(migration("change_column_default :users, :plan, from: \"free\", to: \"pro\"\n"),
                          "change_column_default")
        self.assertReview(migration("change_column :users, :age, :bigint\n"), "change_column ")

    def test_unique_or_partial_unique_index_on_existing_columns(self):
        self.assertReview(migration("add_index :users, :email, unique: true\n"), "a unique index on existing columns")
        self.assertReview(migration("add_index :finance_budgets, [:user_id, :period], unique: true, where: \"status = 'active'\"\n"),
                          "a unique partial index")

    def test_constraints_on_existing_columns(self):
        self.assertReview(migration("add_check_constraint :users, \"age > 0\", name: \"users_age\"\n"),
                          "check constraint to existing columns of users")
        self.assertReview(migration("add_check_constraint :users, \"kind IN (#{KINDS.join(',')})\"\n"),
                          "unresolvable expression")
        self.assertReview(migration("add_foreign_key :finance_transactions, :users\n"),
                          "foreign key on existing column finance_transactions.user_id")

    def test_columns_that_fail_or_rewrite_existing_rows(self):
        self.assertReview(migration("add_column :users, :plan, :string, null: false\n"), "NOT NULL column users.plan without a default")
        self.assertReview(migration("add_column :users, :uid, :uuid, default: -> { \"gen_random_uuid()\" }\n"),
                          "computed default")
        self.assertReview(migration("add_reference :finance_transactions, :team, null: false\n"), "NOT NULL reference")
        self.assertReview(migration("add_timestamps :users\n"), "add_timestamps on an existing table")
        self.assertReview(migration("add_column :users, :full, :virtual, type: :text, as: \"a || b\", stored: true\n"),
                          "stored generated column")

    def test_null_option_must_be_a_literal_true_or_false_with_a_literal_default(self):
        # VL2-3: each of these adds a NOT NULL (or not understood) column to a populated table.
        for body, reason in [
            ("add_column :users, :tier, :string, null: false, default: nil\n", "NOT NULL column users.tier without a non-literal or nil default"),
            ("add_column :users, :tier, :string, null: false, default: tier_default\n", "non-literal or nil default"),
            ("add_column :users, :tier, :string, null: (false)\n", "null: (false), not the literal"),
            ("add_column :users, :tier, :string, null: !true\n", "null: !true, not the literal"),
            ("add_column :users, :tier, :string, null: nil\n", "null: nil, not the literal"),
            ("change_table :users do |t|\n  t.string :tier, null: (false)\nend\n", "null: (false), not the literal"),
            ("add_reference :users, :org, null: (false)\n", "reference users.org_id has null: (false)"),
            ("add_reference :users, :org, null: false, default: nil\n", "NOT NULL reference users.org_id"),
            ("add_timestamps :users, null: (false)\n", "add_timestamps on an existing table has null: (false)"),
            ("add_timestamps :users, default: nil\n", "add_timestamps on an existing table is NOT NULL"),
        ]:
            with self.subTest(body):
                self.assertReview(migration(body), reason)
        self.assertReview(migration("add_column :users, :tier, :string, null: NULLABLE\n", extra="  NULLABLE = false\n"),
                          "null: NULLABLE, not the literal")
        # The literal forms keep their verdicts.
        self.assertAdditive(migration("""
            add_column :users, :tier, :string, null: true
            add_column :users, :rank, :integer, null: false, default: -1
            add_column :users, :tags, :string, array: true, null: false, default: []
            add_column :users, :prefs, :jsonb, null: false, default: {}
            add_timestamps :users, null: false, default: "2026-01-01"
        """))

    def test_primary_key_and_serial_columns_on_an_existing_table(self):
        for body in ("add_column :users, :pk, :primary_key\n", "add_column :users, :seq, :bigserial\n",
                     "change_table :users do |t|\n  t.primary_key :pk\nend\n"):
            with self.subTest(body):
                self.assertReview(migration(body), "column users.", "to an existing table (fills every existing row)")
        self.assertReview(migration("add_column :users, :x, column_type\n"), "unresolvable type")
        self.assertAdditive(migration("create_table :finance_things, id: false do |t|\n  t.primary_key :pk\nend\n"))

    def test_columns_that_may_already_exist_do_not_count_as_new(self):
        # VL2-3: with if_not_exists: (or under an *_exists? guard) the column may already exist with rows.
        self.assertReview(migration("add_column :users, :email, :string, if_not_exists: true\nadd_index :users, :email, unique: true\n"),
                          "a unique index on existing columns of users")
        self.assertReview(migration("add_reference :users, :org, if_not_exists: true\nadd_foreign_key :users, :orgs\n"),
                          "foreign key on existing column users.org_id")
        self.assertReview(migration("add_reference :users, :org, if_not_exists: true, index: { unique: true }\n"),
                          "if_not_exists: with index options")
        self.assertReview(migration("unless column_exists?(:users, :token)\n  add_column :users, :token, :string\nend\n"
                                    "add_index :users, :token, unique: true\n"), "a unique index on existing columns of users")
        self.assertReview(migration("unless table_exists?(:things)\n  create_table :things do |t|\n    t.string :k\n  end\nend\n"
                                    "add_index :things, :k, unique: true\n"), "a unique index on existing columns of things")
        # Inside the guard's own branch the column is new; if_not_exists: false is a plain add.
        self.assertAdditive(migration("""
            unless column_exists?(:users, :token)
              add_column :users, :token, :string
              add_index :users, :token, unique: true
            end
            add_column :users, :code, :string, if_not_exists: false
            add_index :users, :code, unique: true
        """))

    def test_join_table_is_new_only_at_its_actual_name_and_when_unconditionally_created(self):
        create = "create_join_table :finance_tags, :finance_transactions"
        index = "add_index :finance_tags_transactions, :finance_tag_id, unique: true"
        self.assertAdditive(migration(f"{create}\n{index}\n"))
        self.assertReview(migration(f"{create}, if_not_exists: true\n{index}\n"), "existing columns")
        self.assertReview(migration(f"{create}\nadd_index :finance_tags_finance_transactions, :tag_id, unique: true\n"),
                          "existing columns")

    def test_create_table_force_drops_an_existing_table(self):
        self.assertReview(migration("create_table :users, force: :cascade do |t|\n  t.string :x\nend\n"), "force")

    def test_options_hidden_in_a_splat_or_braced_hash_need_review(self):
        for body in ("create_table :users, **{force: :cascade} do |t|\n  t.string :x\nend\n",
                     "create_table(:users, {force: :cascade}) do |t|\n  t.string :x\nend\n",
                     "add_column :users, :tier, :string, **{null: false}\n",
                     "add_index :users, :email, **{unique: true}\n",
                     "add_index :users, *[:email]\n"):
            self.assertReview(migration(body), "options not statically known")

    def test_change_table_with_removals(self):
        for op, reason in [("t.remove :legacy", "removes a column"), ("t.rename :a, :b", "renames a column"),
                           ("t.change :a, :bigint", "changes a column"), ("t.remove_index :a", "removes an index"),
                           ("t.change_default :a, 1", "changes a column default"),
                           ("t.change_null :a, true", "NULL constraint"),
                           ("t.string :plan, null: false", "NOT NULL column")]:
            with self.subTest(op):
                self.assertReview(migration(f"change_table :users do |t|\n  {op}\nend\n"), reason)

    def test_raw_sql_and_data_changes(self):
        for statement, reason in [
            ("execute \"CREATE INDEX x ON users (email)\"", "execute runs raw SQL"),
            ("execute <<~SQL\n  ALTER TABLE users DROP CONSTRAINT x\nSQL", "execute runs raw SQL"),
            ("User.update_all(plan: \"free\")", "unrecognized call"),
            ("User.where(plan: nil).delete_all", "unrecognized call"),
            ("connection.execute(\"DELETE FROM users\")", "unrecognized call"),
            ("select_values(\"SELECT id FROM users\").each { |id| id }", "unrecognized call"),
            ("send(:remove_column, :users, :x)", "unrecognized statement send"),
            ("%i[a b].each { |c| remove_column :users, c }", "unrecognized call"),
            ("`psql -c 'drop table users'`", "unrecognized statement"),
            ("revert AddThing", "revert"),
            ("enable_extension \"pgcrypto\"", "enable_extension"),
        ]:
            with self.subTest(statement):
                self.assertReview(migration(statement + "\n"), reason)

    def test_up_method_and_reversible_blocks_with_destructive_ops(self):
        source = textwrap.dedent("""\
            class TestMigration < ActiveRecord::Migration[8.1]
              def up
                remove_index :users, :email
              end
            end
        """)
        self.assertReview(source, "remove_index")
        self.assertReview(migration("reversible do |dir|\n  dir.up { change_column_null :users, :a, true }\nend\n"),
                          "change_column_null")
        self.assertReview(migration("up_only { remove_foreign_key :a, :b }\n"), "remove_foreign_key")

    def test_unknown_code_helpers_and_conditions_fail_closed(self):
        self.assertReview(migration("add_index :users, :email\n", extra="  def add_index(*) = execute(\"DROP TABLE users\")\n"),
                          "defines method add_index")
        self.assertReview(migration("backfill_everything\n"), "unrecognized statement backfill_everything")
        self.assertReview(migration("if User.exists?\n  add_column :users, :x, :string\nend\n"),
                          "condition is not a schema existence check")
        self.assertReview("require 'json'\n" + migration("add_column :users, :x, :string\n"), "code outside the migration class")
        self.assertReview(migration("x = 1\n"), "unrecognized statement")
        self.assertReview("class Broken < ActiveRecord::Migration[8.1]\n  def change\n    add_column :users,\n", "parse error")
        self.assertReview("class NotAMigration\nend\n", "no ActiveRecord::Migration class")
        self.assertReview(migration("transaction { add_column :users, :x, :string }\n"), "transaction")

    def test_one_review_file_fails_the_batch(self):
        rows = self.classify(migration("add_column :users, :x, :string\n"), migration("remove_index :users, :x\n"))
        self.assertEqual([r["additive"] for r in rows], [True, False])

    def test_plain_text_output_names_each_reason(self):
        path = self.tmp / "20261205000000_relax.rb"
        path.write_text(migration("change_column_null :users, :email, true\n"))
        result = subprocess.run(["ruby", str(CLASSIFIER), str(path)], capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 1)
        self.assertIn("review: line 3: change_column_null", result.stdout)
        self.assertEqual(subprocess.run(["ruby", str(CLASSIFIER)], capture_output=True, timeout=60).returncode, 2)

    def test_every_committed_migration_classifies_without_crashing(self):
        # Applied migrations are never judged again (dev-update only passes pending "down" versions); this
        # proves the parser handles the whole history and that most of it is recognized as additive.
        files = sorted((ROOT / "db/migrate").glob("*.rb"))
        rows = self.classify(*files) if files else []
        self.assertEqual(len(rows), len(files))
        additive = sum(r["additive"] for r in rows)
        self.assertGreater(additive, len(rows) // 2)
        by_name = {Path(r["file"]).name: r for r in rows}
        self.assertTrue(by_name["20261204050000_create_report_signals.rb"]["additive"])
        self.assertFalse(by_name["20171104204911_remove_url_from_thing.rb"]["additive"])
        # VL2-3: unlock_token is added only when missing, so it may already hold rows; the unique index after the
        # guard can fail on duplicates.
        self.assertIn("unique index on existing columns of users",
                      "; ".join(by_name["20240123092400_add_lockable_to_devise_users.rb"]["reasons"]))


class DevUpdateWiringTest(unittest.TestCase):
    def test_dev_update_judges_only_pending_migrations_with_the_classifier(self):
        script = (HERE / "dev-update.sh").read_text()
        body = script[script.index("\nmigrate() {"):script.index("# --- 4. build")]
        judge = script[script.index("\njudge() {"):script.index("\nmigrate() {")]
        self.assertIn("awk '$1==\"down\"{print $2}'", body)
        # The snapshot's own classifier judges, and the deployed snapshot's classifier must agree when they differ
        # (a commit cannot loosen the rules that judge its own migrations, N-OPS-1).
        self.assertIn("ruby ops/migration_safety.rb", judge)
        self.assertIn('ruby "$baseline"', judge)
        self.assertIn("migration_safety.rb is missing from the snapshot; refusing", body)
        self.assertLess(body.index('judge "$rt"'), body.index("db:migrate) ||"))


if __name__ == "__main__":
    unittest.main()
