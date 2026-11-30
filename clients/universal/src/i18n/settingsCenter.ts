// Messages for the Settings Center tabs, optional features, Language, Privacy and the AI Connections
// page (pages/Settings.tsx, settings/*, pages/AiConnections.tsx). Tab names, the title and the tagline
// come from the shared registry (packages/shared-types/schema/settings-registry.json). English is the
// reference; test/i18n.test.ts checks the same keys and placeholders in each language.

export const settingsCenterEn = {
  "official": {"intro": "Works whether or not AI Connections is on.", "manage": "Plan, limits and scheduled review on the website"},
  "tabsLabel": "Settings categories",
  "optional": {
    "title": "Optional features",
    "open": "Open",
    "saving": "Saving…",
    "saved": "Saved.",
    "stale": "This was changed on another device. The current setting is shown; try again if you still want to change it.",
    "failed": "Could not save. Nothing was changed.",
    "offline": "Connect to the internet to change this. It is saved to your account.",
    "unsupported": "Your BillieWeather website does not offer this setting yet.",
    "helpOn": "On: your own connections can be used where you chose them. Turning it off keeps every connection and key.",
    "helpOff": "Off: your own connections and keys are kept but never used. Tasks set to them stop until you turn this on; tasks set to BillieWeather AI and AI Insight keep working."
  },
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
  "appearanceDevice": "Saved on this device only; your other devices keep their own appearance.",
  "aiPage": {
    "intro": "Your own AI accounts, local models and agents, and how requests are routed between them. Optional: BillieWeather AI and AI Insight work without them.",
    "cliNote": "Command-line agents such as Claude Code and Codex CLI cannot be connected yet; ChatGPT, Claude and Codex plan sign-ins are not permitted for other apps.",
    "localNote": "Local models are reached from the computer that runs the BillieWeather website, not from this device.",
    "manage": "Manage connections on the website",
    "privacy": "AI data access is in Privacy & Permissions.",
    "offTitle": "AI Connections is off",
    "offBody": "Turn it on in Features & Sidebar to see and use your own AI connections. Your connections and keys are kept.",
    "turnOn": "Open Features & Sidebar",
    "routing": "Default provider",
    "fallbacks": "Fallbacks",
    "none": "None"
  }
};

export type SettingsCenterMessages = typeof settingsCenterEn;

export const settingsCenterZhCN: SettingsCenterMessages = {
  "official": {"intro": "无论是否开启 AI 连接都可以使用。", "manage": "在网站上管理套餐、限额和定期回顾"},
  "tabsLabel": "设置分类",
  "optional": {
    "title": "可选功能",
    "open": "打开",
    "saving": "正在保存…",
    "saved": "已保存。",
    "stale": "此设置已在另一台设备上更改。此处显示的是当前设置；如仍要更改，请重试。",
    "failed": "无法保存，未做任何更改。",
    "offline": "请连接网络后再更改。此设置保存在你的账户中。",
    "unsupported": "你的 BillieWeather 网站暂不提供此设置。",
    "helpOn": "开启：你自己的连接可在你选择的地方使用。关闭后，所有连接和密钥都会保留。",
    "helpOff": "关闭：你自己的连接和密钥会保留，但不会被使用。设置为使用它们的任务会暂停，直到你重新开启；设置为 BillieWeather AI 的任务和 AI 洞察照常运行。"
  },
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
  "appearanceDevice": "仅保存在此设备上；你的其他设备保留各自的外观设置。",
  "aiPage": {
    "intro": "你自己的 AI 账户、本地模型和智能体，以及请求如何在它们之间路由。此功能为可选：BillieWeather AI 和 AI 洞察无需它也能使用。",
    "cliNote": "暂不支持连接 Claude Code、Codex CLI 等命令行智能体；ChatGPT、Claude 和 Codex 的套餐登录也不允许其他应用使用。",
    "localNote": "本地模型由运行 BillieWeather 网站的电脑访问，而不是由此设备访问。",
    "manage": "在网站上管理连接",
    "privacy": "AI 数据访问位于“隐私与权限”中。",
    "offTitle": "AI 连接已关闭",
    "offBody": "请在“功能库与侧边栏”中开启，以查看和使用你自己的 AI 连接。你的连接和密钥都会保留。",
    "turnOn": "打开功能库与侧边栏",
    "routing": "默认提供商",
    "fallbacks": "备用提供商",
    "none": "无"
  }
};

