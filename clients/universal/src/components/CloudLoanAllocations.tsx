import { useEffect, useState, type FormEvent } from "react";
import { useAccount } from "../hooks/useAccount";
import { useFinance } from "../hooks/useFinance";
import { useI18n } from "../i18n";
import { localAssetCopy } from "../i18n/localAssetsAndLoans";
import { websiteUrl } from "../services/account";
import { openExternal } from "../services/session";
import {
  remainingCloudPrincipal,
  deliverCloudLoans,
  discardCloudLoan,
  enqueueCloudLoan,
  requeueCloudLoan,
  queuedCloudLoans,
  refreshCloudLoans,
} from "../services/loanAllocationQueue";
import type { CloudPendingLoan } from "../services/cloudLoanAllocations";

const messages = {
  en: [
    "Website loan repayments",
    "Load pending payments",
    "Retry delivery",
    "Fees",
    "Escrow",
    "Confirm actual split",
    "Saved for delivery",
    "Payment changed. Reload and review.",
    "Discard conflicting split",
    "No pending payments were downloaded.",
    "Could not complete this action. Check your connection and amounts.",
    "Website financing",
    "Website fixed assets",
    "The website could not process this split. It is kept here: send it again or discard it.",
    "Send again",
    "Discard split",
  ],
  "zh-CN": [
    "网站贷款还款",
    "加载待分摊还款",
    "重试发送",
    "费用",
    "托管款",
    "确认实际分摊",
    "已保存，等待发送",
    "还款已变更，请重新加载核对。",
    "放弃有冲突的分摊",
    "尚未下载待分摊还款。",
    "未能完成操作，请检查连接和金额。",
    "网站融资工具",
    "网站固定资产",
    "网站暂时无法处理这笔分摊。它已保留在此：可以重新发送或放弃。",
    "重新发送",
    "放弃分摊",
  ],
  "zh-TW": [
    "網站貸款還款",
    "載入待分攤還款",
    "重試傳送",
    "費用",
    "託管款",
    "確認實際分攤",
    "已儲存，等待傳送",
    "還款已變更，請重新載入核對。",
    "捨棄有衝突的分攤",
    "尚未下載待分攤還款。",
    "無法完成操作，請確認連線和金額。",
    "網站融資工具",
    "網站固定資產",
    "網站暫時無法處理這筆分攤。它已保留在此：可以重新傳送或捨棄。",
    "重新傳送",
    "捨棄分攤",
  ],
  ja: [
    "ウェブのローン返済",
    "未配分の返済を読み込む",
    "送信を再試行",
    "手数料",
    "預託金",
    "実際の内訳を確定",
    "送信待ち",
    "返済内容が変わりました。再読込してください。",
    "競合した内訳を破棄",
    "未配分の返済は読み込まれていません。",
    "接続と入力金額を確認してください。",
    "ウェブの融資管理",
    "ウェブの固定資産",
    "ウェブ側でこの内訳を処理できませんでした。ここに保存されています。再送信するか破棄してください。",
    "再送信",
    "内訳を破棄",
  ],
  ko: [
    "웹 대출 상환",
    "미배분 상환 불러오기",
    "전송 재시도",
    "수수료",
    "예치금",
    "실제 배분 확인",
    "전송 대기 중",
    "상환 정보가 변경되었습니다. 다시 불러오세요.",
    "충돌한 배분 삭제",
    "내려받은 미배분 상환이 없습니다.",
    "연결과 입력 금액을 확인하세요.",
    "웹 금융 관리",
    "웹 고정 자산",
    "웹사이트가 이 배분을 처리하지 못했습니다. 여기에 보관되어 있습니다. 다시 보내거나 삭제하세요.",
    "다시 보내기",
    "배분 삭제",
  ],
  es: [
    "Pagos de préstamos de la web",
    "Cargar pagos pendientes",
    "Reintentar envío",
    "Comisiones",
    "Depósito en garantía",
    "Confirmar desglose real",
    "Guardado para envío",
    "El pago ha cambiado. Vuelve a cargarlo.",
    "Descartar desglose en conflicto",
    "No hay pagos pendientes descargados.",
    "Revisa la conexión y los importes.",
    "Financiación web",
    "Activos fijos web",
    "La web no pudo procesar este desglose. Se conserva aquí: vuelve a enviarlo o descártalo.",
    "Enviar de nuevo",
    "Descartar desglose",
  ],
};

