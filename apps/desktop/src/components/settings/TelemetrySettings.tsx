import { translate as tr, useLanguage } from "@/lib/i18n";
import { useEffect, useState } from "react";
import SettingRow from "@/components/settings/SettingRow";
import { startSurveys, stopSurveys } from "@/lib/surveys";
import { invoke, isWebClient } from "@/lib/transport";
import { LEVEL_KEY, webAnalyticsLevel, type AnalyticsPreference } from "@/lib/analyticsPreference";
import type { AnalyticsLevel } from "@/types/events";

const levels = [
  ["full", "Full"],
  ["minimal", "Minimal"],
  ["off", "Off"],
] as const;

const requestExample = {
  event: "human_request_finished",
  properties: {
    harness: "codex",
    queued: false,
    outcome: "success",
    failure: "none",
    first_output: "1_5s",
    elapsed: "15_60s",
    tools: "2_5",
  },
};

const browserExample = {
  event: "message_sent",
  properties: {
    harness: "codex",
    delivery: "turn",
    images: 0,
    files: 0,
    slash: false,
    mentions: 0,
    length: "lt_100",
  },
};

export default function TelemetrySettings() {
  useLanguage();
  const web = isWebClient();
  const [preference, setPreference] = useState<AnalyticsPreference>();
  const [browserLevel, setBrowserLevel] = useState(webAnalyticsLevel);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let current = true;
    const refresh = () => {
      if (web) setBrowserLevel(webAnalyticsLevel());
      void invoke<AnalyticsPreference>("analytics_preference").then(
        (saved) => {
          if (current) setPreference(saved);
        },
        () => {
          if (current) setError(tr("Couldn’t read the analytics preference."));
        },
      );
    };
    refresh();
    const sync = (event: StorageEvent) => {
      if (event.key === LEVEL_KEY || event.key === null) setBrowserLevel(webAnalyticsLevel());
    };
    if (web) {
      window.addEventListener("storage", sync);
      window.addEventListener("focus", refresh);
    }
    return () => {
      current = false;
      window.removeEventListener("storage", sync);
      window.removeEventListener("focus", refresh);
    };
  }, [web, attempt]);

  const save = async (level: AnalyticsLevel) => {
    if (saving) return;
    setError("");
    setSaving(true);
    try {
      if (web) {
        localStorage.setItem(LEVEL_KEY, level);
        setBrowserLevel(level);
      } else {
        if (level !== "full") stopSurveys();
        await invoke("set_analytics_level", { level });
        setPreference({ level, locked: false });
        if (level === "full") void startSurveys();
      }
    } catch {
      setError(tr("Couldn’t save your choice. Your previous setting still applies."));
      if (!web && preference?.level === "full") void startSurveys();
    } finally {
      setSaving(false);
    }
  };

  const selected = web ? browserLevel : preference?.level;
  const locked = !web && preference?.locked;
  return (
    <SettingRow
      id="analytics"
      label="Analytics"
      asGroup
      stacked
      description={
        <>
          {web
            ? tr("Choose what this browser shares with PostHog. The server has its own setting and can limit browser reporting.")
            : tr("Choose what Carbon and its background server on this machine share with PostHog.")}
          {" "}{tr("Local reports work at every level.")}
        </>
      }
    >
      <fieldset aria-labelledby="analytics" aria-busy={saving} disabled={locked || (!web && !preference)}
        className="min-w-0 divide-y divide-border rounded-xl bg-card text-ui ring-1 ring-border">
        {levels.map(([level, label]) => (
          <label key={level} className="flex items-start gap-3 px-4 py-3 has-enabled:cursor-pointer">
            <input type="radio" name="analytics" value={level} checked={selected === level}
              onChange={() => void save(level)} className="mt-1 shrink-0 accent-primary" />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium">{label}
                {level === "full" && <span className="ml-2 font-normal text-muted-foreground">{tr("Default")}</span>}
              </span>
              <span className="text-muted-foreground">
                {level === "full" && (web
                  ? tr("Adds feature use, settings changes, message length ranges and error codes to Minimal.")
                  : tr("Adds feature use, settings changes, message length ranges, request timing and outcomes, tool count ranges, built-in models and error diagnostics to Minimal. Enables optional surveys."))}
                {level === "minimal" && tr("Only launches, active days and session starts, with a random ID, Carbon version and platform details.")}
                {level === "off" && (web
                  ? tr("Send no analytics or error reports from this browser.")
                  : tr("Send no analytics or error reports and turn off surveys."))}
              </span>
            </span>
          </label>
        ))}
      </fieldset>
      <p className="text-ui text-muted-foreground">
        {tr("Carbon excludes prompts, code, file paths, conversation content and custom model names from analytics.")}
        {locked && tr(" CARBON_NO_ANALYTICS is set, so reporting is off.")}
        {web && preference?.level === "off" && tr(" The server has turned off reporting.")}
        {web && preference?.level === "minimal" && tr(" The server limits reporting to Minimal.")}
      </p>
      <details className="min-w-0 text-ui">
        <summary className="cursor-pointer font-medium">{tr("Example event with Full analytics")}</summary>
        <p className="mt-2 text-muted-foreground">
          {web
            ? tr("This example records a message under 100 characters with no attachments.")
            : tr("In this example, Codex responded in 1–5 seconds, made 2–5 tool calls and finished in 15–60 seconds.")}
          {" "}{tr("The random ID, version and platform details are omitted here.")}
        </p>
        <pre className="mt-2 whitespace-pre-wrap rounded-lg bg-muted p-3 font-mono text-xs break-all">
          {JSON.stringify(web ? browserExample : requestExample, null, 2)}
        </pre>
      </details>
      {error && <p role="alert" className="text-ui text-destructive">
        {error}{" "}
        {!preference && <button type="button" className="underline" onClick={() => {
          setError("");
          setAttempt((n) => n + 1);
        }}>{tr("Try again")}</button>}
      </p>}
    </SettingRow>
  );
}
