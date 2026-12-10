//! Atomic multi-statement writes and point-in-time multi-query reads on a local database.
//!
//! The SQL plugin hands every statement to a connection pool, so the web view cannot hold a
//! transaction open across calls: `BEGIN` and `COMMIT` may run on different connections. Financial
//! operations that touch several rows or tables (a restore, a multi-account import, deleting
//! everything, renaming a category across tables) therefore send their statements as ONE batch to
//! the commands in this module, which run them on a single pooled connection inside one SQLite
//! transaction: every statement applies or none does, also when the app is killed half-way.
//!
//! Reads for a backup go through `select_all`, which answers all queries from one read
//! transaction, so the exported tables describe the same instant even while something else writes.
//!
//! The pool is the plugin's own (same file, same pragmas, foreign keys on), so these commands and
//! the plugin's single statements serialize through SQLite's normal locking.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value as JsonValue};
use sqlx::sqlite::{SqliteArguments, SqliteRow};
use sqlx::{Column, Row, Sqlite, SqlitePool, TypeInfo, ValueRef};

/// The most statements one batch may carry. A remembered rule or a website download writes one statement
/// per changed entry, so this has to exceed the number of entries a book can reasonably hold.
pub const MAX_STATEMENTS: usize = 100_000;

#[derive(Deserialize, Debug, Clone)]
pub struct Statement {
    pub sql: String,
    #[serde(default)]
    pub params: Vec<JsonValue>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Outcome {
    pub rows_affected: u64,
    pub last_insert_id: i64,
}

/// Binds JSON parameters with their natural SQLite type. Whole numbers are bound as integers
/// (money is integer cents), never as floating point.
fn bind(statement: &Statement) -> sqlx::query::Query<'_, Sqlite, SqliteArguments> {
    // As with the SQL plugin IPC, the app provides the statement and binds data separately.
    let mut query = sqlx::query(sqlx::AssertSqlSafe(statement.sql.as_str()));
    for value in &statement.params {
        query = match value {
            JsonValue::Null => query.bind(None::<String>),
            JsonValue::Bool(flag) => query.bind(i64::from(*flag)),
            JsonValue::Number(number) => match number.as_i64() {
                Some(whole) => query.bind(whole),
                None => query.bind(number.as_f64().unwrap_or_default()),
            },
            JsonValue::String(text) => query.bind(text.as_str()),
            other => query.bind(other.to_string()),
        };
    }
    query
}

/// Runs every statement in one `BEGIN IMMEDIATE` transaction. Any failure rolls all of them back.
/// A later statement can refer to an earlier insert with `last_insert_rowid()`.
pub async fn execute_all(pool: &SqlitePool, statements: &[Statement]) -> Result<Vec<Outcome>, sqlx::Error> {
    if statements.len() > MAX_STATEMENTS {
        return Err(sqlx::Error::Protocol("too many statements in one transaction".into()));
    }
    // IMMEDIATE takes the write lock up front, so the batch never fails half-way on a lock upgrade.
    let mut transaction = pool.begin_with("BEGIN IMMEDIATE").await?;
    let mut outcomes = Vec::with_capacity(statements.len());
    for statement in statements {
        // Returning early drops the transaction, which rolls it back.
        let result = bind(statement).execute(&mut *transaction).await?;
        outcomes.push(Outcome { rows_affected: result.rows_affected(), last_insert_id: result.last_insert_rowid() });
    }
    transaction.commit().await?;
    Ok(outcomes)
}

/// Answers every query from one read transaction (one consistent point in time).
pub async fn select_all(pool: &SqlitePool, queries: &[Statement]) -> Result<Vec<Vec<Map<String, JsonValue>>>, sqlx::Error> {
    if queries.len() > MAX_STATEMENTS {
        return Err(sqlx::Error::Protocol("too many statements in one transaction".into()));
    }
    let mut transaction = pool.begin().await?;
    let mut results = Vec::with_capacity(queries.len());
    for query in queries {
        let rows = bind(query).fetch_all(&mut *transaction).await?;
        results.push(rows.iter().map(row_to_json).collect::<Result<Vec<_>, _>>()?);
    }
    transaction.rollback().await?;
    Ok(results)
}

