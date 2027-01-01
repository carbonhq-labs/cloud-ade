import { boardSession } from "@/lib/board/session";
import { spaceSession, workspaceOf, workspaceServer } from "@/lib/spaceSession";
// The one door to the Rust core. Inside the desktop app it is Tauri's own
// `invoke` and `listen` for the local core, and `server_invoke`/`server_event`
// for each remote `carbon-serve` Rust holds a connection to. Pointed at a
// `carbon-serve` from a plain browser it is a WebSocket speaking the same two
// calls. See SERVE-PLAN.md and SERVERS-PLAN.md.
//
// A browser names its server by the page's URL: `?token=…`, plus
// `&server=ws://…` for anything but the default. That server is `local` there.

import { convertFileSrc, invoke as tauriInvoke } from "@tauri-apps/api/core";
import { emit as tauriEmit, listen as tauriListen, type Event, type UnlistenFn } from "@tauri-apps/api/event";
import { isAbsolutePath, isRemotePath, isWindowsPath, REMOTE_SCHEME, splitMachinePath, stripVerbatim, WINDOWS_REMOTE_SCHEME } from "@/lib/paths";
import { IS_WINDOWS } from "@/lib/platform";
import { webAnalyticsLevel } from "@/lib/analyticsPreference";
import { wellFormed } from "@/lib/wellFormed";

/// `"local"` for the in-process core, an id from `servers.json` for a remote one.
export type ServerId = string;
export const LOCAL: ServerId = "local";

/// An event, saying which server sent it.
export type ServerEvent<T> = Event<T> & { server: ServerId };
export type ServerEventCallback<T> = (event: ServerEvent<T>) => void;

// ── paths ─────────────────────────────────────────────────────────────────────

/// A remote path, in the frontend, is `carbon://<server>/abs/path`, so every key
/// built on a cwd or a project path is unique across servers with nothing else
/// changed. `invoke` is the only thing that unwraps one.
/// Windows keys use a distinct scheme so POSIX percent filenames stay literal.

/// The server a path lives on, and the path as that server spells it.
export function splitPath(path: string): { server: ServerId; path: string } {
  return splitMachinePath(path);
}

export const serverOfPath = (path: string): ServerId => splitPath(path).server;

/// What a reader sees: the path as its own machine spells it.
export const displayPath = (path: string): string => splitPath(path).path;

/// `displayPath` for drawing alone, without Windows' `\\?\` prefix. Never send it
/// back: an older server keys its records on the prefixed spelling.
export const readablePath = (path: string): string => stripVerbatim(displayPath(path));

/// `path` as the frontend keys it on `server`. Relative and already-qualified
/// paths come back untouched.
export function qualify(path: string, server: ServerId): string {
  if (server === LOCAL || !isAbsolutePath(path)) return path;
  return isWindowsPath(path)
    ? `${WINDOWS_REMOTE_SCHEME}${server}/${encodeURIComponent(path)}`
    : `${REMOTE_SCHEME}${server}${path}`;
}

// ── sessions ──────────────────────────────────────────────────────────────────

/// Which server each session lives on.
const sessionServers = new Map<string, ServerId>();

export function noteSession(sessionId: string, server: ServerId): void {
  if (server !== LOCAL) sessionServers.set(sessionId, server);
}

/// A rejected first send can return an unused id to the local draft.
export function forgetSessionServer(sessionId: string): void {
  sessionServers.delete(sessionId);
}

export const serverOfSession = (sessionId: string | null | undefined): ServerId =>
  (sessionId && sessionServers.get(sessionId)) || LOCAL;

// ── answers that carry paths ──────────────────────────────────────────────────

type Rec = Record<string, unknown>;

