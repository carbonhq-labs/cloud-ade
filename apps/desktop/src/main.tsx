import { applyChatSize } from "@/lib/viewPreferences";
import { language, onLanguageChange, savedLanguage, setLanguage, translate } from "@/lib/i18n";
import React from "react";
import ReactDOM from "react-dom/client";
import "streamdown/styles.css";
import App from "./App";
import FirstLaunch from "@/components/onboarding/FirstLaunch";
import CrashScreen from "@/components/CrashScreen";
import { trackActiveDay } from "@/lib/analytics";
import { invoke, isWebClient } from "@/lib/transport";
import { sendFromWebClient } from "@/lib/webAnalytics";
import { onFocusChange } from "@/lib/focus";
import { startSurveys } from "@/lib/surveys";
import { startAgentUpdateChecks } from "@/hooks/useAgentUpdates";
import { applyZoom } from "@/lib/zoom";
import { applyStoredFont, refreshFonts } from "@/lib/fonts";
import { applyStoredFontSizes } from "@/lib/fontSize";

// Coming back to check on a session an agent is running sends no prompt and
// starts nothing, so it is the one kind of use the backend's own call sites
// cannot see. Subscribed here rather than from an effect: it lives for the
// process, and StrictMode double-invokes a mount.
onFocusChange((focused) => {
  if (focused) {
    trackActiveDay();
    void refreshFonts();
  }
});

// Here for the same reason, and not in an effect for the same reason: the SDK
// lives for the process, and a mount that runs twice would initialise it twice.
// It refuses itself under CARBON_NO_ANALYTICS, so this is unconditional.
void startSurveys();
// The app reports its launch from Rust's `setup`; a browser has no setup of ours.
if (isWebClient()) {
  sendFromWebClient("app_started");
  trackActiveDay();
}
startAgentUpdateChecks();
// The webview opens at 100% whatever the reader left it at.
applyZoom();
applyStoredFont();
applyStoredFontSizes();
applyChatSize();
void refreshFonts();
// An Escape nothing handled is passed on to the window, which macOS reads as
// "leave fullscreen". On `window` in bubble phase, so every handler on the
// document has already had the key and still sees `defaultPrevented` unset.
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape") e.preventDefault();
});

if ("__TAURI_INTERNALS__" in window) {
  const keys = ["Open Carbon", "Quit Carbon…", "Quit Carbon", "About Carbon", "Check for Updates…", "Edit", "View",
    "Window", "Undo", "Redo", "Cut", "Copy", "Paste", "Select All", "Hide Carbon", "Hide Others", "Show All",
    "Services", "Enter Full Screen", "Minimize", "Maximize"];
  onLanguageChange(() => {
    const labels = language() === "en" ? {} : Object.fromEntries(keys.map(key => [key, translate(key)]));
    void invoke("localize_menu", { labels }).catch(console.error);
  });
}

void setLanguage(savedLanguage() ?? "en", false).then(() => ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <CrashScreen>
      <FirstLaunch><App /></FirstLaunch>
    </CrashScreen>
  </React.StrictMode>,
));
