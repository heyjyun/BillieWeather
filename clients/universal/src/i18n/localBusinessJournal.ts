import type { Locale } from "../i18n";
type Copy = { title: string; enable: string; balance: string; entries: string; debit: string; credit: string; deferred: string; reversal: string; empty: string };
export const journalCopy: Record<Locale, Copy> = {
  en:{title:"Business accounting in this file",enable:"Enable accounting in this file",balance:"Trial balance",entries:"Journal",debit:"Debit",credit:"Credit",deferred:"Postings awaiting financial evidence",reversal:"Reversal",empty:"No postings for this period."},
  "zh-CN":{title:"本地账本的商业会计",enable:"为此账本启用会计",balance:"试算平衡表",entries:"会计分录",debit:"借方",credit:"贷方",deferred:"待补充财务凭据的分录",reversal:"冲销",empty:"本期间没有分录。"},
  "zh-TW":{title:"本機帳本的商業會計",enable:"為此帳本啟用會計",balance:"試算表",entries:"會計分錄",debit:"借方",credit:"貸方",deferred:"待補充財務憑據的分錄",reversal:"沖銷",empty:"本期間沒有分錄。"},
  ja:{title:"このファイルの事業会計",enable:"このファイルの会計を有効にする",balance:"試算表",entries:"仕訳帳",debit:"借方",credit:"貸方",deferred:"証憑待ちの仕訳",reversal:"取消仕訳",empty:"この期間の仕訳はありません。"},
  ko:{title:"이 파일의 사업 회계",enable:"이 파일에서 회계 사용",balance:"시산표",entries:"분개장",debit:"차변",credit:"대변",deferred:"금융 증빙 대기 중인 분개",reversal:"역분개",empty:"이 기간의 분개가 없습니다."},
  es:{title:"Contabilidad empresarial de este archivo",enable:"Activar la contabilidad en este archivo",balance:"Balance de comprobación",entries:"Diario",debit:"Debe",credit:"Haber",deferred:"Asientos pendientes de documentación",reversal:"Reversión",empty:"No hay asientos para este período."},
};
