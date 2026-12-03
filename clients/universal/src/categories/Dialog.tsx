// A minimal, self-contained version of clients/universal/src/components/common.tsx's InlineDialog
// convention (role="dialog"/"alertdialog", no overlay/backdrop, Escape cancels, focus moves in) — not
// imported directly because that module pulls in the Tauri app's useFinance/useI18n context, which has
// no provider on this standalone website bundle (see CategoriesPage.tsx's header comment). Same idea,
// own tiny implementation, so the website and the desktop app's "Manage Categories & Tags" read as the
// same kind of panel without sharing code that assumes an app shell.
import { useEffect, useRef, type ReactNode } from "react";

export function InlineDialog({ role = "dialog", label, className, onCancel, children }: {
  role?: "dialog" | "alertdialog"; label: string; className?: string; onCancel: () => void; children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div ref={ref} className={className ?? "bw-panel"} role={role} aria-label={label} tabIndex={-1}
      onKeyDown={(event) => { if (event.key === "Escape") { event.stopPropagation(); onCancel(); } }}>
      {children}
    </div>
  );
}