/// Qualifies the path fields of a project, index item or snapshot, and of
/// a send's or fork's `snapshot`. Events inside are left as the agent wrote them.
function qualifyRecord(value: unknown, server: ServerId): unknown {
  if (Array.isArray(value)) return value.map((v) => qualifyRecord(v, server));
  if (!value || typeof value !== "object") return value;
  const out: Rec = { ...(value as Rec) };
  for (const key of ["cwd", "projectPath", "path"]) {
    if (typeof out[key] === "string") out[key] = qualify(out[key] as string, server);
  }
  // A project's extra folders.
  if (Array.isArray(out.folders)) out.folders = out.folders.map((f) => (typeof f === "string" ? qualify(f, server) : f));
  if (Array.isArray(out.canvases)) out.canvases = out.canvases.map(file => ({ ...file, project: qualify(file.project, server) }));
  if (out.snapshot) out.snapshot = qualifyRecord(out.snapshot, server);
  if (typeof out.sessionId === "string") noteSession(out.sessionId, server);
  return out;
}

/// Commands whose answer names project or session paths. A remote answer to one
/// is qualified before any caller sees it.
const QUALIFIED = new Set([
  "list_worktrees",
  "list_projects",
  "add_project",
  "github_repos",
  "clone_github_repo",
  "create_machine_project",
  "attach_project_folders",
  "remove_project",
  "move_project",
  "update_project",
  "set_project_pinned",
  "list_session_index_items",
  "session_index_item",
  "canvas_snapshot",
  "detach_session",
  "remove_session_worktree",
  "set_session_flags",
  "get_session_by_id",
  "fork_session",
  "restore_continuation",
  "switch_session_agent",
  "handoff_session_agent",
  "send_msg",
  "read_file",
]);

/// Events whose payload names paths, and how to qualify it.
const QUALIFIED_EVENTS: Record<string, (payload: unknown, server: ServerId) => unknown> = {
  session_created: qualifyRecord,
  session_changed: qualifyRecord,
  doc_changed: (payload, server) => (typeof payload === "string" ? qualify(payload, server) : payload),
};

// ── invoke ────────────────────────────────────────────────────────────────────

/// Unwraps every qualified argument — top level, and strings inside arrays —
/// and answers the one server they name. Two servers in one call is a bug in
/// the caller, refused rather than sent half to each.
function unwrapArgs(args: Rec): { args: Rec; server: ServerId | null } {
  let server: ServerId | null = null;
  const take = (value: string): string => {
    if (!isRemotePath(value)) return value;
    const split = splitPath(value);
    if (server && server !== split.server) {
      throw new Error(`one call names two servers (${server}, ${split.server})`);
    }
    server = split.server;
    return split.path;
  };
  const out: Rec = {};
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === "string") out[key] = take(value);
    else if (Array.isArray(value)) out[key] = value.map((v) => (typeof v === "string" ? take(v) : v));
    else out[key] = value;
  }
  return { args: out, server };
}

/// Commands that name a session but act on this Mac — its browser tabs and
/// banners — and so never follow the session to its server.
const onThisMac = (cmd: string): boolean =>
  cmd.startsWith("browser_") || cmd === "notify_session";