export function CloudLoanAllocations() {
  const { store, ownerKey } = useFinance(),
    { getToken, offline, account } = useAccount(),
    { locale } = useI18n();
  const m = messages[locale],
    c = localAssetCopy[locale];
  const owner =
    ownerKey && account?.ownerId && ownerKey === "id:" + account.ownerId
      ? ownerKey
      : null;
  const [data, setData] = useState<Awaited<
    ReturnType<typeof queuedCloudLoans>
  > | null>(null);
  const [principals, setPrincipals] = useState<Record<string, string | null>>(
    {},
  );
  const [error, setError] = useState(false),
    [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!owner) return;
    let active = true;
    const reload = async () => {
      const result = await queuedCloudLoans(store, owner);
      if (active) setData(result);
    };
    const retry = async () => {
      try {
        await reload();
        if (!offline && getToken())
          await deliverCloudLoans(store, owner, getToken);
      } catch {
        if (active) setError(true);
      } finally {
        if (active) await reload().catch(() => setError(true));
      }
    };
    void retry();
    window.addEventListener("online", retry);
    return () => {
      active = false;
      window.removeEventListener("online", retry);
    };
  }, [store, owner, offline, getToken]);
  async function action(work: () => Promise<unknown>) {
    if (!owner || busy) return;
    setBusy(true);
    setError(false);
    try {
      await work();
    } catch {
      setError(true);
    } finally {
      try {
        setData(await queuedCloudLoans(store, owner));
      } catch {
        setError(true);
      }
      setBusy(false);
    }
  }
  function submit(e: FormEvent<HTMLFormElement>, card: CloudPendingLoan) {
    e.preventDefault();
    if (!owner) return;
    const f = new FormData(e.currentTarget);
    void action(async () => {
      await enqueueCloudLoan(
        store,
        owner,
        card,
        String(f.get("interest") ?? "").trim(),
        String(f.get("fees") ?? "").trim(),
        String(f.get("escrow") ?? "").trim(),
      );
      if (!offline && getToken())
        await deliverCloudLoans(store, owner, getToken);
    });
  }
  const queued = new Set(data?.queue.map((x) => x.card.event_id));
  return (
    <details>
      <summary>{m[0]}</summary>
      <button
        type="button"
        onClick={() => openExternal(websiteUrl("/app/financing", locale))}
      >
        {m[11]} ↗
      </button>
      <button
        type="button"
        onClick={() => openExternal(websiteUrl("/app/fixed-assets", locale))}
      >
        {m[12]} ↗
      </button>
      {owner && (
        <>
          <button
            type="button"
            disabled={busy || offline}
            onClick={() =>
              void action(() => {
                const token = getToken();
                if (!token) throw new Error("sign_in");
                return refreshCloudLoans(store, owner, token);
              })
            }
          >
            {m[1]}
          </button>
          {error && <p role="alert">{m[10]}</p>}
          {data && !data.cards.length && !data.queue.length && <p>{m[9]}</p>}
          {data?.queue.map(({ card, command, state }) => (
            <div key={card.event_id}>
              <p>
                {card.day} · {card.loan} · {card.payment} {card.currency} ·{" "}
                {state === "conflict" ? m[7] : state === "held" ? m[13] : m[6]}
              </p>
              <small>
                {c.interest}: {command.interest} · {m[3]}: {command.fees ?? "0"}{" "}
                · {m[4]}: {command.escrow ?? "0"}
              </small>
              {state === "held" && (
                <button
                  type="button"
                  disabled={busy || offline}
                  onClick={() =>
                    void action(async () => {
                      await requeueCloudLoan(store, owner, card.event_id, command.client_key);
                      await deliverCloudLoans(store, owner, getToken, { force: true });
                    })
                  }
                >
                  {m[14]}
                </button>
              )}
              {state !== "queued" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void action(() =>
                      discardCloudLoan(
                        store,
                        owner,
                        card.event_id,
                        command.client_key,
                      ),
                    )
                  }
                >
                  {state === "held" ? m[15] : m[8]}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busy || offline}
                  onClick={() =>
                    void action(() => deliverCloudLoans(store, owner, getToken, { force: true }))
                  }
                >
                  {m[2]}
                </button>
              )}
            </div>
          ))}
          {data?.cards
            .filter((card) => !queued.has(card.event_id))
            .map((card) => (
              <form
                key={card.revision}
                onSubmit={(e) => submit(e, card)}
                onChange={(e) => {
                  const form = new FormData(e.currentTarget);
                  const amount = remainingCloudPrincipal(
                    card,
                    String(form.get("interest") || ""),
                    String(form.get("fees") || ""),
                    String(form.get("escrow") || ""),
                  );
                  setPrincipals((old) => ({ ...old, [card.revision]: amount }));
                }}
              >
                <p>
                  {card.day} · {card.payer} → {card.loan} · {card.payment}{" "}
                  {card.currency}
                </p>
                <label>
                  {c.interest}
                  <input name="interest" inputMode="decimal" required />
                </label>
                <label>
                  {m[3]}
                  <input name="fees" inputMode="decimal" />
                </label>
                <label>
                  {m[4]}
                  <input name="escrow" inputMode="decimal" />
                </label>
                <p>
                  {c.principal}:{" "}
                  <output>
                    {principals[card.revision] ?? "—"} {card.currency}
                  </output>
                </p>
                <button
                  type="submit"
                  disabled={busy || principals[card.revision] == null}
                >
                  {m[5]}
                </button>
              </form>
            ))}
        </>
      )}
    </details>
  );
}