fn row_to_json(row: &SqliteRow) -> Result<Map<String, JsonValue>, sqlx::Error> {
    let mut object = Map::with_capacity(row.columns().len());
    for (index, column) in row.columns().iter().enumerate() {
        let raw = row.try_get_raw(index)?;
        let value = if raw.is_null() {
            JsonValue::Null
        } else {
            match raw.type_info().name() {
                "INTEGER" | "NUMERIC" | "BOOLEAN" => JsonValue::from(row.try_get::<i64, _>(index)?),
                "REAL" => JsonValue::from(row.try_get::<f64, _>(index)?),
                "BLOB" => JsonValue::from(row.try_get::<Vec<u8>, _>(index)?),
                _ => JsonValue::String(row.try_get::<String, _>(index)?),
            }
        };
        object.insert(column.name().to_string(), value);
    }
    Ok(object)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use sqlx::sqlite::{SqliteConnectOptions, SqlitePoolOptions};

    fn statement(sql: &str, params: JsonValue) -> Statement {
        Statement { sql: sql.to_string(), params: params.as_array().cloned().unwrap_or_default() }
    }

    /// A file-backed pool with several connections, like the app's (an in-memory database would
    /// give every connection its own data).
    async fn pool(name: &str) -> SqlitePool {
        let path = std::env::temp_dir().join(format!("bw-transaction-test-{name}-{}.db", std::process::id()));
        for suffix in ["", "-wal", "-shm", "-journal"] {
            let _ = std::fs::remove_file(format!("{}{suffix}", path.display()));
        }
        let pool = SqlitePoolOptions::new()
            .max_connections(4)
            .connect_with(SqliteConnectOptions::new().filename(&path).create_if_missing(true))
            .await
            .unwrap();
        execute_all(&pool, &[
            statement("CREATE TABLE statements (id INTEGER PRIMARY KEY, sha256 TEXT NOT NULL UNIQUE)", json!([])),
            statement("CREATE TABLE transactions (id INTEGER PRIMARY KEY, statement_id INTEGER NOT NULL REFERENCES statements(id), amount_cents INTEGER NOT NULL, note)", json!([])),
        ]).await.unwrap();
        pool
    }

    async fn count(pool: &SqlitePool, table: &str) -> i64 {
        sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT COUNT(*) FROM {table}"))).fetch_one(pool).await.unwrap()
    }

    fn run<F: std::future::Future>(future: F) -> F::Output {
        tauri::async_runtime::block_on(future)
    }

    #[test]
    fn a_failing_statement_rolls_back_every_earlier_one() {
        run(async {
            let pool = pool("rollback").await;
            let error = execute_all(&pool, &[
                statement("INSERT INTO statements (sha256) VALUES (?)", json!(["a"])),
                statement("INSERT INTO transactions (statement_id, amount_cents) VALUES (last_insert_rowid(), ?)", json!([-1250])),
                // Violates the UNIQUE constraint: the two inserts above must disappear with it.
                statement("INSERT INTO statements (sha256) VALUES (?)", json!(["a"])),
            ]).await;
            assert!(error.is_err());
            assert_eq!((count(&pool, "statements").await, count(&pool, "transactions").await), (0, 0));
            // The pool is usable afterwards and holds no half-open transaction.
            let done = execute_all(&pool, &[statement("INSERT INTO statements (sha256) VALUES (?)", json!(["a"]))]).await.unwrap();
            assert_eq!(done, vec![Outcome { rows_affected: 1, last_insert_id: 1 }]);
        });
    }

    #[test]
    fn statements_share_one_connection_and_foreign_keys_are_enforced() {
        run(async {
            let pool = pool("chain").await;
            let outcomes = execute_all(&pool, &[
                statement("INSERT INTO statements (sha256) VALUES ($1)", json!(["a"])),
                statement("INSERT INTO transactions (statement_id, amount_cents) VALUES (last_insert_rowid(), $1)", json!([4200])),
            ]).await.unwrap();
            assert_eq!(outcomes[0].last_insert_id, 1);
            assert_eq!(count(&pool, "transactions").await, 1);
            let orphan = execute_all(&pool, &[statement("INSERT INTO transactions (statement_id, amount_cents) VALUES (99, 1)", json!([]))]).await;
            assert!(orphan.is_err(), "an entry cannot point at a statement that does not exist");
        });
    }

    #[test]
    fn whole_numbers_are_stored_as_integers_and_read_back_exactly() {
        run(async {
            let pool = pool("types").await;
            execute_all(&pool, &[
                statement("INSERT INTO statements (sha256) VALUES ('a')", json!([])),
                // `note` has no declared type, so it keeps exactly what was bound.
                statement("INSERT INTO transactions (statement_id, amount_cents, note) VALUES (1, ?, ?)", json!([900_719_925_474_099_i64, 12])),
                statement("INSERT INTO transactions (statement_id, amount_cents, note) VALUES (1, ?, ?)", json!([-5, "text"])),
                statement("INSERT INTO transactions (statement_id, amount_cents, note) VALUES (1, ?, ?)", json!([0, null])),
                statement("INSERT INTO transactions (statement_id, amount_cents, note) VALUES (1, ?, ?)", json!([1, 1.5])),
            ]).await.unwrap();
            let rows = select_all(&pool, &[statement("SELECT amount_cents, note, typeof(note) AS kind FROM transactions ORDER BY id", json!([]))]).await.unwrap();
            assert_eq!(JsonValue::from(rows[0].clone()), json!([
                {"amount_cents": 900_719_925_474_099_i64, "note": 12, "kind": "integer"},
                {"amount_cents": -5, "note": "text", "kind": "text"},
                {"amount_cents": 0, "note": null, "kind": "null"},
                {"amount_cents": 1, "note": 1.5, "kind": "real"},
            ]));
        });
    }

    /// The website download (src/services/webSyncApply.ts) plans set-based statements: scratch tables in the
    /// connection's temp schema, id lists as one JSON value, `UPDATE OR IGNORE ... FROM (VALUES ...)`. They
    /// must work in one batch on a pooled connection and leave nothing behind, committed or rolled back.
    #[test]
    fn a_download_batch_uses_scratch_tables_json_lists_and_row_skipping_updates() {
        run(async {
            let pool = pool("download").await;
            execute_all(&pool, &[
                statement("CREATE TABLE amounts (id INTEGER PRIMARY KEY, cents INTEGER NOT NULL CHECK (cents <> 0), modified INTEGER NOT NULL DEFAULT 0)", json!([])),
                statement("INSERT INTO amounts (id, cents, modified) VALUES (1, -100, 0), (2, -200, 1), (3, -300, 0), (4, -400, 0)", json!([])),
            ]).await.unwrap();
            let batch = |last: Statement| vec![
                statement("CREATE TEMP TABLE IF NOT EXISTS web_sync_gone (id INTEGER PRIMARY KEY)", json!([])),
                statement("DELETE FROM web_sync_gone", json!([])),
                statement("INSERT OR IGNORE INTO web_sync_gone (id) SELECT value FROM json_each(?)", json!(["[4]"])),
                // Row 2 keeps its value (decided inside the statement); row 3 would break the CHECK and is skipped.
                statement("WITH incoming(id, cents) AS (VALUES (?,?),(?,?),(?,?)) UPDATE OR IGNORE amounts SET cents = CASE WHEN amounts.modified = 1 THEN amounts.cents ELSE i.cents END FROM incoming i WHERE amounts.id = i.id",
                    json!([1, -150, 2, -250, 3, 0])),
                statement("DELETE FROM amounts WHERE id IN (SELECT id FROM web_sync_gone)", json!([])),
                last,
                statement("DROP TABLE IF EXISTS web_sync_gone", json!([])),
            ];
            let temp_tables = "SELECT COUNT(*) AS n FROM sqlite_temp_master WHERE name = 'web_sync_gone'";
            // A failure after the scratch table exists rolls everything back, the table included.
            assert!(execute_all(&pool, &batch(statement("INSERT INTO amounts (id, cents) VALUES (1, 5)", json!([])))).await.is_err());
            let rows = select_all(&pool, &[statement("SELECT id, cents FROM amounts ORDER BY id", json!([]))]).await.unwrap();
            assert_eq!(JsonValue::from(rows[0].clone()), json!([{"id": 1, "cents": -100}, {"id": 2, "cents": -200}, {"id": 3, "cents": -300}, {"id": 4, "cents": -400}]));
            execute_all(&pool, &batch(statement("SELECT 1", json!([])))).await.unwrap();
            let rows = select_all(&pool, &[statement("SELECT id, cents FROM amounts ORDER BY id", json!([]))]).await.unwrap();
            assert_eq!(JsonValue::from(rows[0].clone()), json!([{"id": 1, "cents": -150}, {"id": 2, "cents": -200}, {"id": 3, "cents": -300}]));
            // The refund check after a download keeps each expense's links in order with a window function.
            let running = select_all(&pool, &[statement("SELECT id, SUM(cents) OVER (ORDER BY id ROWS UNBOUNDED PRECEDING) AS total FROM amounts ORDER BY id", json!([]))]).await.unwrap();
            assert_eq!(JsonValue::from(running[0].clone()), json!([{"id": 1, "total": -150}, {"id": 2, "total": -350}, {"id": 3, "total": -650}]));
            // No connection of the pool keeps the scratch table (each of the 4 is asked).
            for _ in 0..8 {
                let left = select_all(&pool, &[statement(temp_tables, json!([]))]).await.unwrap();
                assert_eq!(JsonValue::from(left[0].clone()), json!([{"n": 0}]));
            }
        });
    }

    #[test]
    fn a_snapshot_answers_every_query_and_refuses_oversized_batches() {
        run(async {
            let pool = pool("snapshot").await;
            execute_all(&pool, &[
                statement("INSERT INTO statements (sha256) VALUES ('a')", json!([])),
                statement("INSERT INTO transactions (statement_id, amount_cents) VALUES (1, 100), (1, -40)", json!([])),
            ]).await.unwrap();
            let results = select_all(&pool, &[
                statement("SELECT COUNT(*) AS n FROM statements", json!([])),
                statement("SELECT SUM(amount_cents) AS total FROM transactions WHERE statement_id = ?", json!([1])),
            ]).await.unwrap();
            assert_eq!(JsonValue::from(results), json!([[{"n": 1}], [{"total": 60}]]));
            let many: Vec<Statement> = (0..=MAX_STATEMENTS).map(|_| statement("SELECT 1", json!([]))).collect();
            assert!(execute_all(&pool, &many).await.is_err());
            assert!(select_all(&pool, &many).await.is_err());
        });
    }

    const CRASH_DB: &str = "BW_CRASH_DB";
    const ROWS: i64 = 40;

    fn import_batch(sha: &str) -> Vec<Statement> {
        let mut batch = vec![statement("INSERT INTO statements (sha256) VALUES (?)", json!([sha]))];
        for row in 0..ROWS {
            batch.push(statement("INSERT INTO transactions (statement_id, amount_cents) VALUES ((SELECT id FROM statements WHERE sha256 = ?), ?)", json!([sha, row])));
        }
        batch
    }

    /// Not a test of its own: the process `a_killed_writer_leaves_only_whole_imports` kills.
    #[test]
    fn crash_child() {
        let Ok(path) = std::env::var(CRASH_DB) else { return };
        run(async {
            let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path)).await.unwrap();
            for n in 0.. {
                execute_all(&pool, &import_batch(&format!("{}-{n}", std::process::id()))).await.unwrap();
            }
        });
    }

    #[test]
    fn a_killed_writer_leaves_only_whole_imports() {
        for (journal, round) in [("delete", 0), ("delete", 1), ("wal", 2), ("wal", 3)] {
            let path = std::env::temp_dir().join(format!("bw-transaction-test-crash{round}-{}.db", std::process::id()));
            run(async {
                let pool = pool(&format!("crash{round}")).await;
                sqlx::query(sqlx::AssertSqlSafe(format!("PRAGMA journal_mode = {journal}"))).execute(&pool).await.unwrap();
                pool.close().await;
            });
            let mut child = std::process::Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "transaction::tests::crash_child", "--nocapture"])
                .env(CRASH_DB, &path)
                .stdout(std::process::Stdio::null())
                .spawn()
                .unwrap();
            std::thread::sleep(std::time::Duration::from_millis(400 + 137 * round));
            child.kill().unwrap(); // SIGKILL: no cleanup code runs
            child.wait().unwrap();
            run(async {
                let pool = SqlitePoolOptions::new().connect_with(SqliteConnectOptions::new().filename(&path)).await.unwrap();
                let imports = count(&pool, "statements").await;
                assert!(imports > 0, "the writer never committed anything");
                let torn: i64 = sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT COUNT(*) FROM statements s WHERE (SELECT COUNT(*) FROM transactions t WHERE t.statement_id = s.id) <> {ROWS}"))).fetch_one(&pool).await.unwrap();
                assert_eq!((torn, count(&pool, "transactions").await), (0, imports * ROWS));
                let integrity: String = sqlx::query_scalar("PRAGMA integrity_check").fetch_one(&pool).await.unwrap();
                assert_eq!(integrity, "ok");
                assert!(sqlx::query("PRAGMA foreign_key_check").fetch_all(&pool).await.unwrap().is_empty());
                // The next launch can write at once: the dead process left no lock behind.
                execute_all(&pool, &import_batch("after")).await.unwrap();
                pool.close().await;
            });
        }
    }

    #[test]
    fn a_busy_database_is_waited_for_and_a_stuck_one_is_reported_without_writing() {
        run(async {
            let pool = pool("busy").await;
            let path = std::env::temp_dir().join(format!("bw-transaction-test-busy-{}.db", std::process::id()));
            let other = SqlitePoolOptions::new().max_connections(1).connect_with(SqliteConnectOptions::new().filename(&path)).await.unwrap();
            let hold = other.begin_with("BEGIN IMMEDIATE").await.unwrap();
            let release = std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(900));
                run(async { hold.rollback().await.unwrap() });
            });
            execute_all(&pool, &import_batch("waited")).await.unwrap();
            release.join().unwrap();

            let hold = other.begin_with("BEGIN IMMEDIATE").await.unwrap();
            let error = execute_all(&pool, &import_batch("stuck")).await.unwrap_err().to_string();
            assert!(error.contains("database is locked"), "{error}");
            hold.rollback().await.unwrap();
            assert_eq!((count(&pool, "statements").await, count(&pool, "transactions").await), (1, ROWS));
            execute_all(&pool, &import_batch("stuck")).await.unwrap(); // a retry is not a duplicate
            assert_eq!(count(&pool, "statements").await, 2);
        });
    }

    #[test]
    fn a_full_disk_rolls_the_whole_batch_back() {
        run(async {
            let pool = pool("full").await;
            execute_all(&pool, &import_batch("before")).await.unwrap();
            let path = std::env::temp_dir().join(format!("bw-transaction-test-full-{}.db", std::process::id()));
            // SQLite reports a page limit exactly as it reports a full volume (SQLITE_FULL).
            let limited = SqlitePoolOptions::new().max_connections(1).after_connect(|connection, _| Box::pin(async move {
                sqlx::query("PRAGMA max_page_count = 1").execute(connection).await.map(|_| ())
            })).connect_with(SqliteConnectOptions::new().filename(&path)).await.unwrap();
            let mut batch = import_batch("too-big");
            batch.push(statement("INSERT INTO transactions (statement_id, amount_cents, note) VALUES (1, 1, ?)", json!(["x".repeat(200_000)])));
            let error = execute_all(&limited, &batch).await.unwrap_err().to_string();
            assert!(error.contains("full"), "{error}");
            assert_eq!((count(&pool, "statements").await, count(&pool, "transactions").await), (1, ROWS));
            let integrity: String = sqlx::query_scalar("PRAGMA integrity_check").fetch_one(&pool).await.unwrap();
            assert_eq!(integrity, "ok");
        });
    }
}
