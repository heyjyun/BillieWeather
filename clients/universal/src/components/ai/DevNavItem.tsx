// The sidebar entry for AI Connections (Mac Dev App only; loaded dynamically behind DEVELOPER_AI).
import { ModuleIcon } from "../ModuleIcon";
import { useAiDevCopy } from "../../i18n/aiDev";

export default function DevNavItem({ active, collapsed, open }: { active: boolean; collapsed: boolean; open: () => void }) {
  const x = useAiDevCopy();
  return (
    <li>
      <button type="button" className={active ? "bw-nav-item is-active" : "bw-nav-item"} title={collapsed ? x.nav : undefined}
        aria-current={active ? "page" : undefined} data-developer-ai="nav" onClick={open}>
        <ModuleIcon name="plug" /><span>{x.nav}</span>
      </button>
    </li>
  );
}
