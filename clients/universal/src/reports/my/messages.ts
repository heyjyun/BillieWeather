// My Reports strings in the six app locales (en, es, ja, ko, zh-CN, zh-TW). Every locale has every key.
import { builderLocale, fill } from "../builder/messages";

export interface MyReportsMessages {
  title: string; search: string; searchPlaceholder: string; show: string; all: string; reports: string; templates: string; drafts: string;
  savedSection: string; snapshotsSection: string; exportsSection: string; live: string; snapshot: string; template: string; draft: string;
  updated: string; open: string; run: string; rename: string; newTitle: string; save: string; cancel: string; duplicate: string; copyOf: string;
  delete: string; confirmDelete: string; confirm: string; reexport: string; view: string; hide: string; period: string; allHistory: string;
  calcVersion: string; rates: string; noRates: string; generatedAt: string; currency: string; immutable: string; liveExplain: string;
  emptyReports: string; emptySnapshots: string; emptyExports: string; noMatches: string; loading: string; error: string; retry: string;
  running: string; runFailed: string; runUnavailable: string; saveSnapshot: string; snapshotSaved: string; renamed: string; duplicated: string;
  deleted: string; conflict: string; failed: string; exportSaved: string; exportCancelled: string; exportUnavailable: string; exportFailed: string;
  format: string; scope: string; scopeReport: string; scopeBlock: string; filename: string; size: string; status: string; completed: string;
  statusFailed: string; date: string; source: string; fromSnapshot: string; fromLive: string; unknown: string; close: string; actionsFor: string;
  liveRun: string; rate: string;
}

const en: MyReportsMessages = {
  title: "My Reports", search: "Search my reports", searchPlaceholder: "Search by title", show: "Show", all: "All", reports: "Reports",
  templates: "Personal templates", drafts: "Drafts", savedSection: "Saved reports and templates", snapshotsSection: "Snapshots",
  exportsSection: "Export history", live: "Live report", snapshot: "Snapshot", template: "Template", draft: "Draft", updated: "Updated {date}",
  open: "Open in Builder", run: "Run now", rename: "Rename", newTitle: "New title", save: "Save", cancel: "Cancel", duplicate: "Duplicate",
  copyOf: "{title} (copy)", delete: "Delete", confirmDelete: "Delete “{title}”? This cannot be undone.", confirm: "Delete", reexport: "Re-export",
  view: "View", hide: "Hide", period: "Period", allHistory: "All history", calcVersion: "Calculation version", rates: "Exchange rates",
  noRates: "No currency conversion was needed.", generatedAt: "Generated", currency: "Currency",
  immutable: "A snapshot is immutable: its figures were stored when it was generated and are never recalculated.",
  liveExplain: "A live report runs again on your current data every time you open it.",
  emptyReports: "No saved reports yet. Build one in the Report Builder, or save a report from the Library.",
  emptySnapshots: "No snapshots yet. Run a live report and save it as a snapshot to keep its figures.",
  emptyExports: "Nothing exported yet.", noMatches: "Nothing matches your search.", loading: "Loading your reports…",
  error: "Your reports could not be loaded.", retry: "Try again", running: "Running on your current data…",
  runFailed: "The report could not be run.", runUnavailable: "Figures appear here once the report has been computed.",
  saveSnapshot: "Save as new snapshot", snapshotSaved: "Saved as a new snapshot.", renamed: "Renamed.", duplicated: "Duplicated.",
  deleted: "Deleted.", conflict: "This report was changed elsewhere. Nothing was overwritten; the list has been refreshed.",
  failed: "That did not work. Nothing was changed.", exportSaved: "Exported.", exportCancelled: "Export cancelled.",
  exportUnavailable: "Export is not available here yet.", exportFailed: "The export failed.", format: "Format", scope: "Scope",
  scopeReport: "Whole report", scopeBlock: "Single block", filename: "File", size: "Size", status: "Status", completed: "Completed",
  statusFailed: "Failed", date: "Date", source: "Source", fromSnapshot: "Snapshot", fromLive: "Live report", unknown: "—", close: "Close",
  actionsFor: "Actions for {title}", liveRun: "Live run of {title}", rate: "1 {from} = {rate} {to} on {on} ({source})",
};

