// The page Carbon frames for one canvas. The address carries what it needs after the #, which
// never reaches a server: the token, the colours and the id of the design.
import init from './app.js'
import { others } from './people.js'

const file = document.querySelector('script[data-wasm]').dataset
const find = (id) => document.getElementById(id)
const design = /^\/design\/([\w-]+)$/.exec(location.pathname)?.[1]
const hidden = new URLSearchParams(location.hash.slice(1))
const token = hidden.get('token')
history.replaceState(null, '', location.pathname)

const tab = Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('')
const say = (message, transfer = []) => window.parent.postMessage({ carbon: true, ...message }, '*', transfer)

let failed = false
let ready = false
function fail(reason) {
  if (failed) return
  failed = true
  find('reason').textContent = reason
  find('loading').hidden = true
  find('failed').hidden = find('boot').hidden = false
  say({ kind: 'failed', reason })
}

function paint(look) {
  if (typeof look !== 'string') return
  window.designPage.look = look
  let colours
  try { colours = JSON.parse(look) } catch { return }
  const root = document.documentElement.style
  root.colorScheme = colours.dark ? 'dark' : 'light'
  for (const [name, value] of Object.entries(colours)) if (typeof value === 'string') root.setProperty(`--${name}`, value)
  window.dispatchEvent(new Event('design-look'))
}

/** Chords Carbon keeps for itself, which this page would otherwise swallow. */
let chords = []
/** By the character, so a chord follows the keyboard's layout, except where Option has changed it. */
const holds = (event, chord) =>
  event.metaKey === chord.meta && event.ctrlKey === chord.ctrl && event.altKey === chord.alt && event.shiftKey === chord.shift &&
  (event.code === chord.code || event.key.toLowerCase() === chord.key ||
    (chord.alt && chord.key?.length === 1 && event.code === `Key${chord.key.toUpperCase()}`))
window.addEventListener('keydown', event => {
  if (event.isComposing || !chords.some(chord => holds(event, chord))) return
  event.preventDefault()
  event.stopImmediatePropagation()
  const { key, code, metaKey, ctrlKey, altKey, shiftKey, repeat } = event
  say({ kind: 'key', init: { key, code, metaKey, ctrlKey, altKey, shiftKey, repeat } })
}, { capture: true })
// WebKit won't let a script focus the canvas until the reader has done something in this frame, so
// after a press in Carbon's own bar the first key lands on nothing.
window.addEventListener('keydown', event => {
  const canvas = document.querySelector('canvas')
  if (event.target !== document.body || !canvas) return
  canvas.focus()
  event.stopImmediatePropagation()
  if (!canvas.dispatchEvent(new KeyboardEvent('keydown', event))) event.preventDefault()
}, { capture: true })
window.addEventListener('focus', () => say({ kind: 'focus' }))

window.addEventListener('message', ({ source, data }) => {
  if (source !== window.parent || !data?.carbon) return
  if (data.kind === 'look') paint(data.look)
  else if (data.kind === 'chords') chords = data.chords
  else if (data.kind === 'command') {
    window.designPage.command = String(data.id)
    window.dispatchEvent(new Event('design-command'))
  }
  else if (data.kind === 'focus') document.querySelector('canvas')?.focus()
  else if (data.kind === 'wheel') wheel(data)
  else if (data.kind === 'crop') crop(data)
  else if (data.kind === 'people') people.hear(data)
  else if (data.kind === 'shown') {
    shown = data.shown
    people.show(shown)
    if (shown) send()
  }
})

const headers = () => ({ Authorization: `Bearer ${token}`, 'X-Design-Sync': '1' })

/** Carbon's Ask overlay takes the pointer, and hands on what scrolls or zooms the board. */
function wheel({ x: clientX, y: clientY, ...turn }) {
  const canvas = document.querySelector('canvas')
  if (!canvas) return
  const at = { clientX, clientY, bubbles: true, cancelable: true, pointerType: 'mouse', pointerId: 1 }
  canvas.dispatchEvent(new PointerEvent('pointermove', at))
  canvas.dispatchEvent(new WheelEvent('wheel', { ...at, ...turn }))
}
/** The server draws a note's picture, since a page can't read its own graphics back. */
async function crop({ id, page, rect }) {
  let bytes = null
  try {
    const answer = await fetch(`/design/${design}/region`, { method: 'POST', headers: headers(), body: JSON.stringify({ page, rect }), signal: AbortSignal.timeout(30000) })
    if (answer.ok) bytes = await answer.arrayBuffer()
  } catch { /* The note goes without one. */ }
  say({ kind: 'crop', id, bytes }, bytes ? [bytes] : [])
}

