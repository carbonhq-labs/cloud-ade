import "./bridge";
import ReactDOM from "react-dom/client";

import { TooltipProvider } from "@/components/ui/tooltip";
import Shell, { DEMOS } from "./Shell";
import { BrainProvider } from "./store";
import "../../App.css";

/// Opens the one connected Brain at the place a demo page asks about.
export function mountBrain(file: string) {
  const { page, settings } = DEMOS.find(demo => demo.file === file)!;
  ReactDOM.createRoot(document.getElementById("root")!).render(<TooltipProvider><BrainProvider start={page} settings={settings}><Shell /></BrainProvider></TooltipProvider>);
}