const es: MyReportsMessages = {
  title: "Mis informes", search: "Buscar en mis informes", searchPlaceholder: "Buscar por título", show: "Mostrar", all: "Todos", reports: "Informes",
  templates: "Plantillas personales", drafts: "Borradores", savedSection: "Informes y plantillas guardados", snapshotsSection: "Instantáneas",
  exportsSection: "Historial de exportaciones", live: "Informe en vivo", snapshot: "Instantánea", template: "Plantilla", draft: "Borrador", updated: "Actualizado {date}",
  open: "Abrir en el generador", run: "Ejecutar ahora", rename: "Renombrar", newTitle: "Nuevo título", save: "Guardar", cancel: "Cancelar", duplicate: "Duplicar",
  copyOf: "{title} (copia)", delete: "Eliminar", confirmDelete: "¿Eliminar «{title}»? No se puede deshacer.", confirm: "Eliminar", reexport: "Volver a exportar",
  view: "Ver", hide: "Ocultar", period: "Periodo", allHistory: "Todo el historial", calcVersion: "Versión de cálculo", rates: "Tipos de cambio",
  noRates: "No hizo falta convertir monedas.", generatedAt: "Generado", currency: "Moneda",
  immutable: "Una instantánea es inmutable: sus cifras se guardaron al generarla y nunca se recalculan.",
  liveExplain: "Un informe en vivo se vuelve a calcular con tus datos actuales cada vez que lo abres.",
  emptyReports: "Aún no hay informes guardados. Crea uno en el Generador o guarda un informe de la Biblioteca.",
  emptySnapshots: "Aún no hay instantáneas. Ejecuta un informe en vivo y guárdalo como instantánea para conservar sus cifras.",
  emptyExports: "Aún no se ha exportado nada.", noMatches: "Nada coincide con tu búsqueda.", loading: "Cargando tus informes…",
  error: "No se pudieron cargar tus informes.", retry: "Reintentar", running: "Calculando con tus datos actuales…",
  runFailed: "No se pudo ejecutar el informe.", runUnavailable: "Las cifras aparecerán aquí cuando se haya calculado el informe.",
  saveSnapshot: "Guardar como nueva instantánea", snapshotSaved: "Guardado como nueva instantánea.", renamed: "Renombrado.", duplicated: "Duplicado.",
  deleted: "Eliminado.", conflict: "Este informe cambió en otro lugar. No se sobrescribió nada; la lista se ha actualizado.",
  failed: "No funcionó. No se cambió nada.", exportSaved: "Exportado.", exportCancelled: "Exportación cancelada.",
  exportUnavailable: "La exportación aún no está disponible aquí.", exportFailed: "La exportación falló.", format: "Formato", scope: "Alcance",
  scopeReport: "Informe completo", scopeBlock: "Un bloque", filename: "Archivo", size: "Tamaño", status: "Estado", completed: "Completada",
  statusFailed: "Fallida", date: "Fecha", source: "Origen", fromSnapshot: "Instantánea", fromLive: "Informe en vivo", unknown: "—", close: "Cerrar",
  actionsFor: "Acciones de {title}", liveRun: "Ejecución en vivo de {title}", rate: "1 {from} = {rate} {to} el {on} ({source})",
};

