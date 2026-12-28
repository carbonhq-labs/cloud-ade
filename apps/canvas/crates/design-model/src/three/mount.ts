  return { scene, camera, update, animated: spins.length > 0 }
}

// Give the canvas a CSS size. Call the returned function on unmount.
export default function mount(canvas: HTMLCanvasElement) {
  const { scene, camera, update, animated } = createScene()
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true })
  const start = performance.now()
  const position = camera.position.clone()
  const rotation = camera.quaternion.clone()
  const orbit = new THREE.Quaternion()
  const angles = new THREE.Euler(0, 0, 0, 'YXZ')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  let frame = 0
  let disposed = false
  function draw() {
    frame = 0
    if (disposed) return
    camera.position.copy(position).applyQuaternion(orbit)
    camera.quaternion.copy(orbit).multiply(rotation)
    camera.updateProjectionMatrix()
    update(reduced.matches ? 0 : (performance.now() - start) / 1000)
    renderer.render(scene, camera)
    if (animated && !reduced.matches) requestDraw()
  }
  function requestDraw() {
    if (!disposed && !frame) frame = requestAnimationFrame(draw)
  }
  function resize() {
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight)
    camera.aspect = w / h
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    renderer.setSize(w, h, false)
    requestDraw()
  }
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  resize()

  const previous = canvas.style.touchAction
  canvas.style.touchAction = 'none'
  const events = new AbortController()
  const { signal } = events
  reduced.addEventListener('change', requestDraw, { signal })
  let x = 0, y = 0
  canvas.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return
    x = e.clientX
    y = e.clientY
    canvas.setPointerCapture(e.pointerId)
  }, { signal })
  canvas.addEventListener('pointermove', e => {
    if (!canvas.hasPointerCapture(e.pointerId)) return
    angles.y -= (e.clientX - x) * 0.01
    angles.x = THREE.MathUtils.clamp(angles.x - (e.clientY - y) * 0.01, -1.55, 1.55)
    orbit.setFromEuler(angles)
    x = e.clientX
    y = e.clientY
    requestDraw()
  }, { signal })
  canvas.addEventListener('wheel', e => {
    e.preventDefault()
    const amount = e.deltaY * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? canvas.clientHeight : 1)
    camera.zoom = THREE.MathUtils.clamp(camera.zoom * Math.exp(-amount * 0.002), 0.25, 4)
    requestDraw()
  }, { signal, passive: false })

  return () => {
    disposed = true
    cancelAnimationFrame(frame)
    events.abort()
    observer.disconnect()
    canvas.style.touchAction = previous
    scene.traverse(object => {
      if (object instanceof THREE.Mesh) {
        object.geometry.dispose()
        object.material.dispose()
      }
    })
    renderer.dispose()
  }
}
