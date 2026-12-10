// What a website download could not apply or changed on this device (components/SyncNotices.tsx).
// Each sentence has a singular and a plural form (`one` / `other`, chosen with Intl.PluralRules); languages
// without plural forms repeat the same text.
type Plural = { one: string; other: string };
const p = (one: string, other: string = one): Plural => ({ one, other });

export interface SyncNoticesCopy {
  label: string;
  rows: Plural; refund: Plural; unpaired: Plural; trash: Plural; kept: Plural; clash: Plural;
  details: string; dismiss: string;
}

const en: SyncNoticesCopy = {
  label: "Website data notices",
  rows: p("{count} row from the website could not be stored on this device and will be retried.", "{count} rows from the website could not be stored on this device and will be retried."),
  refund: p("A refund link was removed because the website changed the expense.", "{count} refund links were removed because the website changed the expenses."),
  unpaired: p("An entry is no longer part of a transfer because the website deleted the other side.", "{count} entries are no longer part of a transfer because the website deleted the other side."),
  trash: p("{count} entry you had changed was deleted on the website and is in the trash.", "{count} entries you had changed were deleted on the website and are in the trash."),
  kept: p("A merchant, project or tag deleted on the website is still used here and was kept.", "{count} merchants, projects or tags deleted on the website are still used here and were kept."),
  clash: p("A website name clashes with a name on this device and was not applied.", "{count} website names clash with names on this device and were not applied."),
  details: "Details", dismiss: "Dismiss",
};

export const syncNoticesCopy: Record<"en" | "zh-CN" | "zh-TW" | "ja" | "ko" | "es", SyncNoticesCopy> = {
  en,
  "zh-CN": {
    label: "网站数据提示",
    rows: p("网站上有 {count} 行数据无法存入此设备，稍后会重试。"),
    refund: p("网站修改了支出，所以已移除 {count} 个退款关联。"),
    unpaired: p("网站删除了转账的另一端，所以有 {count} 条记录不再属于转账。"),
    trash: p("你修改过的 {count} 条记录已在网站上被删除，现在位于回收站。"),
    kept: p("在网站上删除的 {count} 个商家、项目或标签在此设备上仍在使用，已保留。"),
    clash: p("有 {count} 个网站名称与此设备上的名称重复，未被采用。"),
    details: "详情", dismiss: "关闭提示",
  },
  "zh-TW": {
    label: "網站資料提示",
    rows: p("網站上有 {count} 列資料無法存入此裝置，稍後會重試。"),
    refund: p("網站修改了支出，所以已移除 {count} 個退款連結。"),
    unpaired: p("網站刪除了轉帳的另一端，所以有 {count} 筆紀錄不再屬於轉帳。"),
    trash: p("你修改過的 {count} 筆紀錄已在網站上被刪除，現在位於垃圾桶。"),
    kept: p("在網站上刪除的 {count} 個商家、專案或標籤在此裝置上仍在使用，已保留。"),
    clash: p("有 {count} 個網站名稱與此裝置上的名稱重複，未被採用。"),
    details: "詳細資料", dismiss: "關閉提示",
  },
  ja: {
    label: "ウェブサイトのデータに関するお知らせ",
    rows: p("ウェブサイトの {count} 行をこの端末に保存できませんでした。あとで再試行します。"),
    refund: p("ウェブサイトで支出が変更されたため、返金のリンクを {count} 件解除しました。"),
    unpaired: p("ウェブサイトで相手側が削除されたため、{count} 件の記録は振替ではなくなりました。"),
    trash: p("変更していた記録 {count} 件がウェブサイトで削除され、ゴミ箱に入っています。"),
    kept: p("ウェブサイトで削除された店舗・プロジェクト・タグ {count} 件は、この端末でまだ使われているため残しました。"),
    clash: p("ウェブサイトの名前 {count} 件がこの端末の名前と重なるため、反映しませんでした。"),
    details: "詳細", dismiss: "閉じる",
  },
  ko: {
    label: "웹사이트 데이터 알림",
    rows: p("웹사이트의 {count}개 행을 이 기기에 저장하지 못했습니다. 다시 시도합니다."),
    refund: p("웹사이트에서 지출이 변경되어 환불 연결 {count}개를 해제했습니다."),
    unpaired: p("웹사이트에서 상대편이 삭제되어 {count}개 항목은 더 이상 이체에 속하지 않습니다."),
    trash: p("변경하신 항목 {count}개가 웹사이트에서 삭제되어 휴지통에 있습니다."),
    kept: p("웹사이트에서 삭제된 판매처, 프로젝트 또는 태그 {count}개를 이 기기에서 아직 사용하고 있어 유지했습니다."),
    clash: p("웹사이트 이름 {count}개가 이 기기의 이름과 겹쳐 적용하지 않았습니다."),
    details: "자세히", dismiss: "닫기",
  },
  es: {
    label: "Avisos de los datos del sitio web",
    rows: p("No se pudo guardar en este dispositivo {count} fila del sitio web; se volverá a intentar.", "No se pudieron guardar en este dispositivo {count} filas del sitio web; se volverá a intentar."),
    refund: p("Se quitó un vínculo de reembolso porque el sitio web cambió el gasto.", "Se quitaron {count} vínculos de reembolso porque el sitio web cambió los gastos."),
    unpaired: p("Un movimiento ya no forma parte de una transferencia porque el sitio web eliminó el otro lado.", "{count} movimientos ya no forman parte de una transferencia porque el sitio web eliminó el otro lado."),
    trash: p("{count} movimiento que habías cambiado se eliminó en el sitio web y está en la papelera.", "{count} movimientos que habías cambiado se eliminaron en el sitio web y están en la papelera."),
    kept: p("Un comercio, proyecto o etiqueta eliminado en el sitio web se sigue usando aquí y se conservó.", "{count} comercios, proyectos o etiquetas eliminados en el sitio web se siguen usando aquí y se conservaron."),
    clash: p("Un nombre del sitio web coincide con un nombre de este dispositivo y no se aplicó.", "{count} nombres del sitio web coinciden con nombres de este dispositivo y no se aplicaron."),
    details: "Detalles", dismiss: "Descartar",
  },
};
