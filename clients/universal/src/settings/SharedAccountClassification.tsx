import { useEffect, useState } from "react";
import { useAccount } from "../hooks/useAccount";
import { useFinance } from "../hooks/useFinance";
import { useI18n } from "../i18n";
import { classificationKinds, type ClassificationKind, type SharedChange, type SharedRow } from "../services/cloudAccountClassification";
import { readClassificationCache, synchronizeClassification, type SharedCache } from "../services/accountClassificationCache";
import { copySharedAccountLabel } from "../services/copySharedAccountLabel";
import { randomId } from "../services/ids";

export const classificationCopy = {
  en: ["Shared website book", "Refresh", "Waiting to sync", "Changed on another device. Review the latest version before editing.", "Discard pending change", "Parent category", "Top level", "Hide", "Show", "Use in this private book"],
  "zh-CN": ["共享网站账本", "刷新", "等待同步", "其他设备已修改。请查看最新版本后再编辑。", "放弃待同步更改", "上级分类", "顶级", "隐藏", "显示", "在此私人账本中使用"],
  "zh-TW": ["共享網站帳本", "重新整理", "等待同步", "其他裝置已修改。請查看最新版本後再編輯。", "放棄待同步變更", "上層分類", "頂層", "隱藏", "顯示", "在此私人帳簿中使用"],
  es: ["Libro web compartido", "Actualizar", "Pendiente de sincronizar", "Otro dispositivo hizo cambios. Revisa la versión actual antes de editar.", "Descartar cambio pendiente", "Categoría superior", "Nivel superior", "Ocultar", "Mostrar", "Usar en este libro privado"],
  ja: ["共有ウェブ帳簿", "更新", "同期待ち", "別の端末で変更されました。最新版を確認してから編集してください。", "保留中の変更を破棄", "親カテゴリ", "最上位", "非表示", "表示", "このプライベート帳簿で使用"],
  ko: ["공유 웹 장부", "새로 고침", "동기화 대기 중", "다른 기기에서 변경했습니다. 편집하기 전에 최신 버전을 확인하세요.", "대기 중인 변경 취소", "상위 카테고리", "최상위", "숨기기", "표시", "이 개인 장부에서 사용"],
};

function useBookIdentity() {
  const { store, activeDatabaseId, ownerKey } = useFinance();
  const { account, getToken, offline } = useAccount();
  const owner = account?.ownerId && ownerKey === "id:" + account.ownerId ? ownerKey : null;
  return { store, activeDatabaseId, owner, token: owner && !offline ? getToken() : null };
}

/** A previously submitted website edit may resume after reconnect even when Settings is closed. */
export function SharedClassificationReconnect() {
  const { store, owner, token } = useBookIdentity();
  useEffect(() => {
    if (!owner || !token) return;
    let live = true;
    const flush = async () => {
      for (const kind of classificationKinds) {
        if (!live) return;
        await synchronizeClassification(store, owner, kind, token, { pendingOnly: true }).catch(() => undefined);
      }
    };
    void flush();
    window.addEventListener("online", flush);
    return () => { live = false; window.removeEventListener("online", flush); };
  }, [store, owner, token]);
  return null;
}

export function SharedAccountClassification({ kind, onCopied }: { kind: ClassificationKind; onCopied: () => Promise<void> }) {
  const identity = useBookIdentity();
  const { locale } = useI18n();
  const [open, setOpen] = useState(false);
  if (!identity.owner) return null;
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{classificationCopy[locale][0]}</summary>
    {open && <Editor key={identity.activeDatabaseId + identity.owner + kind} kind={kind} onCopied={onCopied} store={identity.store} owner={identity.owner} token={identity.token} />}
  </details>;
}

