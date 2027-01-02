import { useId, useState } from "react";
import { Minus, Plus, RotateCcw, Undo2 } from "lucide-react";
import { Input } from "@/components/ui/input";
import { HeaderIconButton as Icon } from "@/components/layout/IssueTabs";

const colors = ["#92aaff", "#f7b672", "#75dbbe"];
export const initialFlow = [
  { x: 138, y: 112, label: "Read task.json", note: "2 messages" },
  { x: 368, y: 214, label: "Review HTTP 429", note: "Retry-After" },
  { x: 598, y: 316, label: "Run retry tests", note: "Keep API unchanged" },
];
export type Flow = typeof initialFlow;
type Node = Flow[number];

function connector(a: Node, b: Node) {
  const x = (a.x + b.x) / 2;
  return `M${a.x} ${a.y} C${x} ${a.y} ${x} ${b.y} ${b.x} ${b.y}`;
}

export function FlowDrawing({ nodes, selected, pick, move }: {
  nodes: Flow; selected?: number; pick?: (i: number) => void; move?: (i: number, x: number, y: number) => void;
}) {
  const grid = useId();
  return <svg viewBox="0 0 736 428" xmlns="http://www.w3.org/2000/svg" aria-label="Retry flow" className="w-full touch-none select-none">
    <defs><pattern id={grid} width="18" height="18" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.2" fill="#373844"/></pattern></defs>
    <rect width="736" height="428" fill="#17181e"/>
    <rect width="736" height="428" fill={`url(#${grid})`}/>
    {nodes.slice(1).map((b, i) => <path key={i} d={connector(nodes[i], b)} stroke={colors[i]} strokeWidth="3" fill="none"/>)}
    {nodes.map(({ x, y, label, note }, i) => <g key={i} transform={`translate(${x} ${y})`}
      style={{ cursor: pick ? "move" : undefined }} role={pick && "button"} tabIndex={pick && 0} aria-label={label} onKeyDown={event => {
        if (event.key === "Enter" || event.key === " ") pick?.(i);
      }} onPointerDown={pick && (event => { pick(i); event.currentTarget.setPointerCapture(event.pointerId); })}
      onPointerMove={event => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        const matrix = event.currentTarget.ownerSVGElement?.getScreenCTM();
        if (!matrix) return;
        const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
        move?.(i, Math.max(108, Math.min(628, point.x)), Math.max(58, Math.min(370, point.y)));
      }}>
      <rect x="-103" y="-52" width="206" height="104" rx="18" fill="#242630" stroke={colors[i]} strokeWidth={selected === i ? 4 : 1.5}/>
      <text x="-84" y="-22" fill={colors[i]} fontSize="14" fontFamily="monospace">0{i + 1}</text>
      <text x="-84" y="6" fill="#fff" fontSize="18" fontFamily="system-ui" fontWeight="600" textLength={label.length > 16 ? 168 : undefined} lengthAdjust="spacingAndGlyphs">{label}</text>
      <text x="-84" y="32" fill="#b0b2bd" fontSize="15" fontFamily="system-ui">{note}</text>
    </g>)}
  </svg>;
}

export function FlowEditor({ nodes, change }: { nodes: Flow; change: (nodes: Flow) => void }) {
  const [selected, select] = useState(0);
  const [zoom, scale] = useState(1);
  const [undo, remember] = useState<Flow>();
  const edit = (index: number, patch: Partial<Node>) => change(nodes.map((n, i) => i === index ? { ...n, ...patch } : n));
  return <div className="flex min-h-0 flex-1 flex-col">
    <div className="crew-header flex items-center gap-1 border-b border-hairline p-2">
      <span className="mr-auto px-2 font-medium">Retry flow</span>
      {undo && <Icon label="Undo canvas edit" onClick={() => { change(undo); remember(undefined); }}><Undo2/></Icon>}
      <Icon label="Zoom out" onClick={() => scale(Math.max(.5, zoom - .25))}><Minus/></Icon>
      <button className="w-12 text-xs tabular-nums" onClick={() => scale(1)}>{zoom * 100}%</button>
      <Icon label="Zoom in" onClick={() => scale(Math.min(3, zoom + .25))}><Plus/></Icon>
      <Icon label="Reset flow" onClick={() => { remember(nodes); change(initialFlow); scale(1); }}><RotateCcw/></Icon>
    </div>
    <div className="min-h-0 flex-1 overflow-auto bg-[#17181e]">
      <div className="mx-auto flex min-h-full items-center" style={{ width: zoom * 100 + "%" }}>
        <FlowDrawing nodes={nodes} selected={selected} pick={i => { remember(nodes); select(i); }} move={(i,x,y) => edit(i,{ x,y })}/>
      </div>
    </div>
    <label className="flex items-center gap-3 p-3">Label
      <Input value={nodes[selected].label} maxLength={26} onFocus={() => remember(nodes)} onChange={e => edit(selected, { label: e.target.value })}/>
    </label>
  </div>;
}
