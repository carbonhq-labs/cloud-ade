import { useTranslate } from "@/lib/i18n";
import { Cloud, Server } from "lucide-react";
import { serverName } from "@/lib/servers";
import { LOCAL } from "@/lib/transport";
import { atomServer } from "./atomServers";
import type { Atom } from "./types";

/// Where an Atom lives, for one that is not on this machine.
export default function AtomMachine({ atom }: { atom: Pick<Atom, "folder"> }) {
  const tr = useTranslate();
  const server = atomServer(atom);
  if (server === LOCAL) return null;
  const cloud = server.startsWith("cloud-");
  const Icon = cloud ? Cloud : Server;
  return <Icon role="img" aria-label={tr("On {{0}}", cloud ? "Cloud" : serverName(server))} className="size-3 shrink-0 text-muted-foreground" />;
}