const ja: MyReportsMessages = {
  title: "マイレポート", search: "マイレポートを検索", searchPlaceholder: "タイトルで検索", show: "表示", all: "すべて", reports: "レポート",
  templates: "個人テンプレート", drafts: "下書き", savedSection: "保存したレポートとテンプレート", snapshotsSection: "スナップショット",
  exportsSection: "書き出し履歴", live: "ライブレポート", snapshot: "スナップショット", template: "テンプレート", draft: "下書き", updated: "{date}更新",
  open: "ビルダーで開く", run: "今すぐ実行", rename: "名前を変更", newTitle: "新しいタイトル", save: "保存", cancel: "キャンセル", duplicate: "複製",
  copyOf: "{title}（コピー）", delete: "削除", confirmDelete: "「{title}」を削除しますか？元に戻せません。", confirm: "削除", reexport: "再書き出し",
  view: "表示", hide: "隠す", period: "期間", allHistory: "全期間", calcVersion: "計算バージョン", rates: "為替レート",
  noRates: "通貨換算は不要でした。", generatedAt: "生成日時", currency: "通貨",
  immutable: "スナップショットは変更できません。数値は生成時に保存され、再計算されることはありません。",
  liveExplain: "ライブレポートは開くたびに現在のデータで再計算されます。",
  emptyReports: "保存したレポートはまだありません。レポートビルダーで作成するか、ライブラリから保存してください。",
  emptySnapshots: "スナップショットはまだありません。ライブレポートを実行し、スナップショットとして保存すると数値を残せます。",
  emptyExports: "まだ何も書き出していません。", noMatches: "検索に一致するものはありません。", loading: "レポートを読み込み中…",
  error: "レポートを読み込めませんでした。", retry: "再試行", running: "現在のデータで計算中…",
  runFailed: "レポートを実行できませんでした。", runUnavailable: "レポートの計算が終わると、ここに数値が表示されます。",
  saveSnapshot: "新しいスナップショットとして保存", snapshotSaved: "新しいスナップショットとして保存しました。", renamed: "名前を変更しました。", duplicated: "複製しました。",
  deleted: "削除しました。", conflict: "このレポートは別の場所で変更されました。何も上書きされていません。一覧を更新しました。",
  failed: "うまくいきませんでした。何も変更されていません。", exportSaved: "書き出しました。", exportCancelled: "書き出しをキャンセルしました。",
  exportUnavailable: "ここではまだ書き出しを利用できません。", exportFailed: "書き出しに失敗しました。", format: "形式", scope: "範囲",
  scopeReport: "レポート全体", scopeBlock: "単一ブロック", filename: "ファイル", size: "サイズ", status: "状態", completed: "完了",
  statusFailed: "失敗", date: "日付", source: "元", fromSnapshot: "スナップショット", fromLive: "ライブレポート", unknown: "—", close: "閉じる",
  actionsFor: "{title}の操作", liveRun: "{title}のライブ実行", rate: "{on}：1 {from} = {rate} {to}（{source}）",
};

