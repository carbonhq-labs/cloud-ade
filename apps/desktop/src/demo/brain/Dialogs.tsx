import { Dialog } from "@/components/ui/dialog";
import { useBrain } from "./store";
import AddSource from "./AddSource";
import Website from "./Website";
import Knowledge from "./Knowledge";
import FolderSync from "./FolderSync";
import CanvasSync from "./CanvasSync";
import SpacesSync from "./SpacesSync";
import ImportMemory from "./ImportMemory";
import { ConnectApp, ChooseScope } from "./ConnectApp";
import ConnectTool from "./ConnectTool";
import ItemSheet from "./ItemSheet";
import Keeper from "./Keeper";
import Writer from "./Writer";
import SearchPalette from "./SearchPalette";
import BuyPages from "./BuyPages";
import PersonSheet from "./PersonSheet";

function Content() {
  const { dialog } = useBrain();
  if (!dialog) return null;
  switch (dialog.kind) {
    case "add": return <AddSource key={dialog.customers ? "customers" : "all"} customers={dialog.customers} />;
    case "website": return <Website initial={dialog.url} />;
    case "knowledge": return <Knowledge {...dialog} />;
    case "folder": return <FolderSync />;
    case "spaces": return <SpacesSync />;
    case "canvases": return <CanvasSync />;
    case "import": return <ImportMemory />;
    case "app": return <ConnectApp key={dialog.service} service={dialog.service} customers={dialog.customers} />;
    case "scope": return <ChooseScope key={dialog.service} service={dialog.service} />;
    case "tool": return <ConnectTool initial={dialog.tool} />;
    case "item": return <ItemSheet key={dialog.id} id={dialog.id} quote={dialog.quote} />;
    case "writer": return <Writer />;
    case "keeper": return <Keeper />;
    case "search": return <SearchPalette />;
    case "pages": return <BuyPages />;
    case "person": return <PersonSheet key={dialog.id} id={dialog.id} />;
  }
}

export default function Dialogs() {
  const { dialog, open } = useBrain();
  return <Dialog open={!!dialog} onOpenChange={next => { if (!next) open(null); }}><Content /></Dialog>;
}
