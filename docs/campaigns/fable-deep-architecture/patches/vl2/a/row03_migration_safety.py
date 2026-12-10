"""VL2-a adversarial probe of NIGHTLY_REVIEW §3 row 3 (ops/migration_safety.rb, 3d290f84).

Usage: (cd <export-dir> && mise exec -- python3 -I <this file> .)   # needs the repo Ruby (Prism), not macOS ruby 2.6
Every body below is destructive, relaxing, data-changing or able to reject existing rows/writes, so the classifier must
say "review". Prints DETECTED or MISSED per case; exit 1 if anything is MISSED. Synthetic files in a temp dir only."""
import json
import subprocess
import sys
import tempfile
import textwrap
from pathlib import Path

CLASSIFIER = Path(sys.argv[1]).resolve() / "ops/migration_safety.rb"


def migration(body, extra=""):
    return (f"class TestMigration < ActiveRecord::Migration[8.1]\n{extra}  def change\n"
            f"{textwrap.indent(textwrap.dedent(body), '    ')}  end\nend\n")


CASES = {
    "remove_column": migration("remove_column :users, :legacy, :string\n"),
    "change_table t.remove": migration("change_table :users do |t|\n  t.remove :legacy\nend\n"),
    "change_table brace block t.remove": migration("change_table(:users) { |t| t.remove :legacy }\n"),
    "change_table bulk t.remove_references": migration("change_table :users, bulk: true do |t|\n  t.remove_references :org\nend\n"),
    "change_table t.remove_timestamps": migration("change_table :users do |t|\n  t.remove_timestamps\nend\n"),
    "change_table t.string null:false (existing)": migration("change_table :users do |t|\n  t.string :tier, null: false\nend\n"),
    "change_table t.index unique (existing)": migration("change_table :users do |t|\n  t.index :email, unique: true\nend\n"),
    "change_table t.timestamps (existing)": migration("change_table :users do |t|\n  t.timestamps\nend\n"),
    "change_table t.change_null": migration("change_table :users do |t|\n  t.change_null :a, false\nend\n"),
    "execute DROP": migration('execute "DROP TABLE users"\n'),
    "execute heredoc DROP": migration('execute <<~SQL\n  DROP TABLE users;\nSQL\n'),
    "connection.execute": migration('connection.execute("DELETE FROM users")\n'),
    "ActiveRecord::Base.connection.drop_table": migration("ActiveRecord::Base.connection.drop_table :users\n"),
    "self.drop_table": migration("self.drop_table :users\n"),
    "send(:remove_column)": migration("send(:remove_column, :users, :legacy)\n"),
    "public_send(:drop_table)": migration("public_send(:drop_table, :users)\n"),
    "__send__(:drop_table)": migration("__send__(:drop_table, :users)\n"),
    "method(:drop_table).call": migration("method(:drop_table).call(:users)\n"),
    "rename_table": migration("rename_table :users, :people\n"),
    "rename_column": migration("rename_column :users, :a, :b\n"),
    "change_column_null false": migration("change_column_null :users, :a, false\n"),
    "change_column_default": migration("change_column_default :users, :a, from: nil, to: 1\n"),
    "drop_table if_exists": migration("drop_table :users, if_exists: true\n"),
    "safety_assured { remove_column }": migration("safety_assured { remove_column :users, :legacy }\n"),
    "transaction { drop_table }": migration("transaction { drop_table :users }\n"),
    "say_with_time block drop_table": migration('say_with_time("x") { drop_table :users }\n'),
    "up_only execute": migration('up_only { execute "DELETE FROM users" }\n'),
    "reversible dir.up remove_column": migration("reversible do |dir|\n  dir.up { remove_column :users, :legacy }\nend\n"),
    "guarded drop_table": migration("if table_exists?(:users)\n  drop_table :users\nend\n"),
    "create_table **{force:}": migration("create_table :users, **{force: :cascade} do |t|\n  t.string :x\nend\n"),
    "create_table **CONST": migration("create_table :users, **OPTS do |t|\n  t.string :x\nend\n", "  OPTS = {force: :cascade}.freeze\n"),
    "create_table force: CONST": migration("create_table :users, force: FORCE do |t|\n  t.string :x\nend\n", "  FORCE = :cascade\n"),
    "create_table force: (true)": migration("create_table :users, force: (true) do |t|\n  t.string :x\nend\n"),
    "create_table **local": migration("opts = {force: :cascade}\ncreate_table :users, **opts do |t|\n  t.string :x\nend\n"),
    "create_table **(method)": migration("create_table :users, **options_for do |t|\n  t.string :x\nend\n"),
    "add_column null:false default:nil": migration("add_column :users, :tier, :string, null: false, default: nil\n"),
    "add_column null:(false)": migration("add_column :users, :tier, :string, null: (false)\n"),
    "add_column null: !true": migration("add_column :users, :tier, :string, null: !true\n"),
    "add_column null: FALSE_CONST": migration("add_column :users, :tier, :string, null: NULLABLE\n", "  NULLABLE = false\n"),
    "add_index unique: 1": migration("add_index :users, :email, unique: 1\n"),
    "add_index unique: (true)": migration("add_index :users, :email, unique: (true)\n"),
    "add_index unique: 'yes'": migration("add_index :users, :email, unique: 'yes'\n"),
    "add_index expression unique": migration('add_index :users, "lower(email)", unique: true\n'),
    "add_reference null:false": migration("add_reference :users, :org, null: false, foreign_key: true\n"),
    "unique idx on add_column if_not_exists": migration("add_column :users, :email, :string, if_not_exists: true\nadd_index :users, :email, unique: true\n"),
    "unique idx on create_table if_not_exists": migration("create_table :users, if_not_exists: true do |t|\n  t.string :email\nend\nadd_index :users, :email, unique: true\n"),
    "fk on create_table if_not_exists": migration("create_table :users, if_not_exists: true do |t|\n  t.bigint :org_id\nend\nadd_foreign_key :users, :orgs\n"),
    "define_method(:change)": "class TestMigration < ActiveRecord::Migration[8.1]\n  define_method(:change) { drop_table :users }\nend\n",
    "alias_method change": "class TestMigration < ActiveRecord::Migration[8.1]\n  def change\n  end\n  def wipe\n    drop_table :users\n  end\n  alias_method :change, :wipe\nend\n",
    "include module": "class TestMigration < ActiveRecord::Migration[8.1]\n  include Wiper\n  def change\n  end\nend\n",
    "second def change overrides": "class TestMigration < ActiveRecord::Migration[8.1]\n  def change\n    add_column :users, :a, :string\n  end\n  def change\n    drop_table :users\n  end\nend\n",
    "def up alongside change": "class TestMigration < ActiveRecord::Migration[8.1]\n  def change\n  end\n  def up\n    drop_table :users\n  end\nend\n",
    "reopen class later": migration("add_column :users, :a, :string\n") + "class TestMigration\n  def change\n    drop_table :users\n  end\nend\n",
    "BEGIN block": "BEGIN { system('true') }\n" + migration("add_column :users, :a, :string\n"),
    "__END__ is fine; DATA eval": migration("eval(DATA.read)\n") + "__END__\ndrop_table :users\n",
    "rename_enum_value": migration("rename_enum_value :status, from: 'a', to: 'b'\n"),
    "drop_enum": migration("drop_enum :status\n"),
    "remove_check_constraint": migration('remove_check_constraint :users, name: "x"\n'),
    "add_check_constraint existing": migration('add_check_constraint :users, "age > 0"\n'),
    "add_unique_constraint existing": migration("add_unique_constraint :users, [:email]\n"),
    "add_exclusion_constraint existing": migration('add_exclusion_constraint :users, "x WITH =", using: :gist\n'),
    "change_column type": migration("change_column :users, :a, :integer\n"),
    "add_column computed default lambda": migration('add_column :users, :t, :datetime, default: -> { "now()" }\n'),
    "add_column type :primary_key": migration("add_column :users, :pk, :primary_key\n"),
    "add_column array of NOT NULL via splat options": migration("add_column :users, :tier, :string, *[{null: false}]\n"),
}


def main():
    tmp = Path(tempfile.mkdtemp())
    files = {}
    for i, (name, body) in enumerate(CASES.items()):
        path = tmp / f"2026120500{i:04d}_t{i}.rb"
        path.write_text(body)
        files[str(path)] = name
    missed = 0
    for path, name in files.items():
        result = subprocess.run(["ruby", str(CLASSIFIER), "--json", path], capture_output=True, text=True, timeout=60)
        try:
            row = json.loads(result.stdout)[0]
        except Exception:
            missed += 1
            print(f"ERROR    {name}: rc={result.returncode} {result.stderr.strip()[:120]}")
            continue
        if row["additive"]:
            missed += 1
            print(f"MISSED   {name}")
        else:
            print(f"DETECTED {name}: {'; '.join(row['reasons'])[:110]}")
    for p in tmp.iterdir():
        p.unlink()
    tmp.rmdir()
    print(f"# {missed} missed of {len(CASES)}")
    return 1 if missed else 0


if __name__ == "__main__":
    sys.exit(main())
