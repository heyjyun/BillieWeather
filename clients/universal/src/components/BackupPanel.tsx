import { AsyncButton, InlineFeedback, useInteractionCopy, useOperation } from "./Interaction";
// Backup & restore on the Data page (review P0-5). A backup is one file the person keeps; a restore
// always becomes a NEW database and is verified against the backup before it is listed.
import { useEffect, useState } from "react";
import { useFinance } from "../hooks/useFinance";
import { useI18n } from "../i18n";
import { BackupError, backupFileName, createBackup, isEncryptedBackup, readBackup, restoreInto, serializeBackup } from "../services/backup";
import { listSnapshots, openFile, saveFile } from "../services/platform";

const refusedKey = (owner: string | null) => `billie.snapshots.refused.${owner ?? ""}`;
function refusedSnapshots(owner: string | null): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(refusedKey(owner)) ?? "[]") as unknown;
    return Array.isArray(list) ? list.filter((item): item is string => typeof item === "string") : [];
  } catch { return []; }
}
function refuseSnapshot(owner: string | null, name: string): void {
  try { localStorage.setItem(refusedKey(owner), JSON.stringify([...refusedSnapshots(owner), name].slice(-32))); } catch { /* the list is only shorter until the page is opened again */ }
}

export function BackupPanel() {
  const { m, t } = useI18n();
  const x = m.ledger.backup;
  const { store, databaseName, ownerKey, ownerAliases, claimSlotForRestore, adoptRestored, openSnapshot } = useFinance();
  const [passphrase, setPassphrase] = useState("");
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, setPending] = useState<{ bytes: Uint8Array } | null>(null);
  const [restorePass, setRestorePass] = useState("");
  const copy = useInteractionCopy();
  const op = useOperation();
  const busy = op.active !== null;
  const [snapshots, setSnapshots] = useState<Awaited<ReturnType<typeof listSnapshots>>>([]);
  // Copies are named after slots, not owners: one that turned out to be another account's is not offered again.
  useEffect(() => { Promise.resolve().then(() => listSnapshots()).then((list) => setSnapshots(list.filter((item) => !refusedSnapshots(ownerKey).includes(item.name)))).catch(() => setSnapshots([])); }, [ownerKey]);

  const fail = (error: unknown) => setStatus({ ok: false, text: error instanceof BackupError ? x.errors[error.code] : m.ledger.errors.unknown });

  async function backUp() {
    if (!op.begin("backup")) return;
    try {
      const content = await createBackup(store.sql);
      const rows = Object.values(content.manifest.rows).reduce((sum, n) => sum + n, 0);
      if (await saveFile(backupFileName(databaseName), await serializeBackup(content, passphrase || null), "application/json")) {
        await store.ledger.audit({ action: "backup", subjectType: "book", subjectId: content.book.uuid, summary: `${rows} rows` });
        setStatus({ ok: true, text: t("ledger.backup.created", { rows }) });
      }
    } catch (error) {
      fail(error);
    } finally {
      op.end();
    }
  }

  async function restore(bytes: Uint8Array, pass: string | null) {
    setStatus(null);
    try {
      const content = await readBackup(bytes, pass);
      const slot = await claimSlotForRestore();
      if (!slot) throw new BackupError("verify_failed", "no slot");
      const name = t("ledger.backup.restoredName", { name: content.book.name ?? "BillieWeather" }).slice(0, 60);
      await restoreInto(slot.store.sql, content, { owner: ownerKey, ownerAliases, name });
      await adoptRestored(slot.id);
      setPending(null);
      setRestorePass("");
      setStatus({ ok: true, text: t("ledger.backup.restored", { name }) });
    } catch (error) {
      if (error instanceof BackupError && error.message === "no slot") setStatus({ ok: false, text: x.errors.no_room });
      else fail(error);
    }
  }

  async function choose() {
    if (!op.begin("choose")) return;
    try {
      const file = await openFile(["bwbackup", "json"]);
      if (!file) return;
      if (isEncryptedBackup(file.bytes)) setPending({ bytes: file.bytes });
      else await restore(file.bytes, null);
    } catch (error) { fail(error); }
    finally { op.end(); }
  }

  async function unlockBackup() {
    if (!pending || !op.begin("restore")) return;
    try { await restore(pending.bytes, restorePass); }
    finally { op.end(); }
  }

  return (
    <section className="bw-panel" aria-labelledby="backup-heading">
      <h2 id="backup-heading">{x.title}</h2>
      <p className="bw-caption">{x.intro}</p>
      <label className="bw-field"><span>{x.passphrase}</span><input type="password" autoComplete="new-password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} /><small>{x.passphraseHelp}</small></label>
      <div className="bw-actions">
        <AsyncButton type="button" className="bw-button bw-button-dark" disabled={busy} onClick={backUp} pending={op.active === "backup"} loadingLabel={copy.backup}>{x.create}</AsyncButton>
        <AsyncButton type="button" className="bw-button bw-button-outline" disabled={busy} onClick={choose} pending={op.active === "choose"} loadingLabel={copy.restore}>{x.choose}</AsyncButton>
      </div>
      <p className="bw-caption">{x.restore}: {x.restoreHelp}</p>
      {pending && (
        <form className="bw-cat-form" onSubmit={(e) => { e.preventDefault(); void unlockBackup(); }}>
          <label className="bw-field bw-grow"><span>{x.restorePassphrase}</span><input type="password" value={restorePass} onChange={(e) => setRestorePass(e.target.value)} autoFocus /></label>
          <AsyncButton type="submit" className="bw-button" disabled={busy} pending={op.active === "restore"} loadingLabel={copy.restore}>{x.restore}</AsyncButton>
        </form>
      )}
      {status && <InlineFeedback tone={status.ok ? "success" : "error"}>{status.text}</InlineFeedback>}
      <h3>{x.snapshots}</h3>
      <p className="bw-caption">{x.snapshotsIntro}</p>
      {snapshots.length === 0 ? <p className="bw-muted">{x.noSnapshots}</p> : (
        <ul className="bw-simple-list">
          {snapshots.map((snapshot) => (
            <li key={snapshot.name}>
              <span>{snapshot.database} · v{snapshot.version} · {new Date(snapshot.created * 1000).toLocaleString()} · {Math.ceil(snapshot.size / 1024)} KB</span>{" "}
              <AsyncButton type="button" className="bw-link-button" disabled={busy} pending={op.active === snapshot.name} loadingLabel={copy.restore} onClick={async () => {
                if (!op.begin(snapshot.name)) return;
                try { setStatus((await openSnapshot(snapshot.name)) ? { ok: true, text: x.snapshotRestored } : { ok: false, text: x.errors.no_room }); }
                catch (error) {
                  fail(error);
                  if (error instanceof BackupError && error.code === "other_account") {
                    refuseSnapshot(ownerKey, snapshot.name);
                    setSnapshots((list) => list.filter((item) => item.name !== snapshot.name));
                  }
                }
                finally { op.end(); }
              }}>{x.restoreSnapshot}</AsyncButton>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
