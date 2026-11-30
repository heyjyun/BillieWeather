import type { ReactNode } from "react";

export function AnimatedLoading() {
  return <span className="bw-dots" aria-hidden="true"><i /><i /><i /></span>;
}
export function StatusIndicator({ children }: {children: ReactNode}) {
  return <span className="bw-operation-status" role="status"><AnimatedLoading />{children}</span>;
}