/** Agents read what is selected from the server, which forgets it unless it hears again. */
let selected = null
let sending = null
/** Carbon keeps a canvas open behind another tab, and there nobody has anything selected. */
let shown = true
function send() {
  if (selected && shown && !document.hidden) fetch(`/design/${design}/focus`, { method: 'POST', headers: headers(), body: selected }).catch(() => {})
}
function select(json) {
  selected = json
  clearTimeout(sending)
  sending = setTimeout(send, 60)
  say({ kind: 'selection', selection: JSON.parse(json) })
}
setInterval(send, 15000)
document.addEventListener('visibilitychange', () => { if (!document.hidden) send() })

const retries = new Set()
function retryNow() { for (const resume of [...retries]) resume() }
document.addEventListener('visibilitychange', () => { if (!document.hidden) retryNow() })

const people = others(find('people'), say)

window.open = url => { say({ kind: 'link', url: String(url) }); return null }

/** The editor calls these. */
window.designPage = {
  token, select, fail, retryNow,
  look: null,
  chat: hidden.get('chat'),
  asks: hidden.get('asks'),
  tab: () => tab,
  // Said after every frame. Carbon answers with its colours, which draw another.
  ready: () => {
    if (failed || ready) return
    ready = true
    find('boot').hidden = true
    say({ kind: 'ready' })
  },
  retry: ms => new Promise(resolve => {
    const resume = () => { clearTimeout(timer); retries.delete(resume); resolve() }
    const timer = setTimeout(resume, ms)
    retries.add(resume)
  }),
  /** A web view may not take a download, so Carbon saves the file. */
  download: (name, bytes) => {
    const copy = bytes.slice().buffer
    say({ kind: 'download', name, bytes: copy }, [copy])
  },
  /** What Carbon's top bar shows: the editor draws none of its own. */
  bar: json => say({ kind: 'bar', bar: JSON.parse(json) }),
  /** Where Carbon may float its composer. */
  board: ([x, y, width, height]) => {
    people.board({ x, y, width, height })
    say({ kind: 'board', board: { x, y, width, height } })
  },
  /** For a canvas others have open too: what to tell them, and where theirs stands here. */
  here: json => people.here(JSON.parse(json)),
  outlines: json => people.outlines(JSON.parse(json)),
  placed: ([x, y, zoom]) => people.placed({ x, y, zoom }),
  follow: on => say({ kind: 'follow', on }),
  /** What Carbon's Ask overlay needs: whether to show, what is on the page and where the page lies. */
  ask: on => say({ kind: 'ask', on }),
  layers: json => say({ kind: 'layers', ...JSON.parse(json) }),
  camera: ([x, y, zoom]) => say({ kind: 'camera', camera: { x, y, zoom } }),
  unpair: () => say({ kind: 'lost' }),
  // Nothing is kept between visits: the server is on this computer or one connection away.
  read: async () => undefined,
  write: () => {},
  prune: () => {},
  end: () => {},
  early: () => undefined,
  logOut: async () => true,
}

async function checkGraphics() {
  if (!navigator.gpu) throw new Error('This web view has no WebGPU, which the canvas draws with. On a Mac it needs macOS 26 or later.')
  let timer
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('The graphics card is not answering. Restart Carbon and try again.')), 20000) })
  const adapter = await Promise.race([navigator.gpu.requestAdapter().catch(() => null), late]).finally(() => clearTimeout(timer))
  if (!adapter) throw new Error('WebGPU found no graphics card to draw the canvas with.')
}

// Without promise integration the two calls that could wait for the graphics card answer at once.
WebAssembly.Suspending ??= function (call) { return call }

paint(hidden.get('look'))
find('again').addEventListener('click', () => say({ kind: 'lost' }))
try {
  if (!token || !design) throw new Error('Open this canvas from Carbon.')
  const program = WebAssembly.compileStreaming(fetch(file.wasm))
  program.catch(() => {})
  await checkGraphics()
  await init({ module_or_path: await program })
} catch (error) {
  fail(error instanceof Error && error.message ? error.message : 'The canvas stopped while starting.')
}
