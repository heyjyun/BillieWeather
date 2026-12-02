// Strings for the voice input mic button (components/VoiceInputButton.tsx), shared by the NLP
// Command Bar and Ask Billie. Kept separate from i18n/command.ts and i18n/askBillie.ts (both of
// which live in packages under active development) so this feature does not depend on either.
import { useI18n, type Locale } from "./index";

export interface VoiceCopy {
  start: string;
  listening: string;
  stop: string;
  denied: string;
  error: string;
}

const en: VoiceCopy = {
  start: "Voice input",
  listening: "Listening… tap to stop",
  stop: "Stop and send",
  denied: "Microphone access was denied. Enable it in system settings to use voice input.",
  error: "Voice input could not understand that. Please try again or type instead.",
};

const es: VoiceCopy = {
  start: "Entrada de voz",
  listening: "Escuchando… toca para detener",
  stop: "Detener y enviar",
  denied: "Se denegó el acceso al micrófono. Actívalo en la configuración del sistema para usar la entrada de voz.",
  error: "No se entendió la entrada de voz. Inténtalo de nuevo o escribe en su lugar.",
};

const ja: VoiceCopy = {
  start: "音声入力",
  listening: "聞き取り中…タップで停止",
  stop: "停止して送信",
  denied: "マイクへのアクセスが拒否されました。音声入力を使うにはシステム設定で許可してください。",
  error: "音声入力を認識できませんでした。もう一度試すか、入力してください。",
};

const ko: VoiceCopy = {
  start: "음성 입력",
  listening: "듣는 중… 탭하여 중지",
  stop: "중지하고 보내기",
  denied: "마이크 접근이 거부되었습니다. 음성 입력을 사용하려면 시스템 설정에서 허용하세요.",
  error: "음성 입력을 이해하지 못했습니다. 다시 시도하거나 입력해 주세요.",
};

const zhCN: VoiceCopy = {
  start: "语音输入",
  listening: "正在聆听…点按可停止",
  stop: "停止并发送",
  denied: "麦克风访问被拒绝。请在系统设置中允许访问以使用语音输入。",
  error: "无法识别语音输入，请重试，或改为手动输入。",
};

const zhTW: VoiceCopy = {
  start: "語音輸入",
  listening: "正在聆聽…點一下可停止",
  stop: "停止並傳送",
  denied: "麥克風存取被拒絕。請在系統設定中允許存取以使用語音輸入。",
  error: "無法辨識語音輸入，請重試，或改為手動輸入。",
};

export const voiceMessages: Record<Locale, VoiceCopy> = { en, es, ja, ko, "zh-CN": zhCN, "zh-TW": zhTW };

export function useVoiceCopy(): VoiceCopy {
  const { locale } = useI18n();
  return voiceMessages[locale] ?? en;
}
