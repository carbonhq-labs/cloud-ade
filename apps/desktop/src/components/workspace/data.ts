import { createContext } from "react";
import type { Atom } from "../atoms/types";
import type { Project, PullRequest, SessionIndexItem as Thread, SessionStatus } from "@/types/events";
import type { BranchMark } from "@/lib/pr";
import type { MachineProject } from "@/lib/projectMachines";

type Data = {
  userProfile?: import("@/lib/userProfile").UserProfile;
  accountName?: string;
  board?: import("@/lib/board/types").BoardOverview;
  work?: Map<string, import("./atomWork").Work>;
  pool?: ReturnType<typeof import("./useAtomPool").useAtomPool>;
  act?: import("@/hooks/useAtoms").ActOnAtom;
  drafts: import("@/hooks/useDrafts").Draft[];
  modelLabel: (item: Thread) => string;
  prefetch: (id: string) => void;
  projectPath: string | null;
  items: Thread[];
  atoms: Atom[];
  /// One record per checkout, for looking a path up exactly.
  projects: Project[];
  /// One record per project, whose name and icon every machine's threads share.
  machineProjects: MachineProject[];
  status: Record<string, SessionStatus>;
  prFor: (path: string, branch: string | null) => BranchMark | undefined;
  pullOwner: string | null;
  pulls: PullRequest[];
  files: string[];
  selected: string | null;
  error: (error: string) => void;
};
export const WorkspaceData = createContext<Data | null>(null);
