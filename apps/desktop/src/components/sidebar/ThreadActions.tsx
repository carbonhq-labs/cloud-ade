import { useTranslate } from "@/lib/i18n";
import { createContext, useContext, useState } from "react";
import { ArrowUpRight, Atom, BellOff, Check, FolderInput, FolderPlus, Link2, Monitor, RotateCw, Share2, Hash, SquarePen, Tag } from "lucide-react";
import {
  ContextMenuItem as Item, ContextMenuSub, ContextMenuSubContent, ContextMenuSubTrigger,
} from "@/components/ui/context-menu";
import { DropdownMenuClass } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { organize } from "@/lib/taskOptions";
import { referenceHref } from "@/lib/board/context";
import { invoke, LOCAL, serverOfPath } from "@/lib/transport";
import type { ThreadView } from "@/hooks/useThreadView";
import type { SessionIndexItem } from "@/types/events";
import { useWorkspacePreview } from "@/components/WorkspacePreview";
import { WorkspaceData } from "../workspace/data";
import { atomServer } from "../atoms/atomServers";
import { NameDialog } from "./ThreadHeader";

type Action = "rename" | "folder" | "tag";
type Actions = {
  grouping: ThreadView["grouping"];
  edit: (item: SessionIndexItem, action: Action) => void;
  onTransform?: (item: SessionIndexItem) => void;
  onOpenTab?: (id: string) => void;
  onError?: (error: string) => void;
};

const Context = createContext<Actions | null>(null);

export function ThreadActions({ children, ...actions }: Omit<Actions, "edit"> & { children: React.ReactNode }) {
  const [dialog, setDialog] = useState<{ item: SessionIndexItem; action: Action }>();
  const save = async (name: string) => {
    if (!dialog) return;
    const { item: { sessionId }, action } = dialog;
    if (action === "rename") return invoke<void>("rename_session", { sessionId, title: name });
    const current = actions.grouping.labels[sessionId];
    if (action === "folder") organize(sessionId, { ...current, folders: [name] });
    else organize(sessionId, { ...current, tags: [...new Set([...(current?.tags ?? []), name])] });
  };
  return (
    <Context.Provider value={{ ...actions, edit: (item, action) => setDialog({ item, action }) }}>
      {children}
      {dialog && <NameDialog title={{ rename: "Rename thread", folder: "New folder", tag: "New tag" }[dialog.action]}
        initial={dialog.action === "rename" ? dialog.item.title : ""} onClose={() => setDialog(undefined)} onSave={save} />}
    </Context.Provider>
  );
}

export function ThreadMenuItems({ item, pin }: { item: SessionIndexItem; pin: React.ReactNode }) {
  const tr = useTranslate();
  const actions = useContext(Context);
  const workspace = useContext(WorkspaceData);
  const assign = useWorkspacePreview()?.onAssign?.(item);
  const menuClass = useContext(DropdownMenuClass);
  if (!actions) return null;
  const { grouping, onOpenTab, edit, onTransform, onError } = actions;
  const id = item.sessionId;
  const local = serverOfPath(item.cwd) === LOCAL;
  const owners = workspace?.act && !item.archived && !item.parentSessionId
    ? workspace.atoms.filter(atom => !atom.moving && atom.sessionId !== id && atomServer(atom) === serverOfPath(item.cwd)) : [];
  const labels = grouping.labels[id];
  const tags = new Set(Object.values(grouping.labels).flatMap(l => l.tags));
  const submenu = cn(menuClass, "max-h-72 w-48 overflow-y-auto [&_[role=menuitem]]:text-ui");
  return <>
    <Item disabled><Share2 />{tr("Share")}</Item>
    <Item disabled><BellOff />{tr("Unsubscribe")}</Item>
    <Item disabled={!onOpenTab || item.archived} onSelect={() => onOpenTab?.(id)}><ArrowUpRight />{tr("Open in new tab")}</Item>
    {pin}
    <ContextMenuSub>
      <ContextMenuSubTrigger><FolderInput />{tr("Move to")}</ContextMenuSubTrigger>
      <ContextMenuSubContent className={submenu}>
        <Item onSelect={() => edit(item, "folder")}><FolderPlus />{tr("New folder")}</Item>
        {labels?.folders.length > 0 && <Item onSelect={() => organize(id, { ...labels, folders: [] })}>{tr("No folder")}</Item>}
        {grouping.folders.map(name => (
          <Item key={name} onSelect={() => organize(id, { ...labels, folders: [name] })}>
            <span className="truncate">{name}</span>{labels?.folders.includes(name) && <Check className="ml-auto" />}
          </Item>
        ))}
      </ContextMenuSubContent>
    </ContextMenuSub>
    <ContextMenuSub>
      <ContextMenuSubTrigger><Tag />{tr("Tags")}</ContextMenuSubTrigger>
      <ContextMenuSubContent className={submenu}>
        <Item onSelect={() => edit(item, "tag")}><Tag />{tr("New tag")}</Item>
        {[...tags].map(name => {
          const selected = labels?.tags.includes(name);
          return <Item key={name} onSelect={() => organize(id, {
            ...labels, tags: selected ? labels.tags.filter(tag => tag !== name) : [...(labels?.tags ?? []), name],
          })}><span className="truncate">{name}</span>{selected && <Check className="ml-auto" />}</Item>;
        })}
      </ContextMenuSubContent>
    </ContextMenuSub>
    {owners.length > 0 && <ContextMenuSub>
      <ContextMenuSubTrigger><Atom/>{tr("Add to Atom")}</ContextMenuSubTrigger>
      <ContextMenuSubContent className={submenu}>
        {owners.map(atom => <Item key={atom.id} onSelect={() => void workspace?.act?.("atom_assign",
          { id: atom.id, sessionId: id, add: true }, atomServer(atom)).catch(e => workspace.error(String(e)))}>
          {atom.name}
        </Item>)}
      </ContextMenuSubContent>
    </ContextMenuSub>}
    {assign && <Item onSelect={assign}><ArrowUpRight />{tr("Assign thread")}</Item>}
    <Item disabled={!onTransform || !local} onSelect={() => onTransform?.(item)}><Atom />{tr("Transform into Atom")}</Item>
    <Item onSelect={() => edit(item, "rename")}><SquarePen />{tr("Rename")}</Item>
    <Item disabled><RotateCw />{tr("Regenerate title")}</Item>
    <Item onSelect={() => void navigator.clipboard.writeText(referenceHref({ kind: "session", id })).catch(e => onError?.(String(e)))}>
      <Link2 />{tr("Copy link")}
    </Item>
  </>;
}

export function UnavailableThreadActions() {
  const tr = useTranslate();
  return <>
    <Item disabled><Monitor />{tr("Device access")}</Item>
    <Item disabled><Hash />Slack<span className="ml-auto">{tr("Not linked")}</span></Item>
  </>;
}