function Editor({ kind, store, owner, token, onCopied }: { onCopied: () => Promise<void>; kind: ClassificationKind; store: ReturnType<typeof useFinance>["store"]; owner: string; token: string | null }) {
  const { m, locale } = useI18n();
  const [copied, setCopied] = useState(false);
  const [cache, setCache] = useState<SharedCache>({ rows: [] });
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState("");
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const [targetRevision, setTargetRevision] = useState<string>();
  const c = classificationCopy[locale], x = m.settings.classification;
  async function sync(change?: SharedChange, discard = false) {
    if (busy) return;
    setBusy(true);
    setError(false);
    try {
      setCache(await synchronizeClassification(store, owner, kind, token, { change, discard }));
      if (change) { setName(""); setTarget(""); setSelected(""); }
    } catch {
      setError(true);
      setCache(await readClassificationCache(store, owner, kind));
    } finally { setBusy(false); }
  }
  useEffect(() => {
    let live = true;
    const read = async () => {
      try {
        const local = await readClassificationCache(store, owner, kind);
        if (live) setCache(local);
        const latest = await synchronizeClassification(store, owner, kind, token);
        if (live) { setCache(latest); setError(false); }
      } catch { if (live) setError(true); }
    };
    void read();
    window.addEventListener("focus", read);
    window.addEventListener("online", read);
    return () => { live = false; window.removeEventListener("focus", read); window.removeEventListener("online", read); };
  }, [kind, owner, store, token]);
  const [reviewed, setReviewed] = useState<SharedRow | null>(null);
  const select = (id: string) => {
    const row = cache.rows.find(item => String(item.id) === id);
    setCopied(false); setSelected(id); setReviewed(row ?? null); setName(row?.name ?? ""); setTarget(row?.parent_id ? String(row.parent_id) : "");
    setTargetRevision(cache.rows.find(parent => parent.id === row?.parent_id)?.revision);
  };
  const update = reviewed && selected ? { id: reviewed.id, revision: reviewed.revision } : null;
  const category = kind === "account_categories";
  const title = category ? x.categoriesTitle : kind === "user_institutions" ? x.institutionsTitle : x.tagsTitle;
  return <div className="bw-panel">
    <button type="button" className="bw-link-button" disabled={busy} onClick={() => void sync()}>{c[1]}</button>
    {copied && <p role="status">{m.ledger.common.saved}</p>}
    {error && <p role="alert">{m.ledger.errors.unknown}</p>}
    {cache.pending && <p role="status">{cache.conflict ? c[3] : c[2]} · {("name" in cache.pending && cache.pending.name) || cache.rows.find(r => "id" in cache.pending! && r.id === cache.pending.id)?.name}
      {" "}<button type="button" disabled={busy} onClick={() => void sync(undefined, true)}>{c[4]}</button></p>}
    <fieldset disabled={busy || Boolean(cache.pending)}>
      <legend>{title}</legend>
      <label>{title}<select value={selected} onChange={event => select(event.target.value)}>
        <option value="">{m.ledger.common.add}</option>
        {cache.rows.map(row => <option key={row.id} value={row.id}>{row.parent_id ? "↳ " : ""}{row.name}{row.hidden ? " · " + c[7] : ""}</option>)}
      </select></label>
      <label>{m.ledger.accounts.name}<input value={name} maxLength={kind === "user_institutions" ? 100 : 60} onChange={event => setName(event.target.value)} /></label>
      {category || update ? <label>{category ? c[5] : x.mergeInto}<select value={target} onChange={event => { setTarget(event.target.value); setTargetRevision(cache.rows.find(item => String(item.id) === event.target.value)?.revision); }}>
        <option value="">{category ? c[6] : "—"}</option>
        {cache.rows.filter(row => row.id !== update?.id && (!category || !row.parent_id)).map(row => <option key={row.id} value={row.id}>{row.name}</option>)}
      </select></label> : null}
      <div className="bw-row-actions">
        <button type="button" disabled={!name.trim()} onClick={() => void sync(update ? { action: "rename", ...update, name: name.trim() } : { action: "create", uuid: randomId(), name: name.trim(), ...(category ? { parent_id: Number(target) || null } : {}) })}>{update ? x.rename : m.ledger.common.add}</button>
        {reviewed && <button type="button" onClick={async () => {
          setBusy(true); setError(false); setCopied(false);
          try { await copySharedAccountLabel(store, kind, reviewed, cache.rows); await onCopied(); setCopied(true); }
          catch { setError(true); } finally { setBusy(false); }
        }}>{c[9]}</button>}
        {update && <button type="button" className="bw-danger" onClick={() => void sync({ action: "remove", ...update })}>{x.remove}</button>}
        {update && category && <button type="button" onClick={() => void sync({ action: "hidden", ...update, hidden: !reviewed?.hidden })}>{reviewed?.hidden ? c[8] : c[7]}</button>}
        {update && (category || target) && <button type="button" onClick={() => void sync({ action: category ? "move" : "merge", ...update, target: Number(target) || null, target_revision: targetRevision })}>{category ? c[5] : x.mergeInto}</button>}
        {category && <button type="button" onClick={() => void sync({ action: "defaults" })}>{x.restoreDefaults}</button>}
      </div>
    </fieldset>
  </div>;
}
