import { translate, useTranslate } from "@/lib/i18n";
import type { ReactNode } from "react";
import { Check, CircleAlert, Cloud, LoaderCircle, MonitorSmartphone } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useCloudHandoff } from "@/lib/cloudHandoff";

/// The separator a thread's move to Cloud leaves in the chat, with how it went under it.
export function CloudHandoffMark({ to, heading = "Cloud handoff", children }: { to?: string; heading?: string; children: ReactNode }) {
  const tr = useTranslate();
  return <div className="grid gap-3">
    <div className="machine-move"><span>{to ? <><MonitorSmartphone size={13} aria-hidden />{tr("Moving to")} {to}</> : <><Cloud size={13} aria-hidden />{heading}</>}</span></div>
    <div className="flex min-w-0 items-center justify-center gap-2 text-center text-xs text-muted-foreground">{children}</div>
  </div>;
}

export const CloudReady = () => <><Check className="size-3.5 shrink-0" aria-hidden />{translate("Cloud machine ready")}</>;

const running = { saving: "Saving your thread…", starting: "Starting the Cloud machine…" };
const offers = { offer: "Continue in Cloud", failed: "Retry", ready: "Open" };

export default function CloudHandoff({ sessionId }: { sessionId: string }) {
  const tr = useTranslate();
  const handoff = useCloudHandoff(sessionId);
  if (!handoff) return null;
  return <CloudHandoffMark to={handoff.to} heading={handoff.heading}>
    {"act" in handoff ? <>
      {handoff.stage === "ready" ? <CloudReady /> : handoff.stage === "failed" ? <>
        <CircleAlert className="size-3.5 shrink-0 text-destructive" aria-hidden />
        <span role="alert" className="min-w-0 break-words">{handoff.text}</span>
      </> : <span>{tr("This agent isn’t available on this device.")}</span>}
      <Button type="button" size="xs" variant="outline" onClick={handoff.act}>{handoff.action ?? offers[handoff.stage]}</Button>
    </> : <>
      <LoaderCircle className="size-3.5 shrink-0 motion-safe:animate-spin" aria-hidden />
      <span role="status">{handoff.text ?? (handoff.to ? tr("Connecting…") : running[handoff.stage])}</span>
    </>}
  </CloudHandoffMark>;
}
