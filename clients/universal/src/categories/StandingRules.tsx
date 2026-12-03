import { useState } from "react";
import type { Choice, Rule, RuleBackend, RuleBook, RuleFields } from "./standingRulesModel";

const messages = {
  en: {
    web: "Standing tag rules",
    cloud: "Website book rules",
    local: "Device book rules",
    tag: "Tag",
    merchant: "Merchant",
    category: "Category",
    account: "Account",
    project: "Project",
    active: "Active",
    paused: "Paused",
    edit: "Edit",
    remove: "Delete",
    save: "Save",
    cancel: "Cancel",
    add: "Add rule",
    confirm: "Already-tagged entries keep their tags. Delete this rule?",
    applied: "Entries tagged",
    undo: "Undo",
    error: "Unable to save or load these rules. Refresh and try again.",
    refresh: "Refresh",
    offline: "Offline copy",
  },
  es: {
    web: "Reglas de etiquetas",
    cloud: "Reglas del sitio web",
    local: "Reglas del dispositivo",
    tag: "Etiqueta",
    merchant: "Comercio",
    category: "Categoría",
    account: "Cuenta",
    project: "Proyecto",
    active: "Activa",
    paused: "En pausa",
    edit: "Editar",
    remove: "Eliminar",
    save: "Guardar",
    cancel: "Cancelar",
    add: "Añadir regla",
    confirm: "Las entradas etiquetadas conservan sus etiquetas. ¿Eliminar la regla?",
    applied: "Entradas etiquetadas",
    undo: "Deshacer",
    error: "No se pudieron cargar o guardar las reglas.",
    refresh: "Actualizar",
    offline: "Copia sin conexión",
  },
  ko: {
    web: "자동 태그 규칙",
    cloud: "웹 장부 규칙",
    local: "기기 장부 규칙",
    tag: "태그",
    merchant: "가맹점",
    category: "분류",
    account: "계좌",
    project: "프로젝트",
    active: "활성",
    paused: "일시 중지",
    edit: "편집",
    remove: "삭제",
    save: "저장",
    cancel: "취소",
    add: "규칙 추가",
    confirm: "기존 거래의 태그는 유지됩니다. 규칙을 삭제할까요?",
    applied: "태그된 거래",
    undo: "실행 취소",
    error: "규칙을 불러오거나 저장할 수 없습니다.",
    refresh: "새로 고침",
    offline: "오프라인 사본",
  },
  "zh-TW": {
    web: "自動標籤規則",
    cloud: "網站帳本規則",
    local: "本機帳本規則",
    tag: "標籤",
    merchant: "商家",
    category: "類別",
    account: "帳戶",
    project: "專案",
    active: "啟用",
    paused: "暫停",
    edit: "編輯",
    remove: "刪除",
    save: "儲存",
    cancel: "取消",
    add: "新增規則",
    confirm: "已標記的交易會保留現有標籤。刪除此規則？",
    applied: "已標記交易數",
    undo: "復原",
    error: "無法載入或儲存規則，請重新整理後再試。",
    refresh: "重新整理",
    offline: "離線副本",
  },
  ja: {
    web: "自動タグルール",
    cloud: "ウェブ帳簿のルール",
    local: "端末の帳簿のルール",
    tag: "タグ",
    merchant: "加盟店",
    category: "カテゴリ",
    account: "口座",
    project: "プロジェクト",
    active: "有効",
    paused: "一時停止",
    edit: "編集",
    remove: "削除",
    save: "保存",
    cancel: "キャンセル",
    add: "ルールを追加",
    confirm: "既存のタグは保持されます。ルールを削除しますか？",
    applied: "タグを付けた件数",
    undo: "元に戻す",
    error: "ルールの読み込みまたは保存ができません。",
    refresh: "更新",
    offline: "オフラインのコピー",
  },
  "zh-CN": {
    web: "自动标签规则",
    cloud: "网站账本规则",
    local: "本机账本规则",
    tag: "标签",
    merchant: "商户",
    category: "分类",
    account: "账户",
    project: "项目",
    active: "启用",
    paused: "暂停",
    edit: "编辑",
    remove: "删除",
    save: "保存",
    cancel: "取消",
    add: "添加规则",
    confirm: "已标记的交易会保留现有标签。删除此规则？",
    applied: "已标记交易数",
    undo: "撤销",
    error: "无法加载或保存规则，请刷新后重试。",
    refresh: "刷新",
    offline: "离线副本",
  },
};
const blank = (): RuleFields => ({
  tag_id: "",
  merchant_key: null,
  category: null,
  bank_account_id: null,
  project_id: null,
  active: true,
});

