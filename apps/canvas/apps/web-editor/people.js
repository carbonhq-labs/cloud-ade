// The other people on a canvas a workspace shares: their pointers and outlines over the board, and what
// this person shows them. Drawn here rather than in the editor, so a pointer moves without a new frame.
const SAY_MS = 50
const FAR = 1e7
const near = values => Array.isArray(values) && values.every(v => Number.isFinite(v) && Math.abs(v) < FAR)
const POINTER = '<svg viewBox="0 0 18 18"><path d="M2.5 2 15 7.2 9.4 9.3 7 15Z"/></svg>'

export function others(layer, say) {
  let people = []
  let boxes = new Map()
  let board = { x: 0, y: 0, width: 0, height: 0 }
  let camera = { x: 0, y: 0, zoom: 1 }
  /** What the editor says of this person. Nothing before it is asked, on a canvas only they have. */
  let state = null
  let at = null
  let shown = true
  let said = ''
  let timer = null
  const drawn = new Map()
  let heard = ''

  function tell() {
    if (!state || timer) return
    timer = setTimeout(() => {
      timer = null
      // Nothing says that nobody looks, as in a tab behind another.
      const next = shown ? { ...state, at: at && toPage(at) } : null
      const json = JSON.stringify(next)
      if (json === said) return
      said = json
      say({ kind: 'here', state: next })
    }, SAY_MS)
  }
  const toPage = ([x, y]) => [(x - board.x - camera.x) / camera.zoom, (y - board.y - camera.y) / camera.zoom].map(v => Math.round(v * 10) / 10)
  const over = ({ clientX: x, clientY: y }) => x >= board.x && y >= board.y && x <= board.x + board.width && y <= board.y + board.height

  window.addEventListener('pointermove', event => { at = over(event) ? [event.clientX, event.clientY] : null; tell() }, { capture: true, passive: true })
  document.documentElement.addEventListener('pointerleave', () => { at = null; tell() })

  function place(element, x, y) {
    element.style.transform = `translate(${Math.round(x * camera.zoom + camera.x)}px, ${Math.round(y * camera.zoom + camera.y)}px)`
  }
  function draw() {
    const seats = new Set()
    for (const { seat, name, color, agent, own, state: theirs } of people) {
      // The editor draws the agents of this computer itself.
      if (!theirs || !state || own || (!agent && (theirs.page ?? null) !== state.page)) continue
      const rects = (boxes.get(seat) ?? []).filter(near)
      const pointer = near(theirs.at) && theirs.at.length === 2 ? theirs.at : null
      if (!rects.length && !pointer) continue
      seats.add(seat)
      let mark = drawn.get(seat)
      if (!mark) {
        mark = document.createElement('div')
        drawn.set(seat, mark)
        layer.append(mark)
      }
      mark.style.setProperty('--person', color)
      mark.querySelectorAll('i, .tag').forEach(old => old.remove())
      for (const [x, y, width, height] of rects) {
        const box = document.createElement('i')
        box.style.width = `${Math.max(3, width * camera.zoom)}px`
        box.style.height = `${Math.max(3, height * camera.zoom)}px`
        place(box, x, y)
        mark.prepend(box)
      }
      let arrow = mark.querySelector('.pointer')
      if (pointer && !arrow) {
        arrow = document.createElement('div')
        arrow.className = 'pointer'
        arrow.innerHTML = POINTER
        arrow.append(document.createElement('b'))
        mark.append(arrow)
      }
      if (pointer) {
        arrow.lastChild.textContent = name
        place(arrow, ...pointer)
      } else {
        // An agent has no pointer, so its name stands on what it works on.
        arrow?.remove()
        const tag = document.createElement('b')
        tag.className = 'tag'
        tag.textContent = name
        mark.append(tag)
        const [x, y] = rects[0]
        tag.style.transform = `translate(${Math.round(x * camera.zoom + camera.x)}px, ${Math.round(y * camera.zoom + camera.y) - 22}px)`
      }
    }
    for (const [seat, mark] of drawn) if (!seats.has(seat)) { mark.remove(); drawn.delete(seat) }
  }
  // Pointers glide between two places on the page, and stand still on it while the camera moves.
  let settle = null
  function still() {
    layer.classList.add('still')
    clearTimeout(settle)
    settle = setTimeout(() => layer.classList.remove('still'), 100)
  }

  return {
    hear({ people: now, follow }) {
      people = now
      // The pointers are drawn here. Telling the editor of each move would have it draw its whole page again.
      const told = JSON.stringify({ people: now.filter(({ state }) => state).map(({ seat, agent, state }) => JSON.stringify({ ...state, at: undefined, seat, agent: !!agent })), follow })
      if (told !== heard) {
        window.designPage.people = heard = told
        window.dispatchEvent(new Event('design-people'))
      }
      draw()
    },
    here(next) {
      const turned = next.page !== state?.page
      state = next
      if (turned) draw()
      tell()
    },
    outlines(next) { boxes = new Map(next); draw() },
    placed(next) { camera = next; still(); draw(); tell() },
    board(next) {
      board = next
      Object.assign(layer.style, { left: `${next.x}px`, top: `${next.y}px`, width: `${next.width}px`, height: `${next.height}px` })
      still()
      tell()
    },
    show(now) { shown = now; tell() },
  }
}
