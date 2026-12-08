import { INFLOW_PARTS, KNOWN_PARTS, OUTFLOW_PARTS } from "../terms";

// Word lists used as independent witnesses, never as the only ground for a value.
//
// A word list is the most fragile kind of evidence this reader has (H1's held-out run: document type 76 % on unseen
// wording). So the rule for every list here: a match can confirm or contradict what structure and arithmetic say;
// the absence of a match proves nothing and is reported as absent evidence, not as agreement.

// `\b` knows ASCII letters only ("überweisung" would have no boundary before it), so word edges are written as "no letter here".
const any = (parts: readonly string[], flags = "iu") => new RegExp(parts.join("|").replace(/\\b\(/g, "(?<!\\p{L})(").replace(/\)\\b/g, ")(?!\\p{L})"), flags);

/** Descriptions that say money arrived on the account. */
export const INFLOW = any([
  "\\b(salary|payroll|wages?|refund|reimbursement|interest (paid|earned|credit)|credit interest|deposit|cashback|dividend|incoming|money received|payment received|standing order from|transfer from)\\b",
  "\\b(gehalt|lohn|gutschrift|erstattung|rückerstattung|habenzinsen|zinsgutschrift|einzahlung|eingang|dauerauftrag von|überweisung von)\\b",
  "\\b(salaire|remboursement|virement reçu|intérêts créditeurs|versement|dépôt)\\b",
  "\\b(nómina|nomina|reembolso|devolución|ingreso|transferencia de|intereses a favor)\\b",
  "\\b(stipendio|rimborso|accredito|bonifico da|versamento|interessi attivi)\\b",
  "\\b(salaris|terugbetaling|bijschrijving|storting|rente ontvangen|overboeking van)\\b",
  "\\b(salário|vencimento|reembolso|depósito|juros credores|transferência de)\\b",
  "工资|薪资|退款|利息收入|结息|存入|转入|薪資|結息|轉入|給与|給料|返金|振込入金|受取利息|급여|환불|이자입금",
  ...INFLOW_PARTS,
]);

/**
 * Descriptions that say money left the account.
 *
 * Words that name how a payment was collected (direct debit, Lastschrift, prélèvement, domiciliación) are left out: on a
 * card statement the same word describes the payment that reduces the amount owed, so it does not say which way money moved.
 * So is "abono", which is a credit on a Spanish bank statement and a season ticket in a purchase description.
 */
export const OUTFLOW = any([
  "\\b(purchase|withdrawal|cash machine|atm|card payment|fee|charge|subscription|standing order to|transfer to|bill payment|annual (card )?fee|interest (charged|on purchases))\\b",
  "\\b(abhebung|geldautomat|kartenzahlung|gebühr|entgelt|überweisung an|dauerauftrag an|abbuchung|sollzinsen)\\b",
  "\\b(retrait|paiement (par )?carte|frais|virement (émis|vers)|cotisation|agios)\\b",
  "\\b(retirada|cajero|compra|comisión|transferencia a)\\b",
  "\\b(prelievo|bancomat|pagamento (pos|carta)|commissione|bonifico a|canone)\\b",
  "\\b(geldopname|pinbetaling|afschrijving|kosten|overboeking naar)\\b",
  "\\b(levantamento|multibanco|comissão|transferência para)\\b",
  "消费|取现|手续费|转出|扣款|年费|消費|提款|手續費|轉出|出金|手数料|引落|年会費|출금|수수료",
  ...OUTFLOW_PARTS,
]);

/** A document that gives money back. */
export const CREDIT_NOTE = any([
  "\\b(credit note|credit memo|refund receipt|refund|return receipt)\\b", "\\b(gutschrift|stornorechnung|rechnungskorrektur|erstattung)\\b", "\\b(avoir|note de crédit|remboursement)\\b",
  "\\b(factura rectificativa|nota de crédito|abono|devolución)\\b", "\\b(nota di credito|storno|rimborso)\\b", "\\b(creditnota|creditfactuur|terugbetaling)\\b",
  "\\b(nota de crédito|reembolso)\\b", "红字发票|退货|退款单|紅字發票|返金|返品|赤伝|환불|취소 영수증",
]);

/**
 * Labels of an amount printed beside a total that is not the total: what remains to pay after a deposit, what was
 * prepaid, what is carried. Where one of these stands on the page with a different value, "the total" is a choice.
 */
