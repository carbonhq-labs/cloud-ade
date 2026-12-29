import Rail from "@/components/layout/Rail";
import ProfileMenu from "@/components/profile/ProfileMenu";
import SubscriptionUsageButton from "@/components/SubscriptionUsageButton";
import { useBrain } from "./store";
import { FOUNDER } from "./data";
import { placeOf } from "./Titlebar";

/// The app's own rail.
export default function BrainRail() {
  const { page, settings, set, go, openSettings, compose, say, reviews, owner } = useBrain();
  const elsewhere = (label: string) => () => say(`${label} isn’t part of this demo.`);
  return <Rail place={settings ? "settings" : placeOf(page)} spaces onHome={() => compose()} onAtoms={elsewhere("Board")} onSpaces={() => go({ at: "artifacts" })}
    onBrain={() => page.at === "locked" ? set({ settings: null }) : go({ at: "overview" })} brainNeedsYou={owner && reviews.length > 0}
    onAutomations={elsewhere("Automations")} onDesign={elsewhere("Design")} onIssues={elsewhere("Issues")}
    footer={<><SubscriptionUsageButton onAccounts={() => openSettings("models")} /><ProfileMenu profile={{ name: FOUNDER, avatar: null }} current={settings ?? undefined} onProfile={elsewhere("Profile")} onSettings={openSettings} /></>} />;
}