const ko: MyReportsMessages = {
  title: "내 보고서", search: "내 보고서 검색", searchPlaceholder: "제목으로 검색", show: "표시", all: "전체", reports: "보고서",
  templates: "개인 템플릿", drafts: "임시 저장", savedSection: "저장한 보고서와 템플릿", snapshotsSection: "스냅샷",
  exportsSection: "내보내기 기록", live: "실시간 보고서", snapshot: "스냅샷", template: "템플릿", draft: "임시 저장", updated: "{date} 업데이트",
  open: "빌더에서 열기", run: "지금 실행", rename: "이름 바꾸기", newTitle: "새 제목", save: "저장", cancel: "취소", duplicate: "복제",
  copyOf: "{title} (사본)", delete: "삭제", confirmDelete: "“{title}”을(를) 삭제할까요? 되돌릴 수 없습니다.", confirm: "삭제", reexport: "다시 내보내기",
  view: "보기", hide: "숨기기", period: "기간", allHistory: "전체 기간", calcVersion: "계산 버전", rates: "환율",
  noRates: "통화 환산이 필요하지 않았습니다.", generatedAt: "생성 시각", currency: "통화",
  immutable: "스냅샷은 변경할 수 없습니다. 수치는 생성할 때 저장되며 다시 계산되지 않습니다.",
  liveExplain: "실시간 보고서는 열 때마다 현재 데이터로 다시 계산됩니다.",
  emptyReports: "저장한 보고서가 아직 없습니다. 보고서 빌더에서 만들거나 라이브러리에서 저장하세요.",
  emptySnapshots: "스냅샷이 아직 없습니다. 실시간 보고서를 실행한 뒤 스냅샷으로 저장하면 수치를 보관할 수 있습니다.",
  emptyExports: "아직 내보낸 항목이 없습니다.", noMatches: "검색과 일치하는 항목이 없습니다.", loading: "보고서를 불러오는 중…",
  error: "보고서를 불러오지 못했습니다.", retry: "다시 시도", running: "현재 데이터로 계산 중…",
  runFailed: "보고서를 실행하지 못했습니다.", runUnavailable: "보고서 계산이 끝나면 여기에 수치가 표시됩니다.",
  saveSnapshot: "새 스냅샷으로 저장", snapshotSaved: "새 스냅샷으로 저장했습니다.", renamed: "이름을 바꿨습니다.", duplicated: "복제했습니다.",
  deleted: "삭제했습니다.", conflict: "이 보고서가 다른 곳에서 변경되었습니다. 덮어쓴 내용은 없으며 목록을 새로 고쳤습니다.",
  failed: "작업에 실패했습니다. 변경된 내용은 없습니다.", exportSaved: "내보냈습니다.", exportCancelled: "내보내기를 취소했습니다.",
  exportUnavailable: "여기서는 아직 내보내기를 사용할 수 없습니다.", exportFailed: "내보내기에 실패했습니다.", format: "형식", scope: "범위",
  scopeReport: "보고서 전체", scopeBlock: "단일 블록", filename: "파일", size: "크기", status: "상태", completed: "완료",
  statusFailed: "실패", date: "날짜", source: "원본", fromSnapshot: "스냅샷", fromLive: "실시간 보고서", unknown: "—", close: "닫기",
  actionsFor: "{title} 작업", liveRun: "{title} 실시간 실행", rate: "{on}: 1 {from} = {rate} {to} ({source})",
};

const zhCN: MyReportsMessages = {
  title: "我的报表", search: "搜索我的报表", searchPlaceholder: "按标题搜索", show: "显示", all: "全部", reports: "报表",
  templates: "个人模板", drafts: "草稿", savedSection: "已保存的报表和模板", snapshotsSection: "快照",
  exportsSection: "导出记录", live: "实时报表", snapshot: "快照", template: "模板", draft: "草稿", updated: "更新于 {date}",
  open: "在生成器中打开", run: "立即运行", rename: "重命名", newTitle: "新标题", save: "保存", cancel: "取消", duplicate: "复制",
  copyOf: "{title}（副本）", delete: "删除", confirmDelete: "删除“{title}”？此操作无法撤销。", confirm: "删除", reexport: "重新导出",
  view: "查看", hide: "隐藏", period: "期间", allHistory: "全部历史", calcVersion: "计算版本", rates: "汇率",
  noRates: "无需货币换算。", generatedAt: "生成时间", currency: "币种",
  immutable: "快照不可更改：其数字在生成时已保存，永远不会重新计算。",
  liveExplain: "实时报表每次打开时都会用你当前的数据重新计算。",
  emptyReports: "还没有保存的报表。可在报表生成器中创建，或从报表库保存。",
  emptySnapshots: "还没有快照。运行实时报表并保存为快照，即可保留当时的数字。",
  emptyExports: "还没有导出任何内容。", noMatches: "没有与搜索匹配的内容。", loading: "正在载入你的报表…",
  error: "无法载入你的报表。", retry: "重试", running: "正在用当前数据计算…",
  runFailed: "无法运行报表。", runUnavailable: "报表计算完成后，数字会显示在这里。",
  saveSnapshot: "保存为新快照", snapshotSaved: "已保存为新快照。", renamed: "已重命名。", duplicated: "已复制。",
  deleted: "已删除。", conflict: "此报表已在其他地方被修改。没有覆盖任何内容，列表已刷新。",
  failed: "操作未成功，未做任何更改。", exportSaved: "已导出。", exportCancelled: "已取消导出。",
  exportUnavailable: "此处暂不支持导出。", exportFailed: "导出失败。", format: "格式", scope: "范围",
  scopeReport: "整份报表", scopeBlock: "单个区块", filename: "文件", size: "大小", status: "状态", completed: "已完成",
  statusFailed: "失败", date: "日期", source: "来源", fromSnapshot: "快照", fromLive: "实时报表", unknown: "—", close: "关闭",
  actionsFor: "{title}的操作", liveRun: "{title}的实时运行", rate: "{on}：1 {from} = {rate} {to}（{source}）",
};