export const OTHER_PAYABLE = any([
  "\\b(balance (due|to pay|outstanding)|amount (due|outstanding|to pay)|deposit( paid)?|prepayment|prepaid|advance( payment)?|paid on account|less (deposit|payments?)|previous balance|carried (forward|over)|now due|remaining)\\b",
  "\\b(restbetrag|anzahlung|vorauszahlung|bereits (gezahlt|bezahlt)|offener betrag|noch zu zahlen|zahlbetrag)\\b",
  "\\b(solde (dû|à payer|restant)|acompte|déjà (payé|versé)|reste à payer)\\b", "\\b(saldo (pendiente|a pagar)|anticipo|pago a cuenta|resto a pagar|entregado a cuenta)\\b",
  "\\b(saldo (da pagare|dovuto)|acconto|caparra|già pagato|residuo)\\b", "\\b(openstaand|aanbetaling|voorschot|reeds betaald|nog te betalen|restbedrag)\\b",
  "\\b(saldo (a pagar|em dívida)|adiantamento|sinal|já pago|valor em falta)\\b", "预付|定金|订金|已付|应付余额|尚欠|預付|訂金|已付|尚欠|前受金|内金|お預り金|残金|お支払残高|선급금|계약금|기납부|잔액",
]);

/**
 * Wording of documents that look financial and are not a statement of account, a receipt or an invoice. A statement-like
 * table on such a page is something else (a schedule, a portfolio, a pay calculation), and its rows are not transactions.
 */
export const UNSUPPORTED_KINDS: ReadonlyArray<{ kind: string; pattern: RegExp; min: number }> = [
  { kind: "payslip", min: 2, pattern: any(["\\b(payslip|pay ?stub|pay statement|gross pay|net pay|ytd|employee (no|id|number)|tax code|national insurance|pay period)\\b", "\\b(lohnabrechnung|gehaltsabrechnung|bruttolohn|nettolohn|steuerklasse|sozialversicherung|personalnummer)\\b", "\\b(bulletin de (paie|salaire)|salaire brut|net à payer|cotisations salariales)\\b", "\\b(nómina del trabajador|recibo de salarios|salario bruto|líquido a percibir|busta paga|retribuzione lorda|netto in busta|loonstrook|brutoloon|nettoloon|recibo de vencimento|salário bruto|salário líquido)\\b", "工资条|应发工资|实发工资|薪資單|應發|實發|給与明細|総支給額|差引支給額|급여명세서|지급총액|실지급액"]) },
  { kind: "securities", min: 2, pattern: any(["\\b(isin|cusip|wkn|ticker|shares?|trade date|settlement date|contract note|trade confirmation|portfolio|holdings?|market value|nominal|dividend per share|brokerage|execution venue)\\b", "\\b(wertpapier(abrechnung)?|kurswert|depot|ausführungsplatz|orderart)\\b", "\\b(avis d'opéré|portefeuille|valeur boursière)\\b", "证券|持仓|成交|股数|證券|持倉|成交|股數|約定|銘柄|株数|체결|종목"]) },
  { kind: "utility_bill", min: 2, pattern: any(["\\b(kwh|m³|meter (reading|number|no)|previous reading|current reading|consumption|standing charge|unit rate|tariff|supply (address|number)|mprn|mpan)\\b", "\\b(zählerstand|zählernummer|verbrauch|arbeitspreis|grundpreis|abschlag)\\b", "\\b(relevé de compteur|index (ancien|nouveau)|consommation)\\b", "\\b(lectura (anterior|actual)|consumo|potencia contratada|lettura|consumi|meterstand|verbruik|leitura|consumo)\\b", "\\b(zużycie|licznik\\w*|odczyt\\w*|okres rozliczeniowy|tüketim\\w*|sayaç\\w*|endeks\\w*|förbrukning|mätarställning|mätare|forbrug|målerstand|forbruk|kulutus|mittarilukema|spotřeba|stav měřidla|fogyasztás|mérőállás)\\b", "用电量|抄表|上期读数|本期读数|用電度數|抄表|検針|使用量|ご使用量|검침|사용량"]) },
  { kind: "loan_schedule", min: 2, pattern: any(["\\b(amorti[sz]ation|repayment schedule|principal|interest portion|remaining (balance|principal)|instal?ment (no|number)|outstanding principal|payment schedule|apr)\\b", "\\b(tilgungsplan|tilgung|zinsanteil|restschuld|annuität)\\b", "\\b(tableau d'amortissement|capital (restant|amorti)|échéancier)\\b", "\\b(cuadro de amortización|capital pendiente|piano di ammortamento|quota capitale|quota interessi|debito residuo|aflossingsschema|aflossing|restschuld|plano de amortização|capital em dívida)\\b", "还款计划|剩余本金|還款計劃|剩餘本金|返済予定表|元金|상환 스케줄|원금"]) },
  { kind: "tax_notice", min: 2, pattern: any(["\\b(tax (assessment|return|notice|year|liability|payable|refundable)|taxable income|assessment (notice|number)|notice of assessment|self assessment|allowances?|tax (office|authority|id|reference))\\b", "\\b(steuerbescheid|einkommensteuer|zu versteuerndes einkommen|festgesetzte steuer|finanzamt|steuernummer)\\b", "\\b(avis d'impôt|revenu imposable|impôt sur le revenu|numéro fiscal)\\b", "\\b(declaración de la renta|base imponible general|cuota (íntegra|líquida)|agencia tributaria|dichiarazione dei redditi|reddito imponibile|imposta netta|aanslag|belastbaar inkomen|nota de liquidação|rendimento coletável)\\b", "纳税|应纳税所得额|税务局|納稅|應納稅|納税通知|課税所得|税務署|납세|과세표준"]) },
  { kind: "insurance_schedule", min: 2, pattern: any(["\\b(policy (number|no|holder|schedule)|premium (schedule|due|instal?ment)|sum insured|insured (person|vehicle|property)|cover(age)? (period|type)|excess|deductible|renewal (date|notice))\\b", "\\b(versicherungsschein|versicherungsnummer|beitragsrechnung|versicherungssumme|selbstbeteiligung)\\b", "\\b(police d'assurance|prime (annuelle|d'assurance)|capital assuré|franchise)\\b", "\\b(póliza|prima (anual|de seguro)|capital asegurado|polizza|premio (annuo|assicurativo)|polisnummer|verzekerd bedrag|apólice|prémio)\\b", "保单|保费|保险金额|保單|保費|保險金額|証券番号|保険料|保険金額|증권번호|보험료|보험가입금액"]) },
];

