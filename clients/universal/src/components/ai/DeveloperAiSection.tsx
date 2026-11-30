// Settings › Features & Sidebar › AI Connections (Mac Dev App only; loaded dynamically behind
// DEVELOPER_AI). A device-local switch: never synced, never sent to the server.
import { useAccount } from "../../hooks/useAccount";
import { useAiDevCopy } from "../../i18n/aiDev";
import { useDeveloperAiSwitch } from "./devSwitch";

export default function DeveloperAiSection({ openPage }: { openPage?: () => void }) {
  const x = useAiDevCopy();
  const { account, offline } = useAccount();
  const [on, setOn] = useDeveloperAiSwitch();
  return (
    <section className="bw-panel" id="settings-developer-ai" aria-labelledby="settings-developer-ai-heading" data-developer-ai="settings">
      <h2 id="settings-developer-ai-heading">{x.switch.title}</h2>
      <p className="bw-caption"><strong>{x.badge}</strong></p>
      <ul className="bw-settings-capabilities">
        <li data-enabled={on}>
          <div>
            <strong id="developer-ai-switch-name">{x.switch.title}</strong>
            <p className="bw-caption" id="developer-ai-switch-desc">{x.switch.body}</p>
          </div>
          <div className="bw-db-actions">
            {(on || (account?.developmentOperator && !offline)) && openPage && <button type="button" className="bw-link-button" onClick={openPage}>{x.switch.open}</button>}
            <button type="button" className={`bw-switch${on ? " is-on" : ""}`} role="switch" aria-checked={on}
              aria-labelledby="developer-ai-switch-name" aria-describedby="developer-ai-switch-desc" onClick={() => setOn(!on)}>
              <span className="bw-switch-track" aria-hidden="true"><span className="bw-switch-thumb" /></span>
            </button>
          </div>
        </li>
      </ul>
    </section>
  );
}