const zhTW: MyReportsMessages = {
  title: "我的報表", search: "搜尋我的報表", searchPlaceholder: "依標題搜尋", show: "顯示", all: "全部", reports: "報表",
  templates: "個人範本", drafts: "草稿", savedSection: "已儲存的報表與範本", snapshotsSection: "快照",
  exportsSection: "匯出紀錄", live: "即時報表", snapshot: "快照", template: "範本", draft: "草稿", updated: "更新於 {date}",
  open: "在產生器中開啟", run: "立即執行", rename: "重新命名", newTitle: "新標題", save: "儲存", cancel: "取消", duplicate: "複製",
  copyOf: "{title}（副本）", delete: "刪除", confirmDelete: "刪除「{title}」？此動作無法復原。", confirm: "刪除", reexport: "重新匯出",
  view: "檢視", hide: "隱藏", period: "期間", allHistory: "全部期間", calcVersion: "計算版本", rates: "匯率",
  noRates: "不需要貨幣換算。", generatedAt: "產生時間", currency: "幣別",
  immutable: "快照不可變更：其數字在產生時已儲存，永遠不會重新計算。",
  liveExplain: "即時報表每次開啟時都會以你目前的資料重新計算。",
  emptyReports: "還沒有已儲存的報表。可在報表產生器中建立，或從報表庫儲存。",
  emptySnapshots: "還沒有快照。執行即時報表並儲存為快照，即可保留當時的數字。",
  emptyExports: "尚未匯出任何內容。", noMatches: "沒有符合搜尋的內容。", loading: "正在載入你的報表…",
  error: "無法載入你的報表。", retry: "重試", running: "正在以目前資料計算…",
  runFailed: "無法執行報表。", runUnavailable: "報表計算完成後，數字會顯示在這裡。",
  saveSnapshot: "儲存為新快照", snapshotSaved: "已儲存為新快照。", renamed: "已重新命名。", duplicated: "已複製。",
  deleted: "已刪除。", conflict: "此報表已在其他地方被修改。沒有覆寫任何內容，清單已重新整理。",
  failed: "操作未成功，未做任何變更。", exportSaved: "已匯出。", exportCancelled: "已取消匯出。",
  exportUnavailable: "此處尚不支援匯出。", exportFailed: "匯出失敗。", format: "格式", scope: "範圍",
  scopeReport: "整份報表", scopeBlock: "單一區塊", filename: "檔案", size: "大小", status: "狀態", completed: "已完成",
  statusFailed: "失敗", date: "日期", source: "來源", fromSnapshot: "快照", fromLive: "即時報表", unknown: "—", close: "關閉",
  actionsFor: "{title}的操作", liveRun: "{title}的即時執行", rate: "{on}：1 {from} = {rate} {to}（{source}）",
};

const LOCALES: Record<string, MyReportsMessages> = { en, es, ja, ko, "zh-CN": zhCN, "zh-TW": zhTW };

export function myReportsMessages(locale: string | undefined | null): MyReportsMessages {
  return LOCALES[builderLocale(locale)];
}

export const ALL_MY_REPORTS_MESSAGES = LOCALES;
export { fill };
