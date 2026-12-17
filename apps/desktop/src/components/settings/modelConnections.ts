export type Draft = {
  name: string;
  provider: string;
  baseUrl: string;
  apiKey: string;
  headers: { name: string; value: string }[];
  models: string[];
};
export type Connection = Omit<Draft, "apiKey" | "headers"> & {
  id: string;
  headerNames: string[];
  enabled: boolean;
};
export type ModelState = {
  admin: boolean;
  personal: Connection[];
  organization: Connection[];
  allowPersonal: boolean;
  allowOverride: boolean;
  spread: boolean;
  fallback: "next" | "stop";
  override: "next" | "stop" | null;
  disabled: string[];
};
export type Action =
  | { op: "save"; scope: "personal" | "organization"; id?: string; draft: Draft }
  | { op: "move" | "remove" | "toggle"; id: string; direction?: number }
  | { op: "policy"; patch: Partial<Pick<ModelState, "allowPersonal" | "allowOverride" | "spread" | "fallback" | "override" | "disabled">> };
