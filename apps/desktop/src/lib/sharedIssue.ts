import { useSyncExternalStore } from "react";
import { channel } from "@/lib/channel";

type Asked = { workspace: string; id: string };
const changed = channel<void>();
let asked: Asked | null = null;

/// A workspace issue to open. Held until the issue list takes it, since the Issues page may still be loading.
export function openSharedIssue(issue: Asked | null) {
  asked = issue;
  changed.emit();
}
export const useAskedIssue = () => useSyncExternalStore(changed.subscribe, () => asked);
