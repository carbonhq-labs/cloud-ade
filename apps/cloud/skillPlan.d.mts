export type Versions = Record<string, string>;
/** `covered` is the part of `blocked` whose skill syncs from another folder. */
export type Manifest = { versions: Versions; blocked: string[]; covered?: string[] };
export type Change = { key: string; push: boolean; previous: string | null; version: string | null };
export function linkTarget(key: string): string;
export function planSkills(primary: Manifest, other: Manifest, base: Versions): {
  changes: Change[]; agreed: Versions; blocked: string[];
};
