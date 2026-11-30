// Messages for the Settings Center tabs, BillieWeather AI, Language and Privacy (pages/Settings.tsx,
// settings/*). The Mac Dev App's AI Connections strings are in aiDev.ts, outside public bundles. Tab names, the title and the tagline
// come from the shared registry (packages/shared-types/schema/settings-registry.json). English is the
// reference; test/i18n.test.ts checks the same keys and placeholders in each language.

export const settingsCenterEn = {
  "official": {"intro": "Built in and managed by BillieWeather. Nothing to set up.", "manage": "Plan, limits and scheduled review on the website"},
  "tabsLabel": "Settings categories",
  "language": {
    "interface": "Interface language",
    "interfaceHelp": "Saved to your account and used on the website too. It does not change your country or region, or your base currency.",
    "ai": "AI response language",
    "aiHelp": "The language AI Insight, Ask Billie and tax preparation answer in.",
    "followInterface": "Same as the interface language",
    "report": "Report language",
    "reportHelp": "Reports and exports use the interface language ({language}). A separate report language is not available yet.",
    "saved": "Saved.",
    "failed": "Could not save. Nothing was changed.",
    "offline": "Connect to the internet to change this."
  },
  "privacy": {
    "aiTitle": "AI data access",
    "aiIntro": "What AI may see and do. Connecting an AI provider never grants access by itself.",
    "managed": "BillieWeather AI may read your financial summaries",
    "cloud": "Cloud AI providers may be used",
    "localOnly": "Local-only mode (nothing is sent to cloud AI)",
    "readOnly": "AI agents can read only, never change records",
    "on": "On",
    "off": "Off",
    "manage": "Change on the website",
    "offline": "Shown when you are signed in and online.",
    "deletionTitle": "Delete data or account",
    "deletionBody": "Deleting your financial data or your account happens on the website, after you confirm with your email address.",
    "deletionAction": "Open on the website"
  },
  "sessions": {
    "title": "Sessions & devices"
  },
  "appearanceDevice": "Saved on this device only; your other devices keep their own appearance."
};

export type SettingsCenterMessages = typeof settingsCenterEn;

export const settingsCenterZhCN: SettingsCenterMessages = {
  "official": {"intro": "内置，由 BillieWeather 管理，无需设置。", "manage": "在网站上管理套餐、限额和定期回顾"},
  "tabsLabel": "设置分类",
  "language": {
    "interface": "界面语言",
    "interfaceHelp": "保存到你的账户，网站也会使用。它不会更改你的国家或地区，也不会更改基础货币。",
    "ai": "AI 回复语言",
    "aiHelp": "AI 洞察、Ask Billie 和报税准备的回答所用的语言。",
    "followInterface": "与界面语言相同",
    "report": "报表语言",
    "reportHelp": "报表和导出使用界面语言（{language}）。暂不支持单独设置报表语言。",
    "saved": "已保存。",
    "failed": "无法保存，未做任何更改。",
    "offline": "请连接网络后再更改。"
  },
  "privacy": {
    "aiTitle": "AI 数据访问",
    "aiIntro": "AI 可以查看和执行的内容。连接 AI 提供商本身不会授予任何访问权限。",
    "managed": "BillieWeather AI 可以读取你的财务摘要",
    "cloud": "可以使用云端 AI 提供商",
    "localOnly": "仅本地模式（不向云端 AI 发送任何内容）",
    "readOnly": "AI 智能体只能读取，不能更改记录",
    "on": "开启",
    "off": "关闭",
    "manage": "在网站上更改",
    "offline": "登录并联网后显示。",
    "deletionTitle": "删除数据或账户",
    "deletionBody": "删除财务数据或账户需在网站上进行，并用你的电子邮件地址确认。",
    "deletionAction": "在网站上打开"
  },
  "sessions": {
    "title": "会话与设备"
  },
  "appearanceDevice": "仅保存在此设备上；你的其他设备保留各自的外观设置。"
};

