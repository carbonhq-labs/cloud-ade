export const PROFILE_ICONS = [
  "squares", "briefcase", "home", "user", "users", "folder", "code", "command",
  "trophy", "flag", "star", "heart", "fire", "moon", "sun", "globe",
  "rocket", "beaker", "academic", "book", "bookmark", "building", "camera", "chart",
  "cloud", "cube", "gift", "map", "music", "film", "lightbulb", "shield",
] as const;

export const PROFILE_COLORS = [
  { id: "gray", label: "Graphite" },
  { id: "red", label: "Red" },
  { id: "orange", label: "Orange" },
  { id: "green", label: "Green" },
  { id: "teal", label: "Teal" },
  { id: "blue", label: "Blue" },
  { id: "purple", label: "Violet" },
  { id: "pink", label: "Pink" },
] as const;

export const PROFILE_ICON_LABELS: Record<(typeof PROFILE_ICONS)[number], string> = {
  squares: "Grid", briefcase: "Briefcase", home: "Home", user: "Person", users: "Team",
  folder: "Folder", code: "Code", command: "Terminal", trophy: "Trophy", flag: "Flag",
  star: "Star", heart: "Heart", fire: "Fire", moon: "Moon", sun: "Sun", globe: "Globe",
  rocket: "Rocket", beaker: "Beaker", academic: "Academic cap", book: "Book",
  bookmark: "Bookmark", building: "Office", camera: "Camera", chart: "Bar chart",
  cloud: "Cloud", cube: "Cube", gift: "Gift", map: "Map", music: "Music",
  film: "Film", lightbulb: "Light bulb", shield: "Shield",
};

export type ProfileAppearance = {
  icon: (typeof PROFILE_ICONS)[number];
  color: (typeof PROFILE_COLORS)[number]["id"];
};

export const DEFAULT_PROFILE_APPEARANCE: ProfileAppearance = { icon: "folder", color: "gray" };