/// What the app answers itself: the browser, dictation, banners, the updater,
/// the server list, opening apps and terminals. Every other local command goes
/// to this Mac's background server, which owns the sessions. `lib.rs`'s
/// `generate_handler!` is the same list, and a test holds the two together —
/// a name missing here is sent to a server that answers `unknown command`.
export const APP_COMMANDS = new Set([
  "app_active",
  "show_snap_layouts",
  "list_font_families",
  "set_window_fill",
  "analytics_preference",
  "set_analytics_level",
  "analytics_identity",
  "track_active_day",
  "track_event",
  "track_render_error",
  "track_feature",
  "list_servers",
  "simulator_watch",
  "simulator_input",
  "simulator_unwatch",
  "high_refresh_rate",
  "set_high_refresh_rate",
  "session_import_access",
  "session_sources",
  "read_source_session",
  "local_server",
  "local_machine_name",
  "prepare_cloud",
  "discard_cloud",
  "cloud_onboarding_complete",
  "cloud_session",
  "mac_provider_connection",
  "github_device_login",
  "cloud_login_settings",
  "hosted_login",
  "start_hosted_codex_login",
  "start_hosted_agent_login",
  "answer_hosted_login",
  "poll_hosted_login",
  "cancel_hosted_login",
  "save_hosted_login",
  "hosted_claude_label",
  "deliver_hosted_claude",
  "set_cloud_login_enabled",
  "cloud_claude_label",
  "connect_cloud_claude",
  "forget_cloud_claude",
  "add_server",
  "sync_cloud_threads",
  "remove_server",
  "reconnect_servers",
  "server_invoke",
  "update_server",
  "restart_server_now",
  "servers_behind",
  "set_server_beta",
  "ignore_server_update",
  "check_server_update",
  "forward_port",
  "add_ssh_server",
  "set_server_on",
  "set_server_wake",
  "wake_server",
  "rename_server",
  "set_server_address",
  "trust_host_key",
  "survey_server",
  "install_on_server",
  "run_server_login",
  "run_gh_login",
  "upload_attachment",
  "paste_attachments",
  "read_file",
  "save_markdown_files",
  "save_powerpoint_file",
  "save_html_artifact",
  "save_canvas_exports",
  "canvas_editor_port",
  "save_cloud_artifact",
  "browser_open",
  "browser_tabs",
  "browser_history",
  "browser_clear_data",
  "browser_passwords",
  "browser_password_answer",
  "browser_vault",
  "browser_vault_unlock",
  "browser_vault_codes",
  "browser_vault_reveal",
  "browser_vault_action",
  "browser_vault_save",
  "browser_import_sources",
  "browser_import",
  "browser_extensions",
  "browser_extension_look",
  "browser_extension_add",
  "browser_extension_action",
  "browser_extension_buttons",
  "browser_extension_press",
  "browser_extension_popup",
  "browser_activate",
  "browser_close",
  "browser_cancel_download",
  "browser_downloads",
  "browser_download_action",
  "browser_move",
  "browser_nav",
  "browser_layout",
  "browser_shutter_ready",
  "browser_devtools",
  "browser_annotate",
  "browser_snapshot",
  "chromium_status",
  "chromium_download",
  "chromium_remove",
  "notify_session",
  "take_opened_session",
  "take_opened_invite",
  "check_update",
  "install_update",
  "confirm_quit",
  "dismiss_quit",
  "list_open_apps",
  "login_item",
  "set_menu_bar",
  "localize_menu",
  "has_tray",
  "open_in_app",
  "open_login_terminal",
  "run_agent_login",
  "update_agent_in_terminal",
  "transcription_status",
  "download_transcription_model",
  "cancel_transcription_download",
  "delete_transcription_model",
  "select_transcription_model",
  "select_transcription_device",
  "set_transcription_mute",
  "start_transcription",
  "transcription_level",
  "stop_transcription",
  "retry_transcription",
  "cancel_transcription",
]);

/// `invoke`, routed: to `server` where given, else to the server a qualified
/// argument names, else to the session's, else local.
export async function invoke<T>(cmd: string, args?: Rec, server?: ServerId): Promise<T> {
  const answer = await route<T>(cmd, args, server);
  if (ACTIONS.has(cmd)) countAction(cmd);
  return answer;
}

/// Reported lazily so `transport.ts` never imports the analytics module at
/// load, which imports it back.
function countAction(cmd: string) {
  void import("@/lib/analytics").then(({ trackFeature }) => trackFeature(cmd)).catch(() => {});
}

