import { BrainGlyph18 } from "@/components/icons/nucleo";
import { SETTINGS_TABS, type SettingsTab } from "@/components/settings/SettingsNavigation";

/// The Brain's page in the app's Settings.
export const BRAIN = "brain" as SettingsTab;

/// Listed with the app's own pages, so its sidebar, keys and both searches find it.
const tabs = SETTINGS_TABS as unknown as { id: SettingsTab; label: string; Icon: unknown; group: string; rows: string[] }[];
if (!tabs.some(tab => tab.id === BRAIN)) tabs.splice(tabs.findIndex(tab => tab.id === "skills") + 1, 0, {
  id: BRAIN, label: "Brain settings", Icon: BrainGlyph18, group: "Agent",
  rows: ["Projects", "Pages", "Plan", "Brain Atom", "File new items", "Draft empty sections", "Watch for conflicts", "Writing facts on your plan", "Who can do what", "Changes", "Export", "Delete the Brain"],
});
