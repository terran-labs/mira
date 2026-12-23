import * as T from 'three'
import { brushTexture, distantNeedleTexture, makeForest, makeUnderstory, needleTexture } from './forest'
import { clamp, contactMap, ground, refineTerrainShelf, terrain, type Contact } from './land'
import { climate, makeSky } from './light'
import { cover } from './shore'
import { bark, plants, stone } from './surfaces'
import { makeTraverse, traverseShelf, traverseView } from './traverse'
import { lake } from './water'

type Quality = 'auto' | 'low' | 'high'
type Stats = Record<string, number | string>

const views = [
  { eye: [0, 2.85, 35], target: [-5, 22, -157] },
  { eye: [-27, 0, 13], target: [-24, 8.4, -19] },
  { eye: [38, 0, 13], target: [51, 10, -17] },
] as const

export function mountScene(host: HTMLElement, onStats: (stats: Stats) => void) {
  const startedAt = performance.now()
  const renderer = new T.WebGLRenderer({ antialias: false, alpha: false, powerPreference: 'high-performance' })
  let shaderError = ''
  renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
    shaderError = [gl.getShaderInfoLog(vertex), gl.getShaderInfoLog(fragment), gl.getProgramInfoLog(program)]
      .filter(Boolean).join('\n').trim() || 'Alpine shader linking failed'
  }
  renderer.toneMapping = T.ACESFilmicToneMapping
  renderer.toneMappingExposure = 1.12
  renderer.info.autoReset = false
  const canvas = renderer.domElement
  canvas.tabIndex = 0
  canvas.setAttribute('aria-label', 'Alpine landscape. Drag or use the arrow keys to look around. Use plus and minus to zoom.')
  Object.assign(canvas.style, { display: 'block', width: '100%', height: '100%', touchAction: 'pan-y', cursor: 'grab' })
  const events = new AbortController()
  const signal = events.signal
  const world = new T.Scene()
  const light = climate()
  let haze = .55
  light.setHaze(haze)
  const eye = light.uniforms.eye.value
  const camera = new T.PerspectiveCamera(54, 1, .21, 1200)
  const contacts: Contact[] = []
  const needleMap = needleTexture()
  const distantMap = distantNeedleTexture(needleMap)
  const brushMap = brushTexture()
  const forest = makeForest(bark(light.uniforms), plants(light.uniforms, needleMap), plants(light.uniforms, distantMap), contacts)
  const understory = makeUnderstory(plants(light.uniforms, brushMap), contacts)
  const rocks = stone(light.uniforms, null, false)
  const shore = cover(rocks, plants(light.uniforms), contacts)
  const contact = contactMap(contacts)
  const landMaterial = stone(light.uniforms, contact, true)
  const landHigh = new T.Mesh(terrain(false), landMaterial)
  const baselineLow = terrain(true)
  const landLow = new T.Mesh(baselineLow, landMaterial)
  const water = lake(light.uniforms)
  world.add(makeSky(light.uniforms), landHigh, landLow, forest.root, understory, shore.root, water)

  const coarsePointer = window.matchMedia('(pointer: coarse)')
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
  const direction = new T.Vector3()
  const detailEye = new T.Vector3(Infinity, 0, 0)
  let width = 0, height = 0, quality: Quality = 'auto', low = false
  let view = 0, turn = 0, tilt = 0, zoom = 1
  let travel = 0
  let traverse: ReturnType<typeof makeTraverse> | undefined
  let sharedShelf: {
    geometry: T.BufferGeometry
    traverse: ReturnType<typeof makeTraverse>
    extraTriangles: number
  } | undefined
  let traverseStats: Stats = {}
  let frameStats: Stats = {}
  let raf = 0, disposed = false, ready = false, contextLost = false, intersecting = false
  let previous = 0, reportAt = 0, firstSubmitMs = 0, sceneTime = 0
  let autoScale = 1
  const timings: number[] = []
  let pointer: { id: number; x: number; y: number; touch: boolean; dragged: boolean } | undefined

  function resetSamples() {
    previous = 0
    reportAt = 0
    timings.length = 0
  }

  function getTraverse() {
    if (sharedShelf && landLow.geometry === sharedShelf.geometry) return sharedShelf.traverse
    return traverse ??= makeTraverse(baselineLow, landHigh.geometry, shore.clearance)
  }

  function releaseSharedShelf() {
    landLow.geometry = baselineLow
    sharedShelf?.geometry.dispose()
    sharedShelf = undefined
  }

  function updateCamera() {
    if (view === traverseView) {
      const survey = getTraverse().sample(travel, low)
      camera.position.copy(survey.position)
      direction.copy(survey.target)
      traverseStats = {
        ...survey.stats,
        traverseExtraTriangles: sharedShelf && landLow.geometry === sharedShelf.geometry ? sharedShelf.extraTriangles : 0,
      }
    } else {
      const preset = views[view]
      const [x, y, z] = preset.eye
      const floor = view === 0 ? y : Math.max(ground(x,z) + 2.12, shore.clearance(x,z))
      camera.position.set(x, floor, z)
      direction.fromArray(preset.target)
      traverseStats = {}
    }
    direction.sub(camera.position).normalize()
    const heading = Math.atan2(direction.x, -direction.z) + turn
    const pitch = clamp(Math.asin(clamp(direction.y, -1, 1)) + tilt, -.57, .73)
    direction.set(Math.sin(heading) * Math.cos(pitch), Math.sin(pitch), -Math.cos(heading) * Math.cos(pitch))
    camera.lookAt(direction.add(camera.position))
    eye.copy(camera.position)
    // Phone framing preserves the shore on both sides of the inlet.
    const vertical = T.MathUtils.radToDeg(2 * Math.atan(Math.tan(T.MathUtils.degToRad(30)) / camera.aspect))
    camera.fov = clamp(Math.max(54, vertical) / zoom, 31, 89)
    camera.updateProjectionMatrix()
    water.forceUpdate = true
  }

  function updateDetail() {
    if (detailEye.distanceToSquared(eye) < 1) return
    detailEye.copy(eye)
    forest.update(eye, low)
    shore.update(eye, low)
  }

  function resize() {
    const rect = host.getBoundingClientRect()
    width = Math.round(rect.width)
    height = Math.round(rect.height)
    if (width < 2 || height < 2) return
    low = quality === 'low' || (quality === 'auto' && (coarsePointer.matches || width < 720))
    landHigh.visible = !low
    landLow.visible = low
    light.uniforms.detail.value = low ? 0 : 1
    const pixelCap = low ? 480_000 : 1_600_000
    const ratio = Math.min(devicePixelRatio || 1, low ? 1 : 1.35, Math.sqrt(pixelCap / (width * height))) * autoScale
    renderer.setPixelRatio(ratio)
    renderer.setSize(width, height, false)
    camera.aspect = width / height
    const scale = Math.min(low ? .36 : .53, (low ? 330 : 720) / Math.max(width,height))
    water.getRenderTarget().setSize(Math.max(2, Math.round(width * scale)), Math.max(2, Math.round(height * scale)))
    updateCamera()
    detailEye.set(Infinity, 0, 0)
    updateDetail()
    resetSamples()
  }

  function report(now: number) {
    if (timings.length < 24 || now < reportAt) return
    reportAt = now + 850
    const sorted = timings.slice().sort((a,b) => a-b)
    const quantile = (p: number) => sorted[Math.round((sorted.length - 1) * p)]
    const mean = timings.reduce((sum, ms) => sum + ms, 0) / timings.length
    const render = renderer.info.render
    frameStats = {
      fps: mean > 0 ? Math.round(1000 / mean) : 0,
      frameP50Ms: Number(quantile(.5).toFixed(1)),
      frameP90Ms: Number(quantile(.9).toFixed(1)),
      frameP95Ms: Number(quantile(.95).toFixed(1)),
      frameP99Ms: Number(quantile(.99).toFixed(1)),
      drawCalls: render.calls,
      triangles: render.triangles,
      pixelRatio: Number(renderer.getPixelRatio().toFixed(2)),
      quality: low ? 'low' : 'high',
      frameSamples: timings.length,
      firstSubmitMs: Math.round(firstSubmitMs),
      bufferWidth: canvas.width,
      bufferHeight: canvas.height,
    }
    onStats({ ...frameStats, ...traverseStats })
    if (disposed) return
    if (quality === 'auto' && low && timings.length >= 90 && quantile(.5) > 22 && autoScale > .70) {
      autoScale = Math.max(.70, autoScale * .88)
      resize()
    }
  }

  function frame(now: number) {
    raf = 0
    if (disposed || contextLost || document.hidden || !ready || !intersecting) return
    if (width > 1 && height > 1) {
      if (previous && now > previous) {
        const interval = now - previous
        sceneTime += Math.min(interval, 80) * .001
        if (timings.length === 180) timings.shift()
        timings.push(interval)
      }
      light.uniforms.clock.value = reduceMotion.matches ? 0 : sceneTime
      previous = now
      renderer.info.reset()
      renderer.render(world, camera)
      if (shaderError) {
        ready = false
        onStats({ status: 'Alpine shader failed', error: shaderError })
        return
      }
      if (!firstSubmitMs) firstSubmitMs = performance.now() - startedAt
      report(now)
    }
    if (!disposed) raf = requestAnimationFrame(frame)
  }

  function resume() {
    if (raf || disposed || contextLost || document.hidden || !ready || !intersecting) return
    resetSamples()
    raf = requestAnimationFrame(frame)
  }

  function orbit(dx: number, dy: number) {
    turn = clamp(turn + dx, -.74, .74)
    tilt = clamp(tilt + dy, -.42, .43)
    updateCamera()
  }

  function changeZoom(delta: number) {
    zoom = clamp(zoom * Math.exp(delta), .76, 1.63)
    updateCamera()
  }

  canvas.addEventListener('pointerdown', (e) => {
    if (pointer || !e.isPrimary || e.button !== 0) return
    const touch = e.pointerType === 'touch'
    pointer = { id: e.pointerId, x: e.clientX, y: e.clientY, touch, dragged: false }
    if (!touch) {
      canvas.setPointerCapture(e.pointerId)
      canvas.style.cursor = 'grabbing'
    }
  }, { signal })
  canvas.addEventListener('pointermove', (e) => {
    if (!pointer || pointer.id !== e.pointerId) return
    const dx = e.clientX - pointer.x, dy = e.clientY - pointer.y
    if (pointer.touch && !pointer.dragged && (Math.abs(dx) < 7 || Math.abs(dy) >= Math.abs(dx))) return
    pointer.dragged = true
    pointer.x = e.clientX
    pointer.y = e.clientY
    orbit(-dx * .0045, dy * .0045)
  }, { signal })
  function release(e: PointerEvent) {
    if (pointer?.id !== e.pointerId) return
    pointer = undefined
    canvas.style.cursor = 'grab'
  }
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    canvas.addEventListener(name, release, { signal })
  }
  canvas.addEventListener('wheel', (e) => {
    if (!e.shiftKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    changeZoom(-clamp(e.deltaY, -90, 90) * .003)
  }, { signal, passive: false })
  canvas.addEventListener('keydown', (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || (e.shiftKey && e.key !== '+')) return
    switch (e.key) {
      case 'ArrowLeft': orbit(-.085, 0); break
      case 'ArrowRight': orbit(.085, 0); break
      case 'ArrowUp': orbit(0, .085); break
      case 'ArrowDown': orbit(0, -.085); break
      case '+':
      case '=': changeZoom(.12); break
      case '-': changeZoom(-.12); break
      default: return
    }
    e.preventDefault()
  }, { signal })
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault()
    contextLost = true
    onStats({ status: 'Graphics context paused' })
  }, { signal })
  canvas.addEventListener('webglcontextrestored', () => {
    contextLost = false
    water.forceUpdate = true
    resume()
  }, { signal })
  document.addEventListener('visibilitychange', resume, { signal })
  coarsePointer.addEventListener('change', resize, { signal })

  host.append(canvas)
  const observer = new ResizeObserver(resize)
  observer.observe(host)
  const intersection = new IntersectionObserver(([entry]) => {
    intersecting = entry.isIntersecting
    if (intersecting) resume()
    else {
      cancelAnimationFrame(raf)
      raf = 0
    }
  })
  intersection.observe(host)
  updateCamera()
  updateDetail()
  resize()
  // Warm every instanced material and the lake before showing the first rendered frame.
  void renderer.compileAsync(world, camera).then(() => {
    if (disposed) return
    if (shaderError) {
      onStats({ status: 'Alpine shader failed', error: shaderError })
      return
    }
    ready = true
    resume()
  }).catch((error: unknown) => {
    if (!disposed) onStats({ status: 'Alpine shader preparation failed', error: String(error) })
  })

  return {
    setLook(i: number) {
      if (disposed || !Number.isInteger(i) || i < 0 || i > 2) return
      light.set(i)
      light.setHaze(haze)
      water.forceUpdate = true
      resetSamples()
    },
    setView(i: number) {
      if (disposed || (i !== traverseView && !views[i])) return
      if (view === traverseView && i !== traverseView) releaseSharedShelf()
      view = i
      turn = tilt = 0
      zoom = 1
      updateCamera()
      updateDetail()
      resetSamples()
      if (ready && !shaderError) onStats({ ...frameStats, ...traverseStats })
    },
    setTravel(fraction: number) {
      if (disposed || !Number.isFinite(fraction)) return
      const next = clamp(fraction)
      if (next === travel) return
      travel = next
      if (view !== traverseView) return
      updateCamera()
      updateDetail()
      if (ready && !shaderError) onStats({ ...frameStats, ...traverseStats })
    },
    getTraverseProfile(): readonly number[] {
      return disposed ? [] : getTraverse().profile
    },
    setSharedShelf(enabled: boolean) {
      if (disposed || view !== traverseView || enabled === (landLow.geometry !== baselineLow)) return
      if (enabled && !sharedShelf) {
        const geometry = refineTerrainShelf(baselineLow, landHigh.geometry, traverseShelf)
        sharedShelf = {
          geometry,
          traverse: makeTraverse(geometry, landHigh.geometry, shore.clearance),
          extraTriangles: (geometry.getIndex()!.count - baselineLow.getIndex()!.count) / 3,
        }
      }
      landLow.geometry = enabled && sharedShelf ? sharedShelf.geometry : baselineLow
      updateCamera()
      updateDetail()
      if (ready && !shaderError) onStats({ ...frameStats, ...traverseStats })
    },
    setHaze(multiplier: number) {
      if (disposed || !Number.isFinite(multiplier)) return
      const next = clamp(multiplier, 0, 1.5)
      if (next === haze) return
      haze = next
      light.setHaze(haze)
      water.forceUpdate = true
    },
    setQuality(q: Quality) {
      if (disposed || quality === q) return
      quality = q
      autoScale = 1
      resize()
      if (view === traverseView && ready && !shaderError) {
        onStats({ ...frameStats, ...traverseStats, quality: low ? 'low' : 'high' })
      }
    },
    dispose() {
      if (disposed) return
      disposed = true
      cancelAnimationFrame(raf)
      events.abort()
      observer.disconnect()
      intersection.disconnect()
      canvas.remove()
      releaseSharedShelf()
      const materials = new Set<T.Material>()
      world.traverse(object => {
        if (!(object instanceof T.Mesh)) return
        object.geometry.dispose()
        if (object === water) return
        const list = Array.isArray(object.material) ? object.material : [object.material]
        for (const material of list) materials.add(material)
        if (object instanceof T.InstancedMesh) object.dispose()
      })
      for (const material of materials) material.dispose()
      water.dispose()
      needleMap.dispose()
      distantMap.dispose()
      brushMap.dispose()
      contact.dispose()
      renderer.dispose()
    },
  }
}
