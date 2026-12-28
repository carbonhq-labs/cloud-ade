// Three's default loading manager constructs a controller even for procedural
// geometry. This interpreter has no fetch, asset loader, timers or browser.
globalThis.AbortController ??= class {};
globalThis.console ??= { warn() {}, error() {}, log() {} };
