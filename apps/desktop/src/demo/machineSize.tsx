import { useState } from "react";
import ReactDOM from "react-dom/client";
import TaskControls from "@/components/composer/TaskControls";
import { Button } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import DemoThemeBar from "@/demo/ThemeBar";
import type { TaskOptions } from "@/lib/taskOptions";
import type { Overview, Workspace } from "@/lib/workspaceCloud";
import "../App.css";

// The service's own list, in apps/cloud/plans.mjs.
const sizes: Overview["sizes"] = [
  { id: "small", cpu: 1, ram: 4, weight: 1, plan: "plus" },
  { id: "default", cpu: 2, ram: 8, weight: 2, plan: "plus" },
  { id: "large", cpu: 4, ram: 16, weight: 4, plan: "plus" },
  { id: "xlarge", cpu: 8, ram: 32, weight: 12, plan: "pro" },
  { id: "xxlarge", cpu: 16, ram: 64, weight: 24, plan: "max" },
];
const fleets = { off: [], two: ["small", "default"], four: ["small", "default", "large", "xlarge"] } as Record<string, string[]>;

function Choices({ value, pick, options }: { value: string; pick: (id: string) => void; options: Record<string, string> }) {
  return <div className="flex gap-2">{Object.entries(options).map(([id, label]) => <Button key={id} size="sm" aria-pressed={value === id}
    variant={value === id ? "default" : "outline"} onClick={() => pick(id)}>{label}</Button>)}</div>;
}

function Demo() {
  const [fleet, setFleet] = useState("two");
  const [plan, setPlan] = useState("plus");
  const [options, setOptions] = useState<TaskOptions>({ cloud: true });
  const w = { id: "team", name: "Studio", owner: true, plan, projects: [], machines: [], members: [] } as unknown as Workspace;
  const overview = { user: { id: "sam" }, privateTasks: true, workspaces: [w],
    sizes: sizes.map(s => ({ ...s, available: fleets[fleet].includes(s.id) })) } as unknown as Overview;
  return <div className="flex flex-col items-center gap-6 p-12">
    <Choices value={fleet} pick={setFleet} options={{ off: "Cloud off", two: "Two sizes", four: "Four sizes" }} />
    <Choices value={plan} pick={setPlan} options={{ plus: "Plus", pro: "Pro", max: "Max" }} />
    <TaskControls options={options} change={next => setOptions(now => ({ ...now, ...next }))} overview={overview} w={w}
      onBase={() => {}} onMcp={() => {}} />
    <p className="text-sm text-muted-foreground">Picked: {options.size ?? "default for the project"}</p>
  </div>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <TooltipProvider><Demo /><DemoThemeBar /></TooltipProvider>);
