import { useTranslate } from "@/lib/i18n";
import { useEffect, useRef, useState } from "react";
import { formatBytes } from "@/lib/format";
import { invoke, isWebClient, LOCAL } from "@/lib/transport";

type Group = { count: number; cpu: number | null; memory: number };
type Reading = {
  cores: number;
  cpu: number | null;
  memory: [number, number];
  disk: [number, number] | null;
  bytesPerSecond: [number, number] | null;
  server: Group | null;
  children: Group;
};

const interval = 2000;
const capacity = 30;

function bytes(n: number) {
  if (n >= 1e12) return `${+(n / 1e12).toFixed(2)} TB`;
  if (n >= 1e9) return `${+(n / 1e9).toFixed(1)} GB`;
  return formatBytes(Math.round(n));
}

function percent(n: number | null) {
  if (n === null) return "—";
  if (n > 0 && n < 0.001) return "<0.1%";
  return `${+(n * 100).toFixed(1)}%`;
}

function Trend({ label, value, points, max = 1 }: {
  label: string;
  value: string;
  points: (number | null)[];
  max?: number;
}) {
  const path = points.map((n, i) => {
    if (n === null) return "";
    const x = 290 - (points.length - 1 - i) * 10;
    const y = 31 - Math.min(1, n / max) * 30;
    return i && points[i - 1] !== null ? `L${x},${y}` : `M${x},${y}h0`;
  }).join("");
  return <div className="flex flex-col gap-2">
    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
      <span className="font-medium">{label}</span>
      <span className="tabular-nums">{value}</span>
    </div>
    <svg aria-hidden="true" viewBox="0 0 290 32" preserveAspectRatio="none"
      className="h-9 w-full overflow-visible text-(--accent-mention)">
      <path d="M0 1H290M0 16H290M0 31H290" stroke="var(--hairline-strong)" vectorEffect="non-scaling-stroke" />
      <path d={path} fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
        strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  </div>;
}

function Details({ samples }: { samples: Reading[] }) {
  const tr = useTranslate();
  const current = samples[samples.length - 1];
  const { cpu, cores, memory, disk, bytesPerSecond, server, children } = current;
  const peak = Math.max(1, ...samples.flatMap(s => s.bytesPerSecond ?? []));
  return <div className="settings-card settings-rows">
    <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,15rem),1fr))] gap-x-7 gap-y-5">
      <Trend label={tr("CPU · {{0}} cores", cores)} value={percent(cpu)} points={samples.map(s => s.cpu)} />
      <Trend label="RAM" value={`${bytes(memory[0])} of ${bytes(memory[1])}`}
        points={samples.map(s => s.memory[0] / s.memory[1])} />
      {["Disk read", "Disk write"].map((label, i) => <Trend key={label} label={label}
        value={bytesPerSecond ? `${bytes(bytesPerSecond[i])}/s` : cpu === null ? "—" : "Unavailable"}
        points={samples.map(s => s.bytesPerSecond?.[i] ?? null)} max={peak} />)}
    </div>
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap justify-between gap-x-2">
        <span className="font-medium">{tr("System disk")}</span>
        <span className="tabular-nums">{disk ? tr("{{0}} free of {{1}}", bytes(disk[0]), bytes(disk[1])) : tr("Unavailable")}</span>
      </div>
      {disk && <div className="h-1.5 overflow-hidden rounded-md bg-foreground/10">
        <div className="h-full rounded-md bg-(--accent-mention)" style={{ width: `${100 * (1 - disk[0] / disk[1])}%` }} />
      </div>}
    </div>
    <div>
      <table className="w-full text-right tabular-nums">
        <thead className="text-muted-foreground"><tr>
          <th className="text-left font-normal">{tr("Process")}</th>
          <th className="font-normal">CPU</th>
          <th className="font-normal">RAM</th>
        </tr></thead>
        <tbody>
          <tr>
            <th className="pt-2 text-left font-medium">{tr("Carbon server")}</th>
            <td className="pt-2">{percent(server?.cpu ?? null)}</td>
            <td className="pt-2">{server ? bytes(server.memory) : "—"}</td>
          </tr>
          <tr>
            <th className="pt-2 text-left font-medium">{tr("Child processes (")}{children.count})</th>
            <td className="pt-2">{percent(children.cpu)}</td>
            <td className="pt-2">{bytes(children.memory)}</td>
          </tr>
        </tbody>
      </table>
      <p className="mt-2 text-xs text-muted-foreground">
        {tr("Includes agents and tools started by the server. CPU is a share of all cores. Shared memory may count more than once.")}
      </p>
    </div>
  </div>;
}

export default function ResourceSettings() {
  const tr = useTranslate();
  const section = useRef<HTMLElement>(null);
  const [samples, setSamples] = useState<Reading[]>([]);
  const [failed, setFailed] = useState(false);
  const web = isWebClient();

  useEffect(() => {
    if (web || !section.current) return;
    let inView = false;
    let active = false;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout>;
    async function poll(epoch: number, reset: boolean) {
      const reading = await invoke<Reading | null>("resource_usage", { reset }, LOCAL).catch(() => null);
      if (epoch !== generation) return;
      setFailed(!reading);
      if (reading) {
        setSamples(old => reading.cpu === null || reset ? [reading] : [...old.slice(1 - capacity), reading]);
      }
      timer = setTimeout(() => void poll(epoch, !reading), interval);
    }
    function sync() {
      const visible = inView && !document.hidden;
      if (visible === active) return;
      active = visible;
      generation++;
      clearTimeout(timer);
      if (active) void poll(generation, true);
    }
    const observer = new IntersectionObserver(([entry]) => {
      inView = entry.isIntersecting;
      sync();
    });
    observer.observe(section.current);
    document.addEventListener("visibilitychange", sync);
    return () => {
      generation++;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", sync);
      observer.disconnect();
    };
  }, [web]);

  return <section ref={section} className="settings-section" data-setting="Resource usage">
    <header>
      <h2>{tr("Resource usage")}</h2>
      <p className="mt-1 text-ui text-muted-foreground">{web ? tr("Open the desktop app to see local resource usage.") :
        tr("The last minute on this device. Readings stay in memory and pause when hidden.")}</p>
    </header>
    {!web && (failed || !samples.length
      ? <p role="status" className="settings-card settings-source text-muted-foreground">
          {failed ? tr("Resource usage is unavailable. Retrying…") : tr("Measuring resource usage…")}
        </p>
      : <Details samples={samples} />)}
  </section>;
}
