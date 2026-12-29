/// <reference types="vite/client" />

/// The branch the dev server was started on, read once at config load in
/// `vite.config.ts` and folded to a constant by `define` — so the dev badge
/// that reads it costs a production bundle nothing. `null` outside a repository
/// and on a detached HEAD.
declare const __DEV_BRANCH__: string | null;

/// `package.json`'s version, for the web client's analytics, which has no Rust to stamp it.
declare const __APP_VERSION__: string;

interface ImportMetaEnv {
  /// PostHog's write-only key for a web client build. Absent, the web client reports nothing.
  readonly VITE_POSTHOG_KEY?: string;
  readonly VITE_POSTHOG_HOST?: string;
  /// "1" keeps the sample Brain in a packaged private beta build.
  readonly VITE_CARBON_BRAIN?: string;
}