/** Financial terms this reader knows in any role. A document with text and none of them is in a vocabulary never validated. */
export const KNOWN_TERMS = any([
  "\\b(date|amount|balance|total|debit|credit|description|statement|account|invoice|receipt|tax|vat|subtotal|payment|opening|closing|currency|paid|due)\\b",
  "\\b(datum|betrag|saldo|summe|gesamt|soll|haben|konto|rechnung|beleg|mwst|ust|zahlung|währung|buchung|valuta|kontoauszug)\\b",
  "\\b(montant|solde|débit|crédit|compte|facture|reçu|tva|paiement|relevé|libellé|devise)\\b", "\\b(fecha|importe|saldo|cargo|abono|cuenta|factura|recibo|iva|pago|extracto|moneda|concepto)\\b",
  "\\b(data|importo|saldo|dare|avere|conto|fattura|ricevuta|iva|pagamento|estratto|valuta|causale|totale)\\b", "\\b(bedrag|saldo|af|bij|rekening|factuur|bon|btw|betaling|afschrift|omschrijving|totaal)\\b",
  "\\b(valor|saldo|débito|crédito|conta|fatura|recibo|iva|pagamento|extrato|moeda|descrição)\\b",
  "日期|金额|余额|合计|借方|贷方|摘要|账单|发票|税|金額|餘額|合計|摘要|帳單|發票|日付|残高|お取引|明細|領収|消費税|ご利用|날짜|금액|잔액|합계|거래|영수증|부가세|입금|출금",
  ...KNOWN_PARTS,
]);

/**
 * Scripts this reader was validated on. Text mostly in another script is outside what any test here covers.
 * H4 added vocabulary for Cyrillic, Greek, Thai, Devanagari, Arabic and Hebrew (docintel/terms.ts), so such documents
 * are now read; they are deliberately NOT added here. That vocabulary was not checked by a native reader and was
 * exercised only on hand-built synthetic pages, which is not grounds for verifying a value without a person.
 */
export const VALIDATED_SCRIPT = /[\p{Script=Latin}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
export const LETTER = /\p{L}/u;