/// Commands that are something the reader did, counted as `feature_used` under
/// their own name once they succeed — one table, so every button that reaches
/// one is covered without a line at the button.
///
/// Left out on purpose: reads, polls, autosaves and syncs (`set_pr_feedback`,
/// `set_menu_bar`, `forward_port`, `wake_server`, `cloud_onboarding_complete`'s
/// launch check…), which fire with nobody
/// pressing anything; `send_msg`, which is `message_sent`; and what Rust
/// already counts (`fork_session`, `merge_pr`, `connect_linear`,
/// `set_session_flags`, `share_port`, `add_server`, `add_ssh_server`,
/// `set_remote_access`, dictation, `browser_open`), or each would count twice.
export const ACTIONS: ReadonlySet<string> = new Set([
  "add_agent_account", "add_project", "answer_questions", "answer_secret_request", "atom_import_favorites",
  "atom_move", "attach_project_folders", "board_allow_channel", "board_attach", "board_channel_move",
  "board_create_channel", "board_delete_channel", "board_issue_token", "board_make_task", "board_owner_profile_set",
  "board_post", "board_react", "board_reply", "board_retry_task", "board_revoke_token", "board_set_thread_settled",
  "browser_annotate", "browser_cancel_download", "browser_clear_data", "browser_devtools", "browser_download_action",
  "browser_import", "browser_vault_action", "browser_vault_save", "browser_password_answer",
  "capture_continuation", "change_canvas_library", "checkout_branch", "chromium_download",
  "chromium_remove", "clone_github_repo", "confirm_quit", "connect_cloud_claude",
  "create_conversation_issue", "create_machine_project", "create_page", "create_skill", "create_slide_deck",
  "delete_branch", "delete_session", "delete_space_video", "delete_transcription_model", "deny_secret_request",
  "detach_session", "disconnect_linear", "discard_cloud", "dismiss_quit", "dismiss_work_recovery",
  "download_transcription_model", "draft_automation", "edit_pr", "edit_sent_message", "export_space_video",
  "forget_cloud_claude", "github_device_login", "ignore_server_update", "import_linear_document", "import_skill",
  "import_thread", "install_on_server", "install_update", "interrupt_session", "logout_mcp_server", "move_project",
  "open_in_app", "open_login_terminal", "paste_attachments", "recheck_gh", "recover_work", "remove_canvas_folder",
  "remove_custom_acp_agent", "remove_mcp_server", "remove_project", "remove_server", "remove_skill", "rename_server",
  "rename_session", "reopen_issue_review", "rerun_worktree_setup", "reset_agent_options", "respond_permission",
  "restart_server_now", "restore_page_version", "run_agent_login", "run_gh_login", "run_server_login",
  "save_automation", "save_cloud_artifact", "save_custom_acp_agent", "save_html_artifact", "save_hosted_login", "save_issue_review",
  "save_markdown_files", "save_mcp_server", "save_powerpoint_file", "save_recording_video", "save_skill",
  "save_space_video", "save_canvas_exports", "select_transcription_device", "select_transcription_model",
  "set_acp_agent_enabled", "set_acp_agent_executable", "set_auto_continue", "set_cloud_login_enabled",
  "set_fx_provider", "set_page_trashed", "set_project_pinned", "set_server_address", "set_server_beta",
  "set_server_on", "set_server_wake", "setup_video_editor", "share_skill", "sign_out_agent",
  "simulator_close", "simulator_open", "simulator_pick_base", "simulator_run", "simulator_stop_run",
  "start_hosted_agent_login", "start_hosted_codex_login", "start_mcp_login", "steer_queued", "cancel_queued", "stop_share", "stop_task",
  "handoff_session_agent", "switch_session_agent", "trust_host_key", "unlink_issue", "unlink_linear_page", "update_agent",
  "update_agent_in_terminal", "update_issue", "update_server",
]);