export const settingsCenterZhTW: SettingsCenterMessages = {
  "official": {"intro": "無論是否開啟 AI 連線都可以使用。", "manage": "在網站上管理方案、限額與定期回顧"},
  "tabsLabel": "設定分類",
  "optional": {
    "title": "選用功能",
    "open": "開啟",
    "saving": "正在儲存…",
    "saved": "已儲存。",
    "stale": "此設定已在另一台裝置上變更。此處顯示的是目前設定；如仍要變更，請再試一次。",
    "failed": "無法儲存，未做任何變更。",
    "offline": "請連上網路後再變更。此設定儲存在你的帳戶中。",
    "unsupported": "你的 BillieWeather 網站目前不提供此設定。",
    "helpOn": "開啟：你自己的連線可在你選擇的地方使用。關閉後，所有連線與金鑰都會保留。",
    "helpOff": "關閉：你自己的連線與金鑰會保留，但不會被使用。設定為使用它們的工作會暫停，直到你重新開啟；設定為 BillieWeather AI 的工作與 AI 洞察照常運作。"
  },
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
  "appearanceDevice": "僅儲存在此裝置上；你的其他裝置保留各自的外觀設定。",
  "aiPage": {
    "intro": "你自己的 AI 帳戶、本機模型與代理，以及請求如何在它們之間路由。此功能為選用：BillieWeather AI 與 AI 洞察不需要它也能使用。",
    "cliNote": "目前尚不支援連接 Claude Code、Codex CLI 等命令列代理；ChatGPT、Claude 與 Codex 的方案登入也不允許其他應用程式使用。",
    "localNote": "本機模型由執行 BillieWeather 網站的電腦存取，而非由此裝置存取。",
    "manage": "在網站上管理連線",
    "privacy": "AI 資料存取位於「隱私與權限」中。",
    "offTitle": "AI 連線已關閉",
    "offBody": "請在「功能庫與側邊欄」中開啟，以查看與使用你自己的 AI 連線。你的連線與金鑰都會保留。",
    "turnOn": "開啟功能庫與側邊欄",
    "routing": "預設供應商",
    "fallbacks": "備用供應商",
    "none": "無"
  }
};

export const settingsCenterJa: SettingsCenterMessages = {
  "official": {"intro": "AI 接続のオン・オフにかかわらず使えます。", "manage": "プラン、上限、定期レビューはウェブサイトで"},
  "tabsLabel": "設定のカテゴリ",
  "optional": {
    "title": "オプション機能",
    "open": "開く",
    "saving": "保存中…",
    "saved": "保存しました。",
    "stale": "別のデバイスで変更されました。現在の設定を表示しています。変更したい場合はもう一度お試しください。",
    "failed": "保存できませんでした。何も変更されていません。",
    "offline": "変更するにはインターネットに接続してください。この設定はアカウントに保存されます。",
    "unsupported": "お使いの BillieWeather ウェブサイトはこの設定にまだ対応していません。",
    "helpOn": "オン：ご自身の接続を、選んだ場所で使えます。オフにしても接続とキーはすべて保持されます。",
    "helpOff": "オフ：ご自身の接続とキーは保持されますが使われません。それらを使うよう設定したタスクは、オンに戻すまで停止します。BillieWeather AI に設定したタスクと AI インサイトはそのまま動作します。"
  },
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
  "appearanceDevice": "このデバイスにのみ保存されます。ほかのデバイスはそれぞれの外観を保ちます。",
  "aiPage": {
    "intro": "ご自身の AI アカウント、ローカルモデルとエージェント、そしてそれらの間でのリクエストの振り分け。任意の機能です。BillieWeather AI と AI インサイトはこれがなくても使えます。",
    "cliNote": "Claude Code や Codex CLI などのコマンドラインエージェントはまだ接続できません。ChatGPT、Claude、Codex のプランでのサインインはほかのアプリでは使えません。",
    "localNote": "ローカルモデルには、このデバイスではなく BillieWeather ウェブサイトを実行しているコンピューターから接続します。",
    "manage": "ウェブサイトで接続を管理",
    "privacy": "AI のデータアクセスは「プライバシーと権限」にあります。",
    "offTitle": "AI 接続はオフです",
    "offBody": "ご自身の AI 接続を確認して使うには「機能とサイドバー」でオンにしてください。接続とキーは保持されています。",
    "turnOn": "機能とサイドバーを開く",
    "routing": "既定のプロバイダー",
    "fallbacks": "フォールバック",
    "none": "なし"
  }
};

