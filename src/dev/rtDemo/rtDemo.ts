/**
 * Mira × ThreeRT Native WebGPU Path Tracing Demo (`rt-demo.html` / `/?rt=1`).
 *
 * Renders 100% genuine Mira procedural assets (vehicles, Alpine/Volcanic terrain patches,
 * Space Bases with geodesic glass domes, conifers/crystals, headlights) interactively in
 * BOTH ThreeRT's browser WebGPU path tracer (`renderer/web`) AND Standard Mira WebGPU,
 * sharing the exact same scene graph, camera, OrbitControls, and lighting for instant
 * Spacebar A/B comparisons.
 */
import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import {
  buildMiraDemoScene,
  type BuiltMiraDemoScene,
  type DemoSceneId,
  type DemoTimeId,
  type DemoVehicleId,
} from './miraScene'
import { ThreeRtWebBridge, type ThreeRtEnvironmentConfig } from './threeRtBridge'

type RenderMode = 'rt' | 'standard'
type DriveMode = 'parked' | 'cruise' | 'wasd'

const SCENES: { id: DemoSceneId; label: string }[] = [
  { id: 'alpine-base', label: 'Alpine Space Base' },
  { id: 'volcanic-fire', label: 'Volcanic Fire' },
  { id: 'showroom', label: 'Glass Showroom' },
]

const VEHICLES: { id: DemoVehicleId; label: string }[] = [
  { id: 'omega', label: 'Omega' },
  { id: 'buggy', label: 'Buggy' },
  { id: 'cyber', label: 'Cyber' },
  { id: 'jet', label: 'Jet' },
  { id: 'hovercraft', label: 'Hovercraft' },
]

const TIMES: { id: DemoTimeId; label: string }[] = [
  { id: 'golden', label: 'Golden Hour' },
  { id: 'noon', label: 'High Noon' },
  { id: 'twilight', label: 'Twilight' },
  { id: 'night', label: 'Night + Lamps' },
]

const SCALES: { value: number; label: string }[] = [
  { value: 0.5, label: '0.50× Fast' },
  { value: 0.75, label: '0.75× Crisp' },
  { value: 1.0, label: '1.00× Native' },
  { value: 0, label: 'Auto 60' },
]

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T

function buildStdEnvironment(renderer: THREE.WebGPURenderer): THREE.RenderTarget {
  const pmrem = new THREE.PMREMGenerator(renderer)
  const room = new THREE.Scene()
  room.add(new THREE.Mesh(
    new THREE.SphereGeometry(40, 24, 16),
    new THREE.MeshBasicMaterial({ color: 0x3b4a62, side: THREE.BackSide }),
  ))
  const addPanel = (w: number, h: number, x: number, y: number, z: number, color: number, power: number) => {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide }),
    )
    m.position.set(x, y, z)
    m.lookAt(0, 0, 0)
    room.add(m)
  }
  addPanel(14, 30, -10, 24, -4, 0xfff0d8, 5.0)
  addPanel(14, 30, 14, 22, 10, 0xc8e2ff, 3.6)
  addPanel(28, 6, 0, 8, -26, 0xffd7b0, 2.2)
  const floor = new THREE.Mesh(new THREE.CircleGeometry(40, 24), new THREE.MeshBasicMaterial({ color: 0x22262e }))
  floor.rotation.x = -Math.PI / 2
  floor.position.y = -6
  room.add(floor)
  const rt = pmrem.fromScene(room, 0.04)
  room.traverse(o => {
    if ((o as THREE.Mesh).isMesh) {
      const m = o as THREE.Mesh
      m.geometry.dispose()
      ;(m.material as THREE.Material).dispose()
    }
  })
  pmrem.dispose()
  return rt
}