export const settingsCenterZhTW: SettingsCenterMessages = {
  "official": {"intro": "內建，由 BillieWeather 管理，無需設定。", "manage": "在網站上管理方案、限額與定期回顧"},
  "tabsLabel": "設定分類",
  "language": {
    "interface": "介面語言",
    "interfaceHelp": "儲存到你的帳戶，網站也會使用。它不會變更你的國家或地區，也不會變更基準貨幣。",
    "ai": "AI 回覆語言",
    "aiHelp": "AI 洞察、Ask Billie 與報稅準備的回答所用的語言。",
    "followInterface": "與介面語言相同",
    "report": "報表語言",
    "reportHelp": "報表與匯出使用介面語言（{language}）。目前尚不支援單獨設定報表語言。",
    "saved": "已儲存。",
    "failed": "無法儲存，未做任何變更。",
    "offline": "請連上網路後再變更。"
  },
  "privacy": {
    "aiTitle": "AI 資料存取",
    "aiIntro": "AI 可以查看與執行的內容。連接 AI 供應商本身不會授予任何存取權限。",
    "managed": "BillieWeather AI 可以讀取你的財務摘要",
    "cloud": "可以使用雲端 AI 供應商",
    "localOnly": "僅本機模式（不向雲端 AI 傳送任何內容）",
    "readOnly": "AI 代理只能讀取，不能變更記錄",
    "on": "開啟",
    "off": "關閉",
    "manage": "在網站上變更",
    "offline": "登入並連網後顯示。",
    "deletionTitle": "刪除資料或帳戶",
    "deletionBody": "刪除財務資料或帳戶需在網站上進行，並以你的電子郵件地址確認。",
    "deletionAction": "在網站上開啟"
  },
  "sessions": {
    "title": "工作階段與裝置"
  },
  "appearanceDevice": "僅儲存在此裝置上；你的其他裝置保留各自的外觀設定。"
};

export const settingsCenterJa: SettingsCenterMessages = {
  "official": {"intro": "BillieWeather が管理する内蔵 AI です。設定は不要です。", "manage": "プラン、上限、定期レビューはウェブサイトで"},
  "tabsLabel": "設定のカテゴリ",
  "language": {
    "interface": "表示言語",
    "interfaceHelp": "アカウントに保存され、ウェブサイトでも使われます。国・地域や基準通貨は変わりません。",
    "ai": "AI の回答言語",
    "aiHelp": "AI インサイト、Ask Billie、税務準備が回答する言語です。",
    "followInterface": "表示言語と同じ",
    "report": "レポートの言語",
    "reportHelp": "レポートとエクスポートは表示言語（{language}）で作成されます。レポート専用の言語はまだ選べません。",
    "saved": "保存しました。",
    "failed": "保存できませんでした。何も変更されていません。",
    "offline": "変更するにはインターネットに接続してください。"
  },
  "privacy": {
    "aiTitle": "AI のデータアクセス",
    "aiIntro": "AI が見られること、できること。AI プロバイダーを接続しただけでアクセスが許可されることはありません。",
    "managed": "BillieWeather AI が財務の概要を読み取れる",
    "cloud": "クラウド AI プロバイダーを使える",
    "localOnly": "ローカル専用モード（クラウド AI には何も送信しない）",
    "readOnly": "AI エージェントは読み取りのみで、記録を変更しない",
    "on": "オン",
    "off": "オフ",
    "manage": "ウェブサイトで変更",
    "offline": "サインインしてオンラインのときに表示されます。",
    "deletionTitle": "データまたはアカウントの削除",
    "deletionBody": "財務データやアカウントの削除は、メールアドレスで確認したうえでウェブサイトで行います。",
    "deletionAction": "ウェブサイトで開く"
  },
  "sessions": {
    "title": "セッションとデバイス"
  },
  "appearanceDevice": "このデバイスにのみ保存されます。ほかのデバイスはそれぞれの外観を保ちます。"
};

