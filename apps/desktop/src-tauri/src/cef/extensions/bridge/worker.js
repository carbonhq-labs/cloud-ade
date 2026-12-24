// Carbon's own extension. Chromium has no windows here, so it cannot tell an
// extension which tabs there are: Carbon does, through this. Carbon calls
// `carbon.*` over the pipe and hears back through `carbonSays`; the shim in
// every other extension asks with a message.

const POPOUT = 900000;
const numbers = new Map(); // DevTools target → tab id
const popouts = new Map(); // tab id → the window it was opened as
const listening = new Map(); // extension → what each of its contexts listens for, by context
const asked = new Map();
let state = { tabs: [], focused: chrome.windows.WINDOW_ID_NONE };
let count = 0;
let placing = Promise.resolve();

function carbonDoes(op, details = {}) {
  return new Promise((resolve, reject) => {
    const id = ++count;
    asked.set(id, { resolve, reject });
    const say = (left) => {
      if (globalThis.carbonSays) carbonSays(JSON.stringify({ id, op, ...details }));
      else if (left) setTimeout(say, 200, left - 1);
      else carbon.answer(id, null, "Carbon is not listening.");
    };
    say(25);
  });
}

function matches(pattern, url) {
  if (pattern === "<all_urls>") return /^(https?|file|wss?):/.test(url);
  const [, scheme, host, path] = /^(\*|[a-z-]+):\/\/([^/]*)(\/.*)$/.exec(pattern) ?? [];
  if (!scheme) return false;
  let at;
  try { at = new URL(url); } catch { return false; }
  const kind = at.protocol.slice(0, -1);
  if (scheme === "*" ? !/^(https?|wss?)$/.test(kind) : scheme !== kind) return false;
  const [name, port] = host.split(":");
  if (port && port !== "*" && port !== at.port) return false;
  const bare = name.replace(/^\*\./, "");
  if (name !== "*" && at.hostname !== name && !(name !== bare && (at.hostname === bare || at.hostname.endsWith(`.${bare}`)))) return false;
  const glob = path.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*");
  return new RegExp(`^${glob}$`).test(at.pathname + at.search);
}

const rights = new Map();
async function rightsOf(id) {
  if (!rights.has(id)) {
    const { permissions = [], hostPermissions = [] } = await chrome.management.get(id);
    rights.set(id, { tabs: permissions.includes("tabs"), hosts: hostPermissions });
  }
  return rights.get(id);
}
const reaches = (right, url) => right.hosts.some((pattern) => matches(pattern, url));

/** The tab as `id` may see it: its address and title only with a right to them. */
function seenBy(right, id, tab) {
  if (right.tabs || (tab.url && (reaches(right, tab.url) || tab.url.startsWith(`chrome-extension://${id}/`)))) return tab;
  const { url, title, favIconUrl, pendingUrl, ...rest } = tab;
  return rest;
}
/** The same, for an answer to `id`. */
const shownTo = async (id, tab) => tab && seenBy(await rightsOf(id), id, tab);

// One after another, so no extension hears of a tab before it was made.
let telling = Promise.resolve();
const tell = (...news) => (telling = telling.then(() => pass(...news)).catch(() => undefined));

async function pass(name, args, { tab, only } = {}) {
  for (const [id, contexts] of listening) {
    if (![...contexts.values()].some((events) => events.has(name)) || (only && only !== id)) continue;
    let given = args;
    if (tab) {
      const seen = seenBy(await rightsOf(id).catch(() => ({ hosts: [] })), id, tab);
      given = args.map((arg) => {
        if (arg === tab) return seen;
        if (seen === tab || typeof arg !== "object") return arg;
        const { url, title, favIconUrl, ...rest } = arg;
        return rest;
      });
      if (name === "tabs.onUpdated" && !Object.keys(given[1]).length) continue;
    }
    chrome.runtime.sendMessage(id, { carbon: "event", name, args: given }).catch(() => undefined);
  }
}

function build(windows) {
  return windows.flatMap((window) => window.tabs.flatMap((tab, index) => {
    const id = numbers.get(tab.target);
    if (id === undefined) return [];
    const popout = popouts.get(id);
    return [{
      id, index: popout ? 0 : index, windowId: popout?.id ?? window.id,
      active: popout ? true : tab.active, highlighted: popout ? true : tab.active, selected: popout ? true : tab.active,
      url: tab.url, title: tab.title, ...(tab.icon && { favIconUrl: tab.icon }), status: tab.loading ? "loading" : "complete",
      pinned: false, audible: false, mutedInfo: { muted: false }, discarded: false, autoDiscardable: true, frozen: false,
      incognito: false, groupId: -1, width: window.width, height: window.height,
    }];
  }));
}

