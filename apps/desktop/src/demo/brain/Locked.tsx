import { BrainGlyph18 } from "@/components/icons/nucleo";
import { Button } from "@/components/ui/button";
import { useBrain } from "./store";

/// What someone without a Cloud workspace sees.
export default function Locked() {
  const { go, say } = useBrain();
  return <div className="m-auto flex max-w-md flex-col items-center gap-4 px-6 text-center"><BrainGlyph18 className="size-10 text-muted-foreground" />
    <h1 className="text-2xl font-medium tracking-tight text-balance">One memory for your whole company</h1>
    <p className="text-base leading-relaxed text-pretty text-muted-foreground">The Brain learns from your website, documents and apps, and every agent can check it. It lives in a Carbon Cloud workspace, so your team shares it.</p>
    <Button className="mt-2" onClick={() => go({ at: "setup" })}>Create or join a workspace</Button>
    <p className="text-ui text-muted-foreground">Nothing on this Mac is read or uploaded before that. <button type="button" className="cursor-pointer rounded-sm underline underline-offset-3 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50" onClick={() => say("This would open the docs.")}>How it works</button></p></div>;
}
