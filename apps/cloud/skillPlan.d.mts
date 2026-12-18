export type Versions = Record<string, string>;
export type Manifest = { versions: Versions; blocked: string[] };
export type Change = { key: string; push: boolean; previous: string | null; version: string | null };
export function planSkills(primary: Manifest, other: Manifest, base: Versions): {
  changes: Change[]; agreed: Versions; blocked: string[];
};