async function place(windows) {
  const targets = windows.flatMap((window) => window.tabs.map((tab) => tab.target));
  for (const tab of windows.flatMap((window) => window.tabs)) if (tab.number) numbers.set(tab.target, tab.number);
  if (targets.some((target) => !numbers.has(target))) {
    for (const target of await chrome.debugger.getTargets()) if (target.tabId !== undefined) numbers.set(target.id, target.tabId);
  }
  for (const target of numbers.keys()) if (!targets.includes(target)) numbers.delete(target);
  const before = new Map(state.tabs.map((tab) => [tab.id, tab])), was = state.focused;
  state = { tabs: build(windows), focused: windows.find((window) => window.focused)?.id ?? chrome.windows.WINDOW_ID_NONE };
  for (const tab of state.tabs) {
    const old = before.get(tab.id);
    before.delete(tab.id);
    if (!old) tell("tabs.onCreated", [tab], { tab });
    const changed = {};
    for (const key of ["status", "url", "title", "favIconUrl"]) if (tab[key] !== old?.[key] && tab[key] !== undefined) changed[key] = tab[key];
    if (Object.keys(changed).length) tell("tabs.onUpdated", [tab.id, changed, tab], { tab });
    if (tab.active && !old?.active) {
      tell("tabs.onActivated", [{ tabId: tab.id, windowId: tab.windowId }]);
      tell("tabs.onHighlighted", [{ tabIds: [tab.id], windowId: tab.windowId }]);
    }
  }
  for (const gone of before.values()) {
    const popout = popouts.get(gone.id);
    popouts.delete(gone.id);
    tell("tabs.onRemoved", [gone.id, { windowId: gone.windowId, isWindowClosing: !!popout }]);
    if (popout) tell("windows.onRemoved", [popout.id]);
  }
  if (state.focused !== was) tell("windows.onFocusChanged", [state.focused]);
  // Those Carbon has under a name Chromium no longer uses.
  return targets.filter((target) => !numbers.has(target));
}

const tabOf = (id) => state.tabs.find((tab) => tab.id === id);
const targetOf = (id) => [...numbers].find(([, number]) => number === id)?.[0];
const current = () => state.tabs.find((tab) => tab.active && tab.windowId === state.focused);

async function open(id, { url, active = true, popout = false }) {
  const base = `chrome-extension://${id}/`;
  const address = url ? new URL(url, base).href : "about:blank";
  if (!/^(https?:|about:blank$)/.test(address) && !address.startsWith(base)) throw new Error(`Carbon does not let extensions open ${address.split(":")[0]}: pages.`);
  const { target } = await carbonDoes("create", { url: address, active });
  const number = numbers.get(target);
  if (number === undefined) throw new Error("The tab closed.");
  if (popout) {
    popouts.set(number, { id: POPOUT + ++count, type: "popup" });
    Object.assign(tabOf(number) ?? {}, { windowId: popouts.get(number).id, index: 0 });
  }
  return shownTo(id, tabOf(number));
}

/** Signs in to another site in a tab, as Chrome does in a window of its own. */
async function signIn(id, { url, interactive }) {
  if (!interactive) throw new Error("User interaction required.");
  const home = `https://${id}.chromiumapp.org/`;
  const { hostname, protocol } = new URL(url);
  if (!/^https?:$/.test(protocol) || !hostname) throw new Error("Authorization page could not be loaded.");
  const tab = await open(id, { url });
  return new Promise((resolve, reject) => {
    const events = [chrome.webNavigation.onBeforeNavigate, chrome.webNavigation.onCommitted, chrome.webNavigation.onErrorOccurred];
    const done = () => {
      for (const event of events) event.removeListener(went);
      clearInterval(watch);
    };
    const went = ({ tabId, frameId, url }) => {
      if (tabId !== tab.id || frameId !== 0 || !url.startsWith(home)) return;
      done();
      carbonDoes("close", { target: targetOf(tab.id) }).catch(() => undefined);
      resolve(url);
    };
    for (const event of events) event.addListener(went);
    const watch = setInterval(() => {
      if (tabOf(tab.id)) return;
      done();
      reject(new Error("The user did not approve access."));
    }, 500);
  });
}