export function StandingRules({
  backend,
  locale,
  book = "web",
  changed,
  offline,
}: {
  backend: RuleBackend;
  locale: string;
  book?: "web" | "cloud" | "local";
  changed?: () => void;
  offline?: () => Promise<RuleBook | null>;
}) {
  const m =
    messages[locale as keyof typeof messages] || messages[locale.split(/[-_]/)[0] as keyof typeof messages] || messages.en;
  const [data, setData] = useState<RuleBook | null>(null);
  const [cached, setCached] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [revision, setRevision] = useState<string | undefined>();
  const [draft, setDraft] = useState<RuleFields>(blank);
  const [confirm, setConfirm] = useState<string | null>(null);
  const [result, setResult] = useState<{ applied: number; rule_batch_id: string | null } | null>(null);
  async function load() {
    try {
      const fresh = await backend.read();
      setData(fresh);
      setCached(false);
      setError(false);
    } catch {
      const copy = await offline?.().catch(() => null);
      setCached(true);
      setData(copy || null);
      setError(true);
    }
  }
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError(false);
    try {
      await action();
      changed?.();
      await load();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  function edit(rule: Rule) {
    setEditing(rule.id);
    setRevision(rule.revision);
    setDraft({ ...rule });
    setConfirm(null);
  }
  function reset() {
    setEditing(null);
    setRevision(undefined);
    setDraft(blank());
    setConfirm(null);
  }
  const select = (field: "tag_id" | "category" | "bank_account_id" | "project_id", label: string, options: Choice[]) => (
    <label className="bw-field">
      <span>{label}</span>
      <select value={draft[field] || ""} onChange={(e) => setDraft({ ...draft, [field]: e.target.value || null })}>
        <option value="">—</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  );
  return (
    <details
      className="bw-panel"
      onToggle={(e) => {
        if (e.currentTarget.open && !data) void load();
      }}
    >
      <summary>{m[book]}</summary>
      <button type="button" disabled={busy} onClick={() => void load()}>
        {m.refresh}
      </button>
      {error && <p role="alert">{m.error}</p>}
      {cached && data && <p>{m.offline}</p>}
      {data && (
        <>
          <ul>
            {data.tag_rules.map((rule) => (
              <li key={rule.id}>
                <strong>{rule.tag_name}</strong> ·{" "}
                {[rule.merchant_key, rule.category, rule.bank_account_name, rule.project_name].filter(Boolean).join(" · ")} ·{" "}
                {rule.active ? m.active : m.paused}
                <button type="button" disabled={busy || cached} onClick={() => edit(rule)}>
                  {m.edit}
                </button>
                <button
                  type="button"
                  disabled={busy || cached}
                  onClick={() =>
                    void run(async () => {
                      setResult(await backend.save(rule.id, { ...rule, active: !rule.active }, rule.revision));
                    })
                  }
                >
                  {rule.active ? m.paused : m.active}
                </button>
                <button type="button" disabled={busy || cached} onClick={() => setConfirm(rule.id)}>
                  {m.remove}
                </button>
                {confirm === rule.id && (
                  <span role="alert">
                    {m.confirm}{" "}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await backend.remove(rule.id, rule.revision);
                          reset();
                          setResult(null);
                        })
                      }
                    >
                      {m.remove}
                    </button>
                    <button type="button" onClick={() => setConfirm(null)}>
                      {m.cancel}
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          <fieldset disabled={busy || cached}>
            <legend>{editing ? m.edit : m.add}</legend>
            {select("tag_id", m.tag, data.tags)}
            <label className="bw-field">
              <span>{m.merchant}</span>
              <input
                maxLength={100}
                value={draft.merchant_key || ""}
                onChange={(e) => setDraft({ ...draft, merchant_key: e.target.value || null })}
              />
            </label>
            {select(
              "category",
              m.category,
              data.categories.map((name) => ({ id: name, name })),
            )}
            {select("bank_account_id", m.account, data.accounts)}
            {select("project_id", m.project, data.projects)}
            <button
              type="button"
              disabled={
                !draft.tag_id || !(draft.merchant_key?.trim() || draft.category || draft.bank_account_id || draft.project_id)
              }
              onClick={() =>
                void run(async () => {
                  setResult(await backend.save(editing, draft, revision));
                  reset();
                })
              }
            >
              {m.save}
            </button>
            {editing && (
              <button type="button" onClick={reset}>
                {m.cancel}
              </button>
            )}
          </fieldset>
        </>
      )}
      {result && (
        <p role="status">
          {m.applied} · {result.applied}{" "}
          {result.rule_batch_id && (
            <button
              type="button"
              disabled={busy || cached}
              onClick={() =>
                void run(async () => {
                  await backend.undo(result.rule_batch_id!);
                  setResult(null);
                })
              }
            >
              {m.undo}
            </button>
          )}
        </p>
      )}
    </details>
  );
}
