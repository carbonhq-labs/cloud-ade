// Runs before an extension's own code, in its worker and in each of its pages.
// Chromium's tab and window calls know nothing of Carbon's tabs, so they are
// answered from Carbon's own extension instead. `%BRIDGE%` is its id.
(() => {
  const { runtime } = globalThis.chrome ?? {};
  if (!runtime?.id || globalThis.carbonShim) return;

  const BRIDGE = "%BRIDGE%";
  const roots = [chrome, globalThis.browser].filter((root, i, all) => root?.runtime && all.indexOf(root) === i);
  // Chromium's own calls, taken before `put` below replaces them where they are.
  const real = {};
  for (const api of ["tabs", "windows", "action", "sidePanel", "identity", "permissions"]) {
    const own = chrome[api];
    if (!own) continue;
    real[api] = {};
    for (const name in own) if (typeof own[name] === "function") real[api][name] = own[name].bind(own);
  }
  const send = runtime.sendMessage.bind(runtime);
  const native = (api, name) => real[api]?.[name];

  async function ask(carbon, details, tries = 20) {
    try {
      const { value, error } = (await send(BRIDGE, { carbon, ...details })) ?? {};
      if (error) throw Object.assign(new Error(error), { said: true });
      return value;
    } catch (error) {
      // Extensions start together, and this one may have come first.
      if (error.said || !tries || !/Receiving end|establish connection/.test(error.message)) throw error;
      await new Promise((wait) => setTimeout(wait, 250));
      return ask(carbon, details, tries - 1);
    }
  }

  /** Answers a last-argument callback as well as a promise, `lastError` and all. */
  const both = (f) => (...args) => {
    const callback = typeof args.at(-1) === "function" ? args.pop() : undefined;
    const answer = Promise.resolve().then(() => f(...args));
    if (!callback) return answer;
    answer.then((value) => callback(value), (error) => {
      try {
        Object.defineProperty(runtime, "lastError", { value: { message: error.message }, configurable: true });
        callback();
      } finally {
        delete runtime.lastError;
      }
    });
  };
  function put(api, name, value) {
    for (const root of roots) {
      if (!root[api] || !(name in root[api])) continue;
      try {
        Object.defineProperty(root[api], name, { value, configurable: true, writable: true, enumerable: true });
      } catch { /* a call Chromium will not let go of answers as it would have */ }
    }
  }
  const set = (api, calls) => Object.entries(calls).forEach(([name, f]) => put(api, name, both(f)));

  /** An address as Chromium reads one: from the extension's own root. */
  const page = (path) => path && new URL(path, `chrome-extension://${runtime.id}/`).href;

  // How Carbon learns which tab a page of the extension's own is in: Chromium
  // numbers those for nobody else.
  Object.defineProperty(globalThis, "carbonShim", { value: async () => (await ask("here")).id ?? null });

  // --- Events, which Carbon sends in as messages.
  const inWorker = typeof document === "undefined";
  const events = new Map();
  let reported = "";
  let reporting;
  let line;
  function report(wait = 0) {
    reporting ??= setTimeout(() => {
      reporting = undefined;
      const heard = [...events].filter(([, event]) => event.hasListeners()).map(([name]) => name).sort();
      if (heard.join() === reported) return;
      reported = heard.join();
      // The worker's word stands while it sleeps. A page's goes with the page,
      // which is what a connection of its own tells Carbon.
      if (inWorker) return void ask("listen", { events: heard }).catch(() => { reported = ""; });
      if (!line) {
        line = runtime.connect(BRIDGE);
        line.onDisconnect.addListener(() => {
          void runtime.lastError;
          line = undefined;
          reported = "";
          report(1000);
        });
      }
      line.postMessage({ events: heard });
    }, wait);
  }
  function event(api, name) {
    const listeners = new Map();
    const it = {
      addListener(f, filter) { listeners.set(f, filter); report(); },
      removeListener(f) { listeners.delete(f); },
      hasListener: (f) => listeners.has(f),
      hasListeners: () => listeners.size > 0,
      dispatch(...args) {
        for (const [f, filter] of [...listeners]) {
          if (filter && name === "onUpdated" && !passes(filter, args)) continue;
          try { f(...args); } catch (error) { setTimeout(() => { throw error; }); }
        }
      },
    };
    events.set(`${api}.${name}`, it);
    put(api, name, it);
  }
  const passes = ({ tabId, windowId, urls, properties }, [id, changed, tab]) =>
    (tabId === undefined || tabId === id) && (windowId === undefined || windowId === tab.windowId)
    && (!urls || urls.some((pattern) => like(pattern, tab.url))) && (!properties || properties.some((name) => name in changed));

  const outside = runtime.onMessageExternal;
  const hear = outside?.addListener.bind(outside);
  hear?.((message, sender, reply) => {
    if (sender.id !== BRIDGE) return;
    if (message.carbon === "event") events.get(message.name)?.dispatch(...message.args);
    // One of its contexts answers, and the worker is the one always there.
    if (message.carbon !== "button" || !inWorker) return;
    button(message.tab).then(reply, () => reply(null));
    return true;
  });
  // The extension's own listeners never see Carbon's messages.
  const wrapped = new Map();
  for (const root of roots) {
    const it = root.runtime.onMessageExternal;
    if (!it) continue;
    const [add, remove, has] = ["addListener", "removeListener", "hasListener"].map((name) => it[name].bind(it));
    const own = {
      addListener(f) {
        const quiet = wrapped.get(f) ?? ((message, sender, reply) => (sender.id === BRIDGE ? undefined : f(message, sender, reply)));
        wrapped.set(f, quiet);
        add(quiet);
      },
      removeListener: (f) => wrapped.has(f) && remove(wrapped.get(f)),
      hasListener: (f) => wrapped.has(f) && has(wrapped.get(f)),
    };
    for (const [name, f] of Object.entries(own)) {
      try { Object.defineProperty(it, name, { value: f, configurable: true }); } catch { /* it hears a little more than it should */ }
    }
  }

  // --- Tabs.
  function like(pattern, url) {
    if (!url) return false;
    if (pattern === "<all_urls>") return /^(https?|file|wss?|ftp):/.test(url);
    const [, scheme, host, path] = /^(\*|[a-z-]+):\/\/([^/]*)(\/.*)$/.exec(pattern) ?? [];
    if (!scheme) return false;
    const at = new URL(url);
    const kind = at.protocol.slice(0, -1);
    if (scheme === "*" ? !/^(https?|wss?)$/.test(kind) : scheme !== kind) return false;
    const [name, port] = host.split(":");
    if (port && port !== "*" && port !== at.port) return false;
    const bare = name.replace(/^\*\./, "");
    if (name && name !== "*" && at.hostname !== name && !(name !== bare && (at.hostname === bare || at.hostname.endsWith(`.${bare}`)))) return false;
    return glob(path).test(at.pathname + at.search);
  }
  const glob = (text) => new RegExp(`^${text.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
  const CURRENT = -2;
  const windowOf = (id, focused) => (id === undefined || id === CURRENT ? focused : id);

  async function query(asked = {}) {
    const { tabs, focused } = await ask("tabs");
    const { url, title, currentWindow, lastFocusedWindow, windowId, windowType, ...rest } = asked;
    return tabs.filter((tab) => {
      const front = tab.windowId === focused;
      return (currentWindow === undefined || currentWindow === front)
        && (lastFocusedWindow === undefined || lastFocusedWindow === front)
        && (windowId === undefined || windowOf(windowId, focused) === tab.windowId)
        && (windowType === undefined || windowType === "normal" || (windowType === "popup" && tab.windowId >= 900000))
        && (url === undefined || [url].flat().some((pattern) => like(pattern, tab.url)))
        && (title === undefined || (tab.title !== undefined && glob(title).test(tab.title)))
        && Object.entries(rest).every(([key, value]) => (key === "muted" ? !value : !(key in tab) || tab[key] === value));
    });
  }
  async function find(id) {
    const tab = (await query()).find((tab) => tab.id === id);
    if (!tab) throw new Error(`No tab with id: ${id}.`);
    return tab;
  }
  async function front() {
    const [tab] = await query({ active: true, currentWindow: true });
    if (!tab) throw new Error("No active tab.");
    return tab;
  }
  /** For calls whose first argument, a tab id, may be left out. */
  const onTab = (name) => async (...args) => {
    const id = typeof args[0] === "number" ? args.shift() : (await front()).id;
    return native("tabs", name)(id, ...args.filter((arg) => arg != null));
  };

  if (real.tabs) {
    set("tabs", {
      query,
      get: find,
      // Chromium's own answer to this freezes the page for good, measured.
      async getCurrent() {
        if (inWorker) return undefined;
        const { tab, known } = await ask("here");
        // A popup is in no tab, though Chromium takes the view it is in for one.
        const popup = location.href.split(/[?#]/)[0] === page(runtime.getManifest().action?.default_popup);
        return known || !popup ? tab : undefined;
      },
      create: ({ url, active, selected } = {}) => ask("create", { url: page(url), active: active ?? selected }),
      async duplicate(id) { return ask("create", { url: (await find(id)).url }); },
      async update(...args) {
        const id = typeof args[0] === "number" ? args.shift() : (await front()).id;
        const { url, active, highlighted, selected } = args[0] ?? {};
        if (url !== undefined) await native("tabs", "update")(id, { url });
        if (active ?? highlighted ?? selected) await ask("activate", { tab: id });
        return find(id);
      },
      async highlight({ tabs, windowId }) {
        const { focused } = await ask("tabs");
        const [first] = await query({ windowId: windowOf(windowId, focused), index: [tabs].flat()[0] });
        if (first) await ask("activate", { tab: first.id });
        return chrome.windows.get(first?.windowId ?? focused, { populate: true });
      },
      remove: (ids) => ask("close", { ids: [ids].flat() }),
      // Carbon's reader puts tabs in order.
      async move(ids) { return Array.isArray(ids) ? Promise.all(ids.map(find)) : find(ids); },
      async captureVisibleTab(...args) {
        const { format = "jpeg", quality } = args.find((arg) => arg && typeof arg === "object") ?? {};
        return ask("capture", { format, quality });
      },
      async group() { throw new Error("Carbon has no tab groups."); },
      async ungroup() {},
      ...Object.fromEntries(["reload", "goBack", "goForward", "getZoom", "setZoom", "getZoomSettings", "setZoomSettings", "detectLanguage"].map((name) => [name, onTab(name)])),
    });
    for (const name of ["onCreated", "onUpdated", "onActivated", "onHighlighted", "onRemoved", "onMoved", "onAttached", "onDetached", "onReplaced"]) event("tabs", name);
  }

  // --- Windows: one for each of Carbon's sessions, and one for each tab an
  // extension asked for as a window.
  async function windows() {
    const { tabs, focused, popouts } = await ask("tabs");
    const all = new Map(focused === -1 ? [] : [[focused, []]]);
    for (const tab of tabs) all.set(tab.windowId, [...(all.get(tab.windowId) ?? []), tab]);
    return [...all].map(([id, tabs]) => ({
      id, tabs, focused: id === focused, type: popouts.find((popout) => popout.window === id)?.type ?? "normal", state: "normal",
      alwaysOnTop: false, incognito: false, left: 0, top: 0, width: tabs[0]?.width ?? 1280, height: tabs[0]?.height ?? 800,
    }));
  }
  const shown = (window, populate) => {
    const { tabs, ...rest } = window;
    return populate ? window : rest;
  };
  async function getWindow(id, { populate } = {}) {
    const all = await windows();
    const found = id === undefined || id === CURRENT ? all.find((window) => window.focused) ?? all[0] : all.find((window) => window.id === id);
    if (!found) throw new Error(id === undefined ? "No current window" : `No window with id: ${id}.`);
    return shown(found, populate);
  }
  if (real.windows) {
    set("windows", {
      get: getWindow,
      getCurrent: (options) => getWindow(undefined, options),
      getLastFocused: (options) => getWindow(undefined, options),
      async getAll({ populate, windowTypes } = {}) {
        return (await windows()).filter((window) => !windowTypes || windowTypes.includes(window.type)).map((window) => shown(window, populate));
      },
      async create({ url, type, focused } = {}) {
        const [first, ...rest] = [url].flat().map(page);
        const tab = await ask("create", { url: first, active: focused, popout: type === "popup" || type === "panel" });
        for (const url of rest) await ask("create", { url, active: false });
        return getWindow(tab.windowId, { populate: true });
      },
      async update(id, { focused } = {}) {
        const window = await getWindow(id, { populate: true });
        // Bringing another of the reader's sessions up is theirs to do.
        if (focused && window.type === "popup" && window.tabs[0]) await ask("activate", { tab: window.tabs[0].id });
        return shown(window);
      },
      async remove(id) {
        const window = await getWindow(id, { populate: true });
        if (window.type !== "popup") throw new Error("Carbon does not let extensions close a session’s tabs all at once.");
        await ask("close", { ids: window.tabs.map((tab) => tab.id) });
      },
    });
    for (const name of ["onCreated", "onRemoved", "onFocusChanged", "onBoundsChanged"]) event("windows", name);
  }

  // --- The toolbar button.
  async function panelOf(tabId) {
    const { path } = (await native("sidePanel", "getOptions")?.({ tabId }).catch(() => undefined)) ?? {};
    return page(path ?? runtime.getManifest().side_panel?.default_path);
  }
  async function button(tabId) {
    const on = tabId === undefined ? {} : { tabId };
    const read = (name) => native("action", name)?.(on).catch(() => undefined);
    const [popup, title, badge, color, enabled, behavior] = await Promise.all([
      read("getPopup"), read("getTitle"), read("getBadgeText"), read("getBadgeBackgroundColor"),
      native("action", "isEnabled")?.(tabId).catch(() => true), native("sidePanel", "getPanelBehavior")?.().catch(() => undefined),
    ]);
    // `<<…>>` stands for a count Chromium draws itself and tells nobody.
    const panel = behavior?.openPanelOnActionClick ? await panelOf(tabId) : undefined;
    return { acts: !!real.action, popup: popup || null, title: title || null, badge: badge && !badge.startsWith("<<") ? badge : null, color: color ?? null, enabled: enabled !== false, panel: panel ?? null };
  }
  if (real.action) {
    event("action", "onClicked");
    set("action", { openPopup: () => ask("popup") });
  }
  if (real.sidePanel) {
    set("sidePanel", { async open({ tabId } = {}) { await ask("create", { url: await panelOf(tabId) }); } });
  }

  // --- What would have opened a window of Chrome's own.
  const { options_page, options_ui } = runtime.getManifest();
  set("runtime", {
    async openOptionsPage() {
      const url = page(options_ui?.page ?? options_page);
      if (!url) throw new Error("Could not create an options page.");
      const open = real.tabs && (await query({})).find((tab) => tab.url?.split("#")[0] === url);
      await (open ? ask("activate", { tab: open.id }) : ask("create", { url }));
    },
  });
  if (real.identity) {
    set("identity", {
      launchWebAuthFlow: ({ url, interactive = false }) => ask("signIn", { url, interactive }),
      async getAuthToken() { throw new Error("Carbon has no Google account of its own to sign in with."); },
    });
  }
  if (real.permissions) {
    // Chromium's prompt needs a window it does not have.
    set("permissions", { request: (wanted) => native("permissions", "contains")(wanted) });
  }
  report();
})();