async function route<T>(cmd: string, given?: Rec, server?: ServerId): Promise<T> {
  const args = given && wellFormed(given);
  // Terminal input and exported markup may contain literal carbon:// URLs.
  const unwrapped = cmd.startsWith("terminal_") || cmd === "save_html_artifact" ? { args: args ?? {}, server: null } : unwrapArgs(args ?? {});
  const sessionId = typeof unwrapped.args.sessionId === "string" ? unwrapped.args.sessionId : null;
  const target = server ?? unwrapped.server ?? (onThisMac(cmd) ? LOCAL : serverOfSession(sessionId));
  const workspace = workspaceOf(target);
  if (workspace) {
    await spaceSession().ready;
    return route<T>("space_command", { workspace, command: cmd, args: unwrapped.args }, LOCAL);
  }
  if ((cmd === "board_session" || cmd === "space_session") && (browser || target !== LOCAL)) {
    throw new Error("Only the local app can connect to Carbon Cloud.");
  }
  if (cmd === "save_html_artifact" && (browser || target !== LOCAL)) {
    throw new Error("HTML exports can only be saved on this device.");
  }
  if (cmd === "save_cloud_artifact" && (browser || target !== LOCAL)) {
    throw new Error("Cloud files can only be saved on this device.");
  }
  // A new session's first send routes by its cwd; this is where its id learns
  // its server.
  if (sessionId && unwrapped.server) noteSession(sessionId, unwrapped.server);
  if (target === LOCAL) {
    if (browser) return remoteInvoke<T>(browser, cmd, unwrapped.args);
    if (APP_COMMANDS.has(cmd)) return tauriInvoke<T>(cmd, unwrapped.args);
    if (cmd.startsWith("board_") && cmd !== "board_session") {
      const session = boardSession();
      await session.ready;
      if (session !== boardSession()) throw new Error("The active Board changed.");
      unwrapped.args.boardScope = session.scope;
    }
  }
  const answer = await tauriInvoke<unknown>("server_invoke", { server: target, cmd, args: unwrapped.args });
  return (QUALIFIED.has(cmd) ? qualifyRecord(answer, target) : answer) as T;
}

/// A URL the webview can load a server's file through: Tauri's asset protocol
/// for a local one; `carbonserver://`, which Rust answers with the token in a
/// header, for a remote one. A remote server serves attachments and browser
/// recordings and saved videos. For server-owned files on this Mac, pass viaServer.
export function fileSrc(path: string, viaServer = false): string {
  const { server: owner, path: raw } = splitPath(path);
  // This Mac's server fetches a workspace's file as it is read.
  const shared = workspaceOf(owner) !== null;
  const server = shared ? LOCAL : owner;
  if (server !== LOCAL || ((viaServer || shared) && !browser)) {
    // WebView2 exposes Tauri custom protocols through an HTTP hostname.
    const base = IS_WINDOWS ? "http://carbonserver.localhost/" : "carbonserver://localhost/";
    return `${base}?${new URLSearchParams({ server, path: raw })}`;
  }
  if (!browser) return convertFileSrc(raw);
  const base = browser.url.replace(/^ws/, "http").replace(/\/+$/, "");
  return `${base}/file?${new URLSearchParams({ token: browser.token, path: raw })}`;
}

// ── listen ────────────────────────────────────────────────────────────────────

type Handler = (event: ServerEvent<unknown>) => void;
const handlers = new Map<string, Set<Handler>>();
let remoteEvents: Promise<UnlistenFn> | null = null;

function deliver(event: string, payload: unknown, server: ServerId): void {
  const set = handlers.get(event);
  if (!set) return;
  if (server === LOCAL && (event === "pages_changed" || event === "page_assets_changed")) {
    const workspace = (payload as Rec | null)?.workspace;
    if (typeof workspace === "string") server = workspaceServer(workspace);
  }
  if (server !== LOCAL && payload && typeof payload === "object") {
    const sessionId = (payload as Rec).sessionId;
    if (typeof sessionId === "string") noteSession(sessionId, server);
  }
  const fix = server === LOCAL ? null : QUALIFIED_EVENTS[event];
  const delivered = fix ? fix(payload, server) : payload;
  for (const handler of [...set]) handler({ event, id: 0, payload: delivered, server });
}

/// Every server's `event`, local and remote, with `server` on each.
export async function listen<T>(event: string, handler: ServerEventCallback<T>): Promise<UnlistenFn> {
  const set = handlers.get(event) ?? new Set();
  handlers.set(event, set);
  set.add(handler as Handler);
  if (browser) {
    // Not awaited: Tauri's `listen` never fails for a server being down, and a
    // failed open retries on its own while a listener is registered.
    connect(browser).catch(() => {});
  } else {
    remoteEvents ??= tauriListen<{ server: ServerId; event: string; payload: unknown }>("server_event", ({ payload }) =>
      deliver(payload.event, payload.payload, payload.server),
    );
    await remoteEvents;
  }
  const local = browser ? null : await tauriListen(event, ({ payload }) => {
    if (set.has(handler as Handler)) (handler as Handler)({ event, id: 0, payload, server: LOCAL });
  });
  return () => {
    local?.();
    set.delete(handler as Handler);
    if (set.size === 0) handlers.delete(event);
  };
}

