import type { Locale } from "../i18n";

const en = {
  title: "Fixed assets and financing in this file",
  add: "Add asset",
  edit: "Edit asset",
  save: "Save",
  cancel: "Cancel",
  name: "Asset name",
  category: "Category",
  use: "Use",
  currency: "Currency",
  owned: "Ownership (%)",
  financing: "Financing",
  acquired: "Acquisition date",
  purchase: "Purchase price",
  costs: "Acquisition costs",
  include: "Include market value in net worth",
  market: "Market value · your share",
  debt: "Allocated debt",
  equity: "Equity",
  unknown: "Unknown",
  valuation: "Add valuation",
  day: "Date",
  value: "Value",
  basis: "Evidence",
  link: "Link a loan",
  allocation: "Debt allocation (%)",
  unlink: "Unlink",
  dispose: "Record disposal",
  proceeds: "Proceeds",
  expenses: "Disposal costs",
  method: "Method",
  disposed: "Disposed",
  loan: "Loan account",
  terms: "Loan terms",
  effective: "Effective date",
  principal: "Contract principal",
  apr: "Nominal annual interest (%)",
  freq: "Payment frequency",
  periods: "Number of payments",
  first: "First payment",
  payment: "Contract payment (optional)",
  estimate: "Estimated repayment schedule",
  interest: "Interest",
  paidPrincipal: "Principal",
  balance: "Remaining principal",
  actual: "Ledger balance owed",
  due: "Payment",
  note: "Evidence note",
  error: "Check the entered values and reload if the record has changed.",
  history: "Valuation history",
  termHistory: "Term history",
  empty: "No fixed assets in this file.",
  emptyLoans: "Add a loan account to record lender terms.",
  costBasis: "Acquisition cost",
  reason: "Reason",
  receipt: "Cash payments and allocations are recorded in the ledger.",
  reload: "Reload",
};
const keys = Object.keys(en) as (keyof typeof en)[];
function words(values: string): typeof en {
  const labels = values.split("|");
  if (labels.length !== keys.length) throw new Error("asset_translation_count");
  return Object.fromEntries(
    keys.map((key, i) => [key, labels[i]]),
  ) as typeof en;
}
export const localAssetCopy: Record<Locale, typeof en> = {
  en,
  "zh-CN": words(
    "本地固定资产与融资|添加资产|编辑资产|保存|取消|资产名称|类别|用途|币种|所有权（%）|融资状态|购置日期|购买价格|购置费用|将市场价值计入净资产|所持份额的市场价值|分摊债务|资产权益|未知|添加估值|日期|价值|估值依据|关联贷款|债务分摊（%）|解除关联|登记处置|处置收入|处置费用|处置方式|已处置|贷款账户|贷款条款|生效日期|合同本金|名义年利率（%）|还款频率|还款期数|首次付款日期|合同还款额（可选）|预计还款计划|利息|本金|剩余本金|账本欠款余额|还款额|依据说明|请检查输入；记录如有变更，请重新加载。|历史估值|历史条款|此账本尚无固定资产。|添加贷款账户后可记录贷款条款。|购置成本|原因|实际还款及分摊记录在账本中。|重新加载",
  ),
  "zh-TW": words(
    "本機固定資產與融資|新增資產|編輯資產|儲存|取消|資產名稱|類別|用途|幣別|所有權（%）|融資狀態|購置日期|購買價格|購置費用|將市值計入淨資產|持有份額市值|分攤債務|資產權益|未知|新增估值|日期|價值|估值依據|連結貸款|債務分攤（%）|解除連結|登記處分|處分收入|處分費用|處分方式|已處分|貸款帳戶|貸款條款|生效日期|契約本金|名目年利率（%）|還款頻率|還款期數|首次付款日期|契約還款額（選填）|預估還款計畫|利息|本金|剩餘本金|帳本欠款餘額|還款額|依據說明|請檢查輸入；紀錄如有變動，請重新載入。|估值紀錄|條款紀錄|此帳本尚無固定資產。|新增貸款帳戶後可記錄貸款條款。|購置成本|原因|實際還款與分攤記錄於帳本。|重新載入",
  ),
  es: words(
    "Activos fijos y financiación de este archivo|Añadir activo|Editar activo|Guardar|Cancelar|Nombre|Categoría|Uso|Moneda|Participación (%)|Financiación|Adquisición|Precio de compra|Gastos de adquisición|Incluir valor de mercado en el patrimonio|Valor de mi participación|Deuda asignada|Patrimonio|Desconocido|Añadir valoración|Fecha|Valor|Evidencia|Vincular préstamo|Parte de la deuda (%)|Desvincular|Registrar baja|Importe recibido|Gastos de baja|Método|Dado de baja|Préstamo|Condiciones|Vigencia|Capital contractual|Tipo nominal anual (%)|Frecuencia|Número de cuotas|Primera cuota|Cuota contractual (opcional)|Calendario estimado|Intereses|Capital|Capital pendiente|Saldo adeudado en el libro|Cuota|Nota de evidencia|Comprueba los valores y recarga si el registro cambió.|Historial de valoraciones|Historial de condiciones|Sin activos fijos en este archivo.|Añade una cuenta de préstamo para guardar sus condiciones.|Coste de adquisición|Motivo|Los pagos y su distribución se registran en el libro.|Recargar",
  ),
  ja: words(
    "このファイルの固定資産と融資|資産を追加|資産を編集|保存|キャンセル|資産名|分類|用途|通貨|所有割合（%）|融資状況|取得日|購入価格|取得費用|時価を純資産に含める|持分の時価|配賦債務|持分純額|不明|評価を追加|日付|価額|評価根拠|ローンを関連付け|債務割合（%）|解除|処分を記録|処分収入|処分費用|処分方法|処分済み|ローン口座|ローン条件|適用日|契約元本|名目年利（%）|返済頻度|返済回数|初回返済日|契約返済額（任意）|返済予定表|利息|元本|残存元本|帳簿の債務残高|返済額|根拠メモ|入力を確認し、記録が変わった場合は再読込してください。|評価履歴|条件履歴|このファイルに固定資産はありません。|ローン口座を追加して条件を記録します。|取得原価|理由|実際の返済と配賦は帳簿に記録します。|再読込",
  ),
  ko: words(
    "이 파일의 고정 자산 및 금융|자산 추가|자산 편집|저장|취소|자산 이름|분류|용도|통화|소유 지분 (%)|조달 방식|취득일|매입가|취득 비용|시가를 순자산에 포함|보유 지분 시가|배분된 부채|자산 지분|알 수 없음|평가 추가|날짜|가치|평가 근거|대출 연결|부채 배분 (%)|연결 해제|처분 기록|처분 수익|처분 비용|처분 방식|처분됨|대출 계좌|대출 조건|적용일|계약 원금|명목 연이율 (%)|상환 빈도|상환 횟수|첫 상환일|계약 상환액 (선택)|예상 상환 일정|이자|원금|잔여 원금|장부 채무 잔액|상환액|근거 메모|입력값을 확인하고 기록이 변경된 경우 다시 불러오세요.|평가 이력|조건 이력|이 파일에 고정 자산이 없습니다.|대출 계좌를 추가하면 조건을 기록할 수 있습니다.|취득 원가|사유|실제 상환과 배분은 장부에 기록됩니다.|다시 불러오기",
  ),
};
const optionIds = [
  "real_estate",
  "vehicle",
  "equipment",
  "precious_metals",
  "other",
  "unspecified",
  "personal",
  "investment",
  "business",
  "mixed",
  "fully_owned",
  "financed",
  "owner_estimate",
  "professional_appraisal",
  "completed_sale",
  "sale",
  "trade_in",
  "donation",
  "retirement",
  "write_off",
  "weekly",
  "biweekly",
  "semimonthly",
  "monthly",
  "quarterly",
  "annually",
] as const;
const choices: Record<Locale, string> = {
  en: "Real estate|Vehicle|Equipment|Precious metals|Other|Unspecified|Personal|Investment|Business|Mixed use|Fully owned|Financed|Owner estimate|Professional appraisal|Completed sale|Sale|Trade-in|Donation|Retirement|Write-off|Weekly|Every two weeks|Twice monthly|Monthly|Quarterly|Annually",
  "zh-CN":
    "不动产|车辆|设备|贵金属|其他|未指定|个人|投资|商业|混合用途|无负债|已融资|个人估价|专业评估|成交记录|出售|置换|捐赠|报废|核销|每周|每两周|每月两次|每月|每季度|每年",
  "zh-TW":
    "不動產|車輛|設備|貴金屬|其他|未指定|個人|投資|商業|混合用途|無負債|已融資|個人估價|專業鑑價|成交紀錄|出售|折抵|捐贈|除役|沖銷|每週|每兩週|每月兩次|每月|每季|每年",
  es: "Inmueble|Vehículo|Equipo|Metales preciosos|Otro|Sin especificar|Personal|Inversión|Empresa|Uso mixto|Sin deuda|Financiado|Estimación propia|Tasación profesional|Venta cerrada|Venta|Permuta|Donación|Retirada|Baja|Semanal|Cada dos semanas|Quincenal|Mensual|Trimestral|Anual",
  ja: "不動産|車両|設備|貴金属|その他|未指定|個人|投資|事業|混合|無借入|融資あり|自己評価|専門家の鑑定|成約価格|売却|下取り|寄付|廃棄|償却|毎週|隔週|月2回|毎月|四半期|毎年",
  ko: "부동산|차량|장비|귀금속|기타|미지정|개인|투자|사업|혼합|부채 없음|융자 있음|소유자 추정|전문 감정|거래 완료|매각|보상 판매|기부|폐기|상각|매주|격주|매월 두 번|매월|분기별|매년",
};
export function assetOption(locale: Locale, key: string) {
  const i = optionIds.indexOf(key as (typeof optionIds)[number]);
  return i < 0 ? key : choices[locale].split("|")[i];
}