async function main(): Promise<void> {
  const q = new URLSearchParams(location.search)
  let sceneId: DemoSceneId = (SCENES.some(s => s.id === q.get('scene')) ? q.get('scene') : 'alpine-base') as DemoSceneId
  let vehicleId: DemoVehicleId = (VEHICLES.some(v => v.id === q.get('vehicle')) ? q.get('vehicle') : 'omega') as DemoVehicleId
  let timeId: DemoTimeId = (TIMES.some(t => t.id === q.get('time')) ? q.get('time') : 'golden') as DemoTimeId
  let mode: RenderMode = q.get('mode') === 'standard' ? 'standard' : 'rt'
  let rtScale = q.has('scale') ? Number(q.get('scale')) : 0.5
  if (!Number.isFinite(rtScale) || rtScale < 0 || rtScale > 1) rtScale = 0.5
  let driveMode: DriveMode = q.get('drive') === 'cruise' ? 'cruise' : 'parked'
  let headlightsOn = q.has('lamps') ? q.get('lamps') !== '0' : (timeId === 'night' || timeId === 'twilight')
  if (q.get('hud') === '0') document.body.classList.add('hide-hud')

  const rtCanvas = $<HTMLCanvasElement>('rt-canvas')
  const stdCanvas = $<HTMLCanvasElement>('std-canvas')
  const statusEl = $('status')
  const badgeEl = $('badge')
  const metricsEl = $('metrics')

  const showStatus = (html: string | null) => {
    if (html === null) {
      statusEl.hidden = true
    } else {
      statusEl.hidden = false
      statusEl.innerHTML = html
    }
  }

  // Standard Mira WebGPU renderer (runs on stdCanvas for matched A/B comparisons & fallback).
  const stdRenderer = new THREE.WebGPURenderer({ canvas: stdCanvas, antialias: true })
  stdRenderer.setPixelRatio(Math.min(devicePixelRatio || 1, 2))
  stdRenderer.setSize(window.innerWidth, window.innerHeight, false)
  stdRenderer.toneMapping = THREE.ACESFilmicToneMapping
  stdRenderer.toneMappingExposure = 1.05
  stdRenderer.shadowMap.enabled = true
  await stdRenderer.init()
  const stdEnvRt = buildStdEnvironment(stdRenderer)

  const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.1, 400)
  // Attach OrbitControls to `#stage` so orbiting works identically regardless of which canvas is visible!
  const controls = new OrbitControls(camera, $('stage'))
  controls.enableDamping = true
  controls.dampingFactor = 0.08
  controls.maxPolarAngle = Math.PI * 0.49
  controls.minDistance = 2.2
  controls.maxDistance = 42

  const rtBridge = new ThreeRtWebBridge()
  let rtAvailable = true
  let rtErrorMsg = ''
  let built: BuiltMiraDemoScene | null = null
  let envConfig: ThreeRtEnvironmentConfig | null = null
  let rebuilding = false
  let stdFrames = 0
  let stdFps = 0
  let stdLastTs = performance.now()
  let stdFrameMs = 0

  const pressedKeys = new Set<string>()
  window.addEventListener('keydown', e => {
    pressedKeys.add(e.code)
    if (e.code === 'Space' && !e.repeat) {
      e.preventDefault()
      setMode(mode === 'rt' ? 'standard' : 'rt')
    } else if (e.code === 'KeyH' && !e.repeat) {
      document.body.classList.toggle('hide-hud')
    }
  })
  window.addEventListener('keyup', e => { pressedKeys.delete(e.code) })

  const syncCanvases = () => {
    const useRt = mode === 'rt' && rtAvailable
    rtCanvas.classList.toggle('hidden', !useRt)
    stdCanvas.classList.toggle('hidden', useRt)
    document.querySelectorAll<HTMLButtonElement>('.mode-btn').forEach(btn => {
      btn.dataset.active = String(btn.dataset.mode === (useRt ? 'rt' : 'standard'))
    })
  }

  const setMode = (next: RenderMode) => {
    mode = next === 'rt' && !rtAvailable ? 'standard' : next
    syncCanvases()
  }

  const mountRt = async () => {
    if (!built || !envConfig) return
    const w = Math.min(1920, Math.max(640, Math.round(window.innerWidth)))
    const h = Math.min(1080, Math.max(360, Math.round(window.innerHeight)))
    try {
      showStatus('Building ThreeRT WebGPU BVH &amp; physical sky…')
      await rtBridge.mountScene(rtCanvas, built.scene, camera, envConfig, w, h, rtScale)
      rtAvailable = true
      rtErrorMsg = ''
      showStatus(null)
    } catch (err) {
      rtAvailable = false
      rtErrorMsg = err instanceof Error ? err.message : String(err)
      mode = 'standard'
      showStatus(
        `<strong>ThreeRT WebGPU runtime unavailable</strong><br>` +
        `<span style="color:#ffb668">${rtErrorMsg}</span><br>` +
        `Run <code>node tools/build-threert-web.mjs</code> or use Standard Mira WebGPU.<br>` +
        `<button id="dismiss-status" style="margin-top:10px;padding:6px 12px;border-radius:6px;border:1px solid #56c2ff;background:#102234;color:#fff;cursor:pointer">Continue in Standard Mira WebGPU</button>`,
      )
      document.getElementById('dismiss-status')?.addEventListener('click', () => showStatus(null))
    }
    syncCanvases()
  }

  const loadScene = async (keepCamera = false) => {
    if (rebuilding) return
    rebuilding = true
    showStatus(`Generating real Mira procedural scene (${sceneId} · ${vehicleId})…`)
    const prevPos = camera.position.clone()
    const prevTarget = controls.target.clone()

    if (built) {
      built.dispose()
      built = null
    }

    built = await buildMiraDemoScene(sceneId, vehicleId, timeId, headlightsOn, stdRenderer)
    built.scene.environment = stdEnvRt.texture
    envConfig = built.envConfig
    if (!keepCamera) {
      camera.position.set(...built.defaultCamera.pos)
      controls.target.set(...built.defaultCamera.target)
    } else {
      camera.position.copy(prevPos)
      controls.target.copy(prevTarget)
    }
    controls.update()
    stdFrames = 0

    await mountRt()
    refreshPills()
    rebuilding = false
  }

  const applyTime = async (nextTime: DemoTimeId) => {
    timeId = nextTime
    headlightsOn = nextTime === 'night' || nextTime === 'twilight'
    if (built) {
      envConfig = built.applyTimeOfDay(timeId, headlightsOn)
      // Re-bake physical sky in ThreeRT wasm32 (single-threaded browser build bakes sky at start).
      if (rtAvailable) await mountRt()
    }
    refreshPills()
  }

  // Build interactive pill controls.
  const makePills = <T extends string | number>(
    containerId: string,
    items: { id: T; label: string }[],
    current: () => T,
    onSelect: (id: T) => void,
  ) => {
    const el = $(containerId)
    el.innerHTML = ''
    for (const item of items) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'pill'
      btn.textContent = item.label
      btn.dataset.val = String(item.id)
      btn.ariaPressed = String(current() === item.id)
      btn.addEventListener('click', () => onSelect(item.id))
      el.append(btn)
    }
  }

  const refreshPills = () => {
    const syncGroup = (id: string, val: string) => {
      $(id).querySelectorAll<HTMLButtonElement>('.pill').forEach(b => {
        b.ariaPressed = String(b.dataset.val === val)
      })
    }
    syncGroup('scene-pills', sceneId)
    syncGroup('vehicle-pills', vehicleId)
    syncGroup('time-pills', timeId)
    syncGroup('scale-pills', String(rtScale))
    syncGroup('motion-pills', driveMode)
    const lampBtn = document.querySelector<HTMLButtonElement>('#motion-pills [data-lamp="1"]')
    if (lampBtn) lampBtn.ariaPressed = String(headlightsOn)
  }

  document.querySelectorAll<HTMLButtonElement>('.mode-btn').forEach(btn => {
    btn.addEventListener('click', () => setMode(btn.dataset.mode === 'rt' ? 'rt' : 'standard'))
  })

  makePills('scene-pills', SCENES, () => sceneId, id => { sceneId = id; void loadScene(false) })
  makePills('vehicle-pills', VEHICLES, () => vehicleId, id => { vehicleId = id; void loadScene(true) })
  makePills('time-pills', TIMES, () => timeId, id => { void applyTime(id) })
  makePills(
    'scale-pills',
    SCALES.map(s => ({ id: s.value, label: s.label })),
    () => rtScale,
    val => {
      rtScale = val
      rtBridge.setScale(val)
      refreshPills()
    },
  )

  {
    const el = $('motion-pills')
    const modes: { id: DriveMode; label: string }[] = [
      { id: 'parked', label: 'Parked' },
      { id: 'cruise', label: 'Auto-Cruise' },
      { id: 'wasd', label: 'WASD Drive' },
    ]
    for (const m of modes) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'pill'
      btn.textContent = m.label
      btn.dataset.val = m.id
      btn.addEventListener('click', () => { driveMode = m.id; refreshPills() })
      el.append(btn)
    }
    const lampBtn = document.createElement('button')
    lampBtn.type = 'button'
    lampBtn.className = 'pill'
    lampBtn.textContent = 'Headlights'
    lampBtn.dataset.lamp = '1'
    lampBtn.addEventListener('click', () => {
      headlightsOn = !headlightsOn
      if (built) built.applyTimeOfDay(timeId, headlightsOn)
      refreshPills()
    })
    el.append(lampBtn)
  }

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight
    camera.updateProjectionMatrix()
    stdRenderer.setSize(window.innerWidth, window.innerHeight, false)
  })

  // Deterministic automation hook for Nexus WebGPU captures & benchmarks.
  const api = {
    isReady: () => !rebuilding && built !== null && (mode === 'standard' || rtBridge.stats.ready),
    getMode: () => (mode === 'rt' && rtAvailable ? 'rt' : 'standard'),
    setMode: (m: RenderMode) => setMode(m),
    setScene: async (id: DemoSceneId) => { sceneId = id; await loadScene(false) },
    setVehicle: async (id: DemoVehicleId) => { vehicleId = id; await loadScene(true) },
    setTimeOfDay: async (id: DemoTimeId) => { await applyTime(id) },
    setScale: (s: number) => { rtScale = s; rtBridge.setScale(s); refreshPills() },
    setDrive: (d: DriveMode) => { driveMode = d; refreshPills() },
    setHeadlights: (on: boolean) => { headlightsOn = on; if (built) built.applyTimeOfDay(timeId, headlightsOn); refreshPills() },
    setCameraPose: (pos: [number, number, number], target: [number, number, number]) => {
      camera.position.set(...pos)
      controls.target.set(...target)
      controls.update()
    },
    setHudVisible: (vis: boolean) => { document.body.classList.toggle('hide-hud', !vis) },
    exportGlbBase64: async (part: 'vehicle' | 'environment') => {
      if (!built) throw new Error('Scene not ready')
      const { exportObjectToGlb } = await import('./exportGlb')
      const bytes = part === 'vehicle'
        ? await exportObjectToGlb(built.vehicleRoot)
        : await exportObjectToGlb(built.scene, o => o === built!.vehicleRoot)
      let bin = ''
      const chunk = 0x8000
      for (let i = 0; i < bytes.length; i += chunk) {
        bin += String.fromCharCode(...bytes.subarray(i, i + chunk))
      }
      return btoa(bin)
    },
    getStats: () => ({
      mode: mode === 'rt' && rtAvailable ? 'rt' : 'standard',
      sceneId,
      vehicleId,
      timeId,
      driveMode,
      headlightsOn,
      rtAvailable,
      rtErrorMsg,
      rt: { ...rtBridge.stats },
      standard: { frames: stdFrames, fps: stdFps, frameMs: stdFrameMs, triangles: built?.triangleEstimate ?? 0 },
    }),
  }
  Object.assign(window, { __miraRtDemo: api })

  await loadScene(false)

  let prevTs = performance.now()
  let lastHudTs = 0
  const tick = (now: number) => {
    requestAnimationFrame(tick)
    const dt = Math.max(0.001, Math.min(0.1, (now - prevTs) / 1000))
    prevTs = now
    if (!built || !envConfig || rebuilding) return

    controls.update()
    built.step(dt, { driveMode, keys: pressedKeys, headlightsOn })

    if (mode === 'rt' && rtAvailable && rtBridge.stats.ready) {
      rtBridge.renderFrame(built.scene, camera, envConfig, dt)
    } else {
      const t0 = performance.now()
      stdRenderer.render(built.scene, camera)
      stdFrameMs = performance.now() - t0
      stdFrames++
      const span = Math.max(1, now - stdLastTs)
      stdLastTs = now
      const inst = 1000 / span
      stdFps = stdFps === 0 ? inst : stdFps * 0.85 + inst * 0.15
    }

    if (now - lastHudTs > 150) {
      lastHudTs = now
      const isRt = mode === 'rt' && rtAvailable
      const st = rtBridge.stats
      badgeEl.textContent = isRt
        ? `THREERT PATH TRACED · ${st.gpuMs > 0 ? `${st.gpuMs.toFixed(1)} ms GPU` : `${st.fps.toFixed(0)} FPS`} · ${st.stillFrames} SPP · ${(st.scale * 100).toFixed(0)}%`
        : `STANDARD MIRA WEBGPU · ${stdFps.toFixed(0)} FPS · ${(built.triangleEstimate / 1000).toFixed(1)}k tris`
      badgeEl.style.borderColor = isRt ? 'rgba(255,148,66,0.65)' : 'rgba(86,194,255,0.65)'

      const rows: [string, string][] = isRt
        ? [
            ['GPU Frame', st.gpuMs > 0 ? `${st.gpuMs.toFixed(2)} ms` : `${st.renderMs.toFixed(2)} ms CPU`],
            ['Ray Trace', st.traceMs > 0 ? `${st.traceMs.toFixed(2)} ms` : '—'],
            ['Paced FPS', `${st.fps.toFixed(1)} fps`],
            ['Accum SPP', `${st.stillFrames} frames`],
            ['Triangles', `${(st.triangles / 1000).toFixed(1)}k`],
            ['BVH / Sky', `${st.bvhMs.toFixed(1)} / ${st.skyMs.toFixed(0)} ms`],
            ['Rebuilds', `${st.rebuilds} (guard ${st.guardTrips})`],
            ['Adapter', st.adapterName.slice(0, 18)],
          ]
        : [
            ['Renderer', 'Three WebGPU'],
            ['Paced FPS', `${stdFps.toFixed(1)} fps`],
            ['Triangles', `${(built.triangleEstimate / 1000).toFixed(1)}k`],
            ['RT Ready', rtAvailable ? 'Yes (Space)' : 'No'],
          ]
      metricsEl.innerHTML = rows
        .map(([k, v]) => `<div><div class="metric-k">${k}</div><div class="metric-v">${v}</div></div>`)
        .join('')
    }
  }
  requestAnimationFrame(tick)
}

main().catch(err => {
  const el = document.getElementById('status')
  if (el) {
    el.hidden = false
    el.textContent = `Demo error: ${err instanceof Error ? err.message : String(err)}`
  }
  console.error(err)
})