// ── a plain browser pointed at one carbon-serve ────────────────────────────────

/** Stated again from serve.rs's `PROTOCOL`; the server refuses a mismatch by name. */
const PROTOCOL = 1;
const DEFAULT_SERVER = "ws://127.0.0.1:7317";

type Remote = { url: string; token: string };

function browserServer(): Remote | null {
  if (typeof location === "undefined") return null;
  const query = new URLSearchParams(location.search);
  const token = query.get("token");
  return token ? { url: query.get("server") ?? DEFAULT_SERVER, token } : null;
}

const browser = browserServer();

/** Whether this frontend is a plain browser pointed at a `carbon-serve`, not the app. */
export const isWebClient = (): boolean => browser !== null;

/** The server a plain browser is pointed at, for what needs a connection of its own. */
export const webServer = (): Remote | null => browser;

type Pending = { resolve: (value: unknown) => void; reject: (reason: unknown) => void };

const pending = new Map<number, Pending>();
let nextId = 0;
let socket: Promise<WebSocket> | null = null;

/** Opens the socket and settles once the server has admitted us. */
function connect(server: Remote): Promise<WebSocket> {
  socket ??= new Promise<WebSocket>((resolve, reject) => {
    const ws = new WebSocket(server.url);
    let admitted = false;
    ws.onopen = () => ws.send(JSON.stringify({ v: PROTOCOL, figmaCredentials: true, token: server.token }));
    ws.onmessage = ({ data }) => {
      const frame = JSON.parse(data);
      if (!admitted) {
        if ("err" in frame) return reject(new Error(`carbon-serve refused: ${frame.err}`));
        admitted = true;
        return resolve(ws);
      }
      if ("id" in frame) {
        const call = pending.get(frame.id);
        pending.delete(frame.id);
        if ("err" in frame) call?.reject(frame.err);
        else call?.resolve(frame.ok);
      } else {
        deliver(frame.event, frame.payload, LOCAL);
      }
    };
    ws.onclose = () => {
      socket = null;
      if (!admitted) reject(new Error(`could not reach carbon-serve at ${server.url}`));
      for (const call of pending.values()) call.reject("connection to carbon-serve closed");
      pending.clear();
      // Something is waiting on events, and nothing else would reopen the
      // socket for it. The server opens every connect with `live_state`, which
      // is what catches the page up.
      if (handlers.size > 0) setTimeout(() => void connect(server).catch(() => {}), 1000);
    };
  });
  return socket;
}

async function remoteInvoke<T>(server: Remote, cmd: string, args: Rec): Promise<T> {
  const ws = await connect(server);
  const id = ++nextId;
  return new Promise<T>((resolve, reject) => {
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
    ws.send(JSON.stringify({ id, cmd, args, analyticsLevel: webAnalyticsLevel() }));
  });
}

/** Only the native host may ask the main webview to control the local window. */
export async function listenLocalRequest<T>(event: string, answer: (request: T) => unknown): Promise<UnlistenFn> {
  if (!("__TAURI_INTERNALS__" in window)) return () => {};
  return tauriListen<{ ready: string } | { reply: string; request: T }>(event, async ({ payload }) => {
    if ("ready" in payload) {
      await tauriEmit(payload.ready);
      return;
    }
    try {
      const data = await answer(payload.request);
      await tauriEmit(payload.reply, { data: wellFormed(data ?? { ok: true }) });
    } catch (err) {
      await tauriEmit(payload.reply, { error: wellFormed(String(err)) });
    }
  });
}
