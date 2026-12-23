import { useEffect, useRef, useState } from "react";
import { CloudUpload, Image, SquarePen, X } from "lucide-react";
import { useSyncStatus } from "@/hooks/useAppearanceSync";
import { useBackdrop, useIntensity } from "@/lib/viewPreferences";
import { accountImage, changeWallpaper, readImage, useWallpaper } from "@/lib/wallpapers";
import { request } from "@/lib/workspaceCloud";
import { SelectField } from "../ui/select-field";
import { ButtonBase } from "@/components/ui/button";
import SettingRow from "./SettingRow";

export default function BackgroundSettings() {
  const { owner } = useSyncStatus();
  return <Background key={owner} owner={owner} />;
}

function Background({ owner }: { owner: string }) {
  const [effect, setEffect] = useBackdrop();
  const [intensity, setIntensity] = useIntensity();
  const current = useWallpaper();
  const input = useRef<HTMLInputElement>(null);
  const [items, setItems] = useState<{ id: string; image: string }[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!owner) return;
    let live = true;
    const cache = new Map<string, string>();
    async function refresh() {
      const files = await request<{ id: string }[]>("appearance", { op: "list", owner });
      for (const { id } of files) {
        if (!live) return;
        if (!cache.has(id)) cache.set(id, (await accountImage(owner, id)).image);
      }
      if (live) setItems(files.map(({ id }) => ({ id, image: cache.get(id)! })));
    }
    const load = () => { void refresh().catch(e => { if (live) setError(e.message); }); };
    load();
    const interval = setInterval(load, 30000);
    window.addEventListener("focus", load);
    return () => { live = false; clearInterval(interval); window.removeEventListener("focus", load); };
  }, [owner]);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : "Couldn’t update the wallpaper."); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!current) return;
    const { id } = await request<{ id: string }>("wallpaper", { op: "save", owner, image: current.image });
    const saved = { id, image: current.image };
    setItems(list => [...list.filter(item => item.id !== id), saved]);
    await changeWallpaper(owner, saved);
  }
  async function remove(id: string) {
    await request("appearance", { owner, op: "remove", id });
    setItems(list => list.filter(item => item.id !== id));
    if (current?.id === id) await changeWallpaper(owner, null);
  }

  return <section className="settings-section" data-setting="Background">
    <h2>Background</h2>
    <div className="settings-card settings-rows">
      <SettingRow asGroup id="dashboard-background" label="Dashboard background" description="Custom image or GIF for the home dashboard">
        <input hidden ref={input} type="file" accept="image/png,image/jpeg,image/gif,image/webp" onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void run(async () => changeWallpaper(owner, await readImage(file)));
        }}/>
        <ButtonBase className="appearance-image" aria-label="Choose dashboard background" disabled={busy} onClick={() => input.current?.click()}>
          {current ? <img src={current.image} alt=""/> : <Image/>}
        </ButtonBase>
        <ButtonBase className="appearance-action" disabled={busy} aria-label="Edit dashboard background" onClick={() => input.current?.click()}><SquarePen/></ButtonBase>
        {current && <ButtonBase className="appearance-action" disabled={busy} aria-label="Clear dashboard background" onClick={() => run(() => changeWallpaper(owner, null))}><X/></ButtonBase>}
      </SettingRow>
      <SettingRow asGroup id="background-effect" label="Background effect">
        <SelectField label="Background effect" value={effect} onChange={setEffect}
          options={[{ value: "dither", label: "Dither" }, { value: "blur", label: "Blur", disabled: !current },
            { value: "motion", label: "Animated dots" }, { value: "still", label: "Still dots" }, { value: "off", label: "None" }]} />
      </SettingRow>
      {(current || effect !== "off" && effect !== "blur") && <SettingRow id="background-intensity" label="Opacity">
        <input type="range" min="1" max="50" id="background-intensity" value={intensity}
          onChange={event => setIntensity(event.target.valueAsNumber)} />
        <output className="w-10 text-right tabular-nums">{intensity}%</output>
      </SettingRow>}
      <SettingRow asGroup id="account-wallpapers" label="Account wallpapers"
        description={owner ? "Synced to every device you sign in on" : "Sign in to save wallpapers across devices"}>
        <ButtonBase className="appearance-action" disabled={!owner || !current || !!current.id || busy} onClick={() => run(save)}>
          <CloudUpload/> Save current
        </ButtonBase>
      </SettingRow>
      <div className="flex flex-wrap gap-3 text-muted-foreground">
        {!items.length && <span>No wallpapers yet. Save your current background to see it here.</span>}
        {items.map((item, index) => <div key={item.id} className="relative">
          <ButtonBase disabled={busy} className="appearance-image" aria-label={"Use wallpaper " + (index + 1)}
            aria-pressed={current?.id === item.id} onClick={() => run(() => changeWallpaper(owner, item))}>
            <img src={item.image} alt=""/>
          </ButtonBase>
          <ButtonBase disabled={busy} aria-label={"Remove wallpaper " + (index + 1)}
            className="absolute -top-2 -right-2 grid size-5 place-items-center rounded-full border bg-card"
            onClick={() => run(() => remove(item.id))}><X size={12}/></ButtonBase>
        </div>)}
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </div>
  </section>;
}