export const settingsCenterKo: SettingsCenterMessages = {
  "official": {"intro": "BillieWeather가 관리하는 기본 제공 AI입니다. 설정할 것이 없습니다.", "manage": "웹사이트에서 요금제, 한도, 정기 검토 관리"},
  "tabsLabel": "설정 분류",
  "language": {
    "interface": "인터페이스 언어",
    "interfaceHelp": "계정에 저장되며 웹사이트에서도 사용됩니다. 국가 또는 지역, 기준 통화는 바뀌지 않습니다.",
    "ai": "AI 응답 언어",
    "aiHelp": "AI 인사이트, Ask Billie, 세금 준비가 답변하는 언어입니다.",
    "followInterface": "인터페이스 언어와 같음",
    "report": "보고서 언어",
    "reportHelp": "보고서와 내보내기는 인터페이스 언어({language})를 사용합니다. 별도의 보고서 언어는 아직 지원되지 않습니다.",
    "saved": "저장했습니다.",
    "failed": "저장할 수 없습니다. 아무것도 바뀌지 않았습니다.",
    "offline": "변경하려면 인터넷에 연결하세요."
  },
  "privacy": {
    "aiTitle": "AI 데이터 접근",
    "aiIntro": "AI가 볼 수 있는 것과 할 수 있는 것입니다. AI 제공업체를 연결하는 것만으로는 어떤 접근 권한도 주어지지 않습니다.",
    "managed": "BillieWeather AI가 재무 요약을 읽을 수 있음",
    "cloud": "클라우드 AI 제공업체를 사용할 수 있음",
    "localOnly": "로컬 전용 모드(클라우드 AI로 아무것도 보내지 않음)",
    "readOnly": "AI 에이전트는 읽기만 하고 기록을 바꾸지 않음",
    "on": "켜짐",
    "off": "꺼짐",
    "manage": "웹사이트에서 변경",
    "offline": "로그인하고 온라인일 때 표시됩니다.",
    "deletionTitle": "데이터 또는 계정 삭제",
    "deletionBody": "재무 데이터나 계정 삭제는 이메일 주소로 확인한 뒤 웹사이트에서 진행합니다.",
    "deletionAction": "웹사이트에서 열기"
  },
  "sessions": {
    "title": "세션 및 기기"
  },
  "appearanceDevice": "이 기기에만 저장됩니다. 다른 기기는 각자의 모양을 유지합니다."
};

export const settingsCenterEs: SettingsCenterMessages = {
  "official": {"intro": "Integrada y gestionada por BillieWeather. No hay nada que configurar.", "manage": "Plan, límites y revisión programada en el sitio web"},
  "tabsLabel": "Categorías de ajustes",
  "language": {
    "interface": "Idioma de la interfaz",
    "interfaceHelp": "Se guarda en tu cuenta y también lo usa el sitio web. No cambia tu país o región ni tu moneda base.",
    "ai": "Idioma de las respuestas de IA",
    "aiHelp": "El idioma en que responden AI Insight, Ask Billie y la preparación de impuestos.",
    "followInterface": "El mismo que la interfaz",
    "report": "Idioma de los informes",
    "reportHelp": "Los informes y las exportaciones usan el idioma de la interfaz ({language}). Todavía no hay un idioma de informes independiente.",
    "saved": "Guardado.",
    "failed": "No se pudo guardar. No se cambió nada.",
    "offline": "Conéctate a internet para cambiarlo."
  },
  "privacy": {
    "aiTitle": "Acceso de la IA a los datos",
    "aiIntro": "Lo que la IA puede ver y hacer. Conectar un proveedor de IA nunca concede acceso por sí solo.",
    "managed": "BillieWeather AI puede leer tus resúmenes financieros",
    "cloud": "Se pueden usar proveedores de IA en la nube",
    "localOnly": "Modo solo local (no se envía nada a la IA en la nube)",
    "readOnly": "Los agentes de IA solo leen, nunca cambian registros",
    "on": "Activado",
    "off": "Desactivado",
    "manage": "Cambiar en el sitio web",
    "offline": "Se muestra cuando has iniciado sesión y estás en línea.",
    "deletionTitle": "Eliminar datos o la cuenta",
    "deletionBody": "Eliminar tus datos financieros o tu cuenta se hace en el sitio web, después de confirmarlo con tu correo electrónico.",
    "deletionAction": "Abrir en el sitio web"
  },
  "sessions": {
    "title": "Sesiones y dispositivos"
  },
  "appearanceDevice": "Se guarda solo en este dispositivo; tus otros dispositivos conservan su propia apariencia."
};