function listen(id, context, events) {
  if (!listening.has(id)) listening.set(id, new Map());
  listening.get(id).set(context, new Set(events));
}
// A page of an extension's, for as long as it is open.
chrome.runtime.onConnectExternal.addListener((port) => {
  const { id } = port.sender;
  if (!id) return port.disconnect();
  port.onMessage.addListener(({ events }) => listen(id, port, events));
  port.onDisconnect.addListener(() => listening.get(id)?.delete(port));
});

const answers = {
  async listen(id, { events }) {
    listen(id, "worker", events);
    return null;
  },
  async tabs(id) {
    const right = await rightsOf(id);
    return {
      focused: state.focused,
      popouts: [...popouts].map(([tab, { id: window, type }]) => ({ tab, window, type })),
      tabs: state.tabs.map((tab) => seenBy(right, id, tab)),
    };
  },
  create: open,
  /** Which tab the page asking is in. */
  async here(id, message, { tab }) {
    const known = tab && tabOf(tab.id);
    return { id: tab?.id, known: !!known, tab: await shownTo(id, known ?? (tab && { ...tab, windowId: state.focused })) };
  },
  signIn,
  async close(id, { ids }) {
    for (const number of ids) {
      if (!tabOf(number)) throw new Error(`No tab with id: ${number}.`);
      await carbonDoes("close", { target: targetOf(number) });
    }
    return null;
  },
  async activate(id, { tab }) {
    if (!tabOf(tab)) throw new Error(`No tab with id: ${tab}.`);
    await carbonDoes("activate", { target: targetOf(tab) });
    return null;
  },
  async capture(id, { format, quality }) {
    const tab = current();
    if (!tab) throw new Error("No active web contents to capture.");
    // Every site and nothing less, as in Chrome: by the time the picture is
    // taken the tab may be on another.
    if (!(await rightsOf(id)).hosts.includes("<all_urls>") || !matches("<all_urls>", tab.url)) {
      throw new Error("Either the '<all_urls>' or 'activeTab' permission is required.");
    }
    const kind = format === "png" ? "png" : "jpeg";
    const { data } = await carbonDoes("capture", { target: targetOf(tab.id), format: kind, ...(kind === "jpeg" && { quality: quality ?? 90 }) });
    return `data:image/${kind};base64,${data}`;
  },
  popup: (id) => carbonDoes("popup", { extension: id }),
};

chrome.runtime.onMessageExternal.addListener((message, sender, reply) => {
  const answer = Object.hasOwn(answers, message?.carbon) && sender.id && answers[message.carbon];
  if (!answer) return;
  Promise.resolve().then(() => answer(sender.id, message, sender)).then((value) => reply({ value }), (error) => reply({ error: error.message }));
  return true;
});

for (const event of [chrome.management.onUninstalled, chrome.management.onInstalled, chrome.management.onDisabled]) {
  event.addListener((it) => {
    const id = it.id ?? it;
    rights.delete(id);
    if (event !== chrome.management.onInstalled) listening.delete(id);
  });
}

globalThis.carbon = {
  setEnabled: (id, on) => chrome.management.setEnabled(id, on),
  forget: (id) => chrome.browsingData.remove(
    { origins: [`chrome-extension://${id}`], originTypes: { extension: true } },
    { cacheStorage: true, fileSystems: true, indexedDB: true, localStorage: true, serviceWorkers: true },
  ),
  tabs: (windows) => (placing = placing.catch(() => undefined).then(() => place(windows))),
  answer(id, value, error) {
    const waiting = asked.get(id);
    asked.delete(id);
    if (error) waiting?.reject(new Error(error));
    else waiting?.resolve(value);
  },
  /** The button pressed on a tab, where the extension has no popup to show. */
  async click(id, target) {
    const tab = tabOf(numbers.get(target));
    if (tab) await tell("action.onClicked", [tab], { tab, only: id });
  },
  /** What the extension's button looks like on a tab. */
  async button(id, target) {
    const said = await chrome.runtime.sendMessage(id, { carbon: "button", tab: numbers.get(target) });
    return said ?? null;
  },
};