export const settingsCenterKo: SettingsCenterMessages = {
  "official": {"intro": "AI 연결을 켜든 끄든 사용할 수 있습니다.", "manage": "웹사이트에서 요금제, 한도, 정기 검토 관리"},
  "tabsLabel": "설정 분류",
  "optional": {
    "title": "선택 기능",
    "open": "열기",
    "saving": "저장 중…",
    "saved": "저장했습니다.",
    "stale": "다른 기기에서 변경되었습니다. 현재 설정을 표시합니다. 그래도 바꾸려면 다시 시도하세요.",
    "failed": "저장할 수 없습니다. 아무것도 바뀌지 않았습니다.",
    "offline": "변경하려면 인터넷에 연결하세요. 이 설정은 계정에 저장됩니다.",
    "unsupported": "사용 중인 BillieWeather 웹사이트는 아직 이 설정을 지원하지 않습니다.",
    "helpOn": "켜짐: 선택한 곳에서 내 연결을 사용할 수 있습니다. 꺼도 모든 연결과 키는 보관됩니다.",
    "helpOff": "꺼짐: 내 연결과 키는 보관되지만 사용되지 않습니다. 이를 사용하도록 설정한 작업은 다시 켤 때까지 멈추며, BillieWeather AI로 설정한 작업과 AI 인사이트는 계속 작동합니다."
  },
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
  "appearanceDevice": "이 기기에만 저장됩니다. 다른 기기는 각자의 모양을 유지합니다.",
  "aiPage": {
    "intro": "내 AI 계정, 로컬 모델과 에이전트, 그리고 이들 사이의 요청 라우팅입니다. 선택 기능이며, BillieWeather AI와 AI 인사이트는 이것 없이도 작동합니다.",
    "cliNote": "Claude Code, Codex CLI 같은 명령줄 에이전트는 아직 연결할 수 없습니다. ChatGPT, Claude, Codex 요금제 로그인은 다른 앱에서 사용할 수 없습니다.",
    "localNote": "로컬 모델은 이 기기가 아니라 BillieWeather 웹사이트를 실행하는 컴퓨터에서 접속합니다.",
    "manage": "웹사이트에서 연결 관리",
    "privacy": "AI 데이터 접근은 '개인정보 및 권한'에 있습니다.",
    "offTitle": "AI 연결이 꺼져 있습니다",
    "offBody": "내 AI 연결을 보고 사용하려면 '기능 및 사이드바'에서 켜세요. 연결과 키는 보관되어 있습니다.",
    "turnOn": "기능 및 사이드바 열기",
    "routing": "기본 제공업체",
    "fallbacks": "대체 제공업체",
    "none": "없음"
  }
};

export const settingsCenterEs: SettingsCenterMessages = {
  "official": {"intro": "Funciona tanto si Conexiones de IA está activado como si no.", "manage": "Plan, límites y revisión programada en el sitio web"},
  "tabsLabel": "Categorías de ajustes",
  "optional": {
    "title": "Funciones opcionales",
    "open": "Abrir",
    "saving": "Guardando…",
    "saved": "Guardado.",
    "stale": "Se cambió en otro dispositivo. Se muestra el ajuste actual; inténtalo de nuevo si aún quieres cambiarlo.",
    "failed": "No se pudo guardar. No se cambió nada.",
    "offline": "Conéctate a internet para cambiarlo. Se guarda en tu cuenta.",
    "unsupported": "Tu sitio web de BillieWeather todavía no ofrece este ajuste.",
    "helpOn": "Activado: tus conexiones se usan donde las elegiste. Al desactivarlo se conservan todas las conexiones y claves.",
    "helpOff": "Desactivado: tus conexiones y claves se conservan pero no se usan. Las tareas configuradas con ellas se detienen hasta que lo actives; las tareas con BillieWeather AI y AI Insight siguen funcionando."
  },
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
  "appearanceDevice": "Se guarda solo en este dispositivo; tus otros dispositivos conservan su propia apariencia.",
  "aiPage": {
    "intro": "Tus propias cuentas de IA, modelos y agentes locales, y cómo se reparten las solicitudes entre ellos. Es opcional: BillieWeather AI y AI Insight funcionan sin ellas.",
    "cliNote": "Todavía no se pueden conectar agentes de línea de comandos como Claude Code o Codex CLI, y los inicios de sesión con planes de ChatGPT, Claude o Codex no están permitidos en otras apps.",
    "localNote": "Los modelos locales se alcanzan desde el ordenador que ejecuta el sitio web de BillieWeather, no desde este dispositivo.",
    "manage": "Gestionar conexiones en el sitio web",
    "privacy": "El acceso de la IA a los datos está en Privacidad y permisos.",
    "offTitle": "Conexiones de IA está desactivado",
    "offBody": "Actívalo en Funciones y barra lateral para ver y usar tus propias conexiones de IA. Tus conexiones y claves se conservan.",
    "turnOn": "Abrir Funciones y barra lateral",
    "routing": "Proveedor predeterminado",
    "fallbacks": "Respaldos",
    "none": "Ninguno"
  }
};
