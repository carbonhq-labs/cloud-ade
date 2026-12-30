import type { PostHog } from "posthog-js";
import { invoke, isWebClient } from "@/lib/transport";
import type { SurveyIdentity } from "@/types/events";

let active: PostHog | undefined;
let generation = 0;

/// Cancel an outstanding identity lookup or SDK import as well as a visible survey.
export function stopSurveys() {
  generation++;
  const previous = active;
  active = undefined;
  if (!previous) return;
  try {
    previous.opt_out_capturing();
  } catch {
    // A broken SDK must never block saving the opt-out.
  }
  void previous.shutdown().catch(() => {});
}

/// The browser has its own identity and must never borrow the server's.
export async function startSurveys(): Promise<void> {
  if (isWebClient() || active) return;
  const current = ++generation;
  try {
    const identity = await invoke<SurveyIdentity | null>("analytics_identity");
    if (!identity || current !== generation) return;
    const { PostHog } = await import("posthog-js");
    if (current !== generation) return;
    const sdk = new PostHog();
    active = sdk;
    sdk.init(identity.key, {
      api_host: identity.host,
      bootstrap: { distinctID: identity.distinctId },
      person_profiles: "always",
      autocapture: false,
      capture_pageview: false,
      capture_pageleave: false,
      capture_exceptions: false,
      capture_performance: false,
      disable_session_recording: true,
      disable_product_tours: true,
      disable_conversations: true,
      save_referrer: false,
      save_campaign_params: false,
      request_batching: false,
      property_denylist: ["$current_url", "$pathname", "$referrer", "$initial_current_url", "$initial_pathname"],
      before_send: (event) => {
        if (active !== sdk || !event) return null;
        return ["$set", "survey shown", "survey sent", "survey dismissed"].includes(event.event) ? event : null;
      },
      loaded: () => {
        if (active !== sdk) return;
        sdk.opt_in_capturing({ captureEventName: false });
        sdk.setPersonProperties(identity.personProperties);
      },
    });
  } catch {
    if (current === generation) stopSurveys();
  }
}
