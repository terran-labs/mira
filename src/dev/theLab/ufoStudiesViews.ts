/**
 * One renderer for every 3D view on the UFO Studies page (#630).
 *
 * Each view is a 2D canvas on the page. The renderer draws a view's scene into the top-left
 * corner of its own backing canvas and the view copies that corner, the same technique the
 * lab's Stage uses, without resizing the backing canvas per view. Views off screen are not
 * drawn. A view marked `live` draws every frame; the rest share a few draws per frame in turn.
 *
 * Every scene sits under one generated dusk sky, also used for reflections.
 */
import * as THREE from 'three/webgpu'
import { color, float, mix, positionLocal, pow, smoothstep, vec3 } from 'three/tsl'
import { freeRetired, type RetireRenderer } from '../../core/retire'
import { deferTextureDispose } from '../../core/textureLifecycle'
import { LEVIATHAN_ENVELOPE } from '../../world/architecture/grammar'

export interface View {
  readonly canvas: HTMLCanvasElement
  readonly scene: THREE.Scene
  readonly camera: THREE.PerspectiveCamera
  /** Draw every frame while visible (workbench, mist); otherwise drawn in turn. */
  live: boolean
  visible: boolean
  /** Hold the last drawn frame (while something in the scene is being compiled). */
  paused?: boolean
  /** Called before a draw with the seconds since this view last drew. */
  update?(dt: number): void
  last: number
  surface: CanvasRenderingContext2D
}

const SKY_TOP = 0x141b28, SKY_HORIZON = 0xb9a58e, GROUND = 0x242426

/** A dusk sky dome: deep blue-grey above, warm haze at the horizon, a darker ground below. */
function skyMaterial(): THREE.MeshBasicNodeMaterial {
  const m = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide, depthWrite: false })
  m.fog = false
  const up = positionLocal.normalize().y
  const above = mix(color(SKY_HORIZON), color(SKY_TOP), pow(smoothstep(0, 1, up.max(0)), float(0.55)))
  const below = mix(color(SKY_HORIZON).mul(0.7), color(GROUND), smoothstep(0, 0.25, up.negate().max(0)))
  m.colorNode = up.greaterThan(0).select(above, below)
  return m
}

/** How long the shared compile queue waits for one compile before letting the next go. */
const COMPILE_WAIT_MS = 20000

export class UfoViews {
  readonly renderer: THREE.WebGPURenderer
  private readonly views = new Set<View>()
  private readonly opaqueDepth = new Map<View, THREE.RenderTarget>()
  private readonly observer: IntersectionObserver
  private turn = 0
  private disposed = false
  private envTarget?: THREE.RenderTarget
  private groundMat?: THREE.MeshStandardNodeMaterial
  readonly ready: Promise<void>
  readonly sky = new THREE.Mesh(new THREE.SphereGeometry(1, 48, 24), skyMaterial())
  /** Draws per frame shared by views that are not live. */
  sharedDraws = 3
  /** Last measured CPU time of the frame's draws, ms. */
  frameMs = 0
  gpuMs = 0
  private readonly gpuTimer?: THREE.GPUTimer
  private nextSample = 0

  constructor(forceWebGL: boolean, signal: AbortSignal, gpuTiming = false) {
    this.renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL })
    if (gpuTiming) this.gpuTimer = new THREE.GPUTimer(this.renderer)
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 0.9
    this.renderer.shadowMap.enabled = false
    this.observer = new IntersectionObserver(entries => {
      for (const e of entries) for (const v of this.views) if (v.canvas === e.target) v.visible = e.isIntersecting
    }, { rootMargin: '120px' })
    this.ready = this.renderer.init().then(() => {
      if (this.disposed) return
      this.makeEnvironment()
      void this.renderer.setAnimationLoop(() => this.draw())
    })
    signal.addEventListener('abort', () => this.observer.disconnect(), { once: true })
  }

  get environment(): THREE.Texture | null { return this.envTarget?.texture ?? null }

  private makeEnvironment() {
    // The sky alone, rendered once into a reflection map: obsidian and pearl reflect the dusk.
    const room = new THREE.Scene()
    const dome = new THREE.Mesh(new THREE.SphereGeometry(10, 48, 24), skyMaterial())
    room.add(dome)
    // A low warm band where the sun has just set, for a long streak on mirror hulls.
    const glow = new THREE.Mesh(new THREE.PlaneGeometry(26, 2.4), new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(0xffc890).multiplyScalar(2.4), side: THREE.DoubleSide }))
    glow.position.set(-6, 0.6, -7)
    glow.lookAt(0, 0, 0)
    room.add(glow)
    const pmrem = new THREE.PMREMGenerator(this.renderer)
    this.envTarget = pmrem.fromScene(room, 0.02)
    pmrem.dispose()
    room.traverse(x => { if (x instanceof THREE.Mesh) { x.geometry.dispose(); (x.material as THREE.Material).dispose() } })
  }

  /** A scene with the sky, a dusk key light and a ground, scaled to the size of what it holds. */
  makeScene(): { scene: THREE.Scene; ground: THREE.Mesh; key: THREE.DirectionalLight; fit(size: number): void } {
    const scene = new THREE.Scene()
    scene.environment = this.environment
    scene.environmentIntensity = 0.9
    const sky = new THREE.Mesh(this.sky.geometry, this.sky.material)
    sky.frustumCulled = false
    sky.renderOrder = -10
    scene.add(sky)
    scene.add(new THREE.HemisphereLight(0xb9c6d8, 0x3a3530, 1.1))
    const key = new THREE.DirectionalLight(0xffd6a8, 2.2)
    scene.add(key, key.target)
    const ground = new THREE.Mesh(new THREE.CircleGeometry(1, 64).rotateX(-Math.PI / 2), this.groundMaterial())
    scene.add(ground)
    scene.fog = new THREE.FogExp2(new THREE.Color(SKY_HORIZON).multiplyScalar(0.85), 0.001)
    const fit = (size: number) => {
      const safe = Number.isFinite(size) && size > 0 ? size : 10
      sky.scale.setScalar(safe * 400)
      ground.scale.setScalar(safe * 120)
      key.position.set(-safe * 3, safe * 2.2, safe * 1.4)
      ;(scene.fog as THREE.FogExp2).density = 0.045 / safe
    }
    fit(10)
    return { scene, ground, key, fit }
  }

  add(canvas: HTMLCanvasElement, scene: THREE.Scene, camera: THREE.PerspectiveCamera, live = false, update?: (dt: number) => void): View {
    const view: View = { canvas, scene, camera, live, visible: false, update, last: 0, surface: canvas.getContext('2d', { alpha: false })! }
    this.views.add(view)
    this.observer.observe(canvas)
    return view
  }

  remove(view: View) {
    this.views.delete(view)
    this.observer.unobserve(view.canvas)
    // Defer destroying the depth RenderTarget across two frames while the shared renderer is live.
    deferTextureDispose(this.opaqueDepth.get(view))
    this.opaqueDepth.delete(view)
  }

  /** Opt this view into a current-frame opaque depth texture for its transparent materials. */
  enableOpaqueDepth(view: View): THREE.DepthTexture {
    const existing = this.opaqueDepth.get(view)?.depthTexture
    if (existing) return existing
    const depth = new THREE.DepthTexture(1, 1)
    // A separate single-sample pass avoids copying the shared MSAA depth attachment.
    this.opaqueDepth.set(view, new THREE.RenderTarget(1, 1, { count: 0, samples: 0, depthTexture: depth }))
    return depth
  }

  private drawOpaqueDepth(v: View, target: THREE.RenderTarget, w: number, h: number): void {
    const depth = target.depthTexture!
    // With no color attachment Three sizes the framebuffer from the depth image.
    depth.image.width = w
    depth.image.height = h
    target.setSize(w, h)
    const renderer = this.renderer
    const previousTarget = renderer.getRenderTarget()
    const transparent = renderer.transparent
    renderer.setRenderTarget(target)
    renderer.transparent = false
    try {
      renderer.render(v.scene, v.camera)
    } finally {
      renderer.transparent = transparent
      renderer.setRenderTarget(previousTarget)
    }
  }

  /** Build every pipeline an object needs, against the scene it will join, before it shows. */
  async prepare(object: THREE.Object3D, view: View): Promise<void> {
    await this.compile(object, view.camera, view.scene)
  }

  private compiling: Promise<unknown> = Promise.resolve()
  /**
   * Compile on the shared renderer, one at a time. `compileAsync` keeps its state on the
   * renderer, so two at once (the page and a study, or two studies) break each other.
   */
  compile(object: THREE.Object3D, camera: THREE.Camera, scene: THREE.Scene): Promise<void> {
    const run = this.compiling.then(async () => {
      await this.ready
      if (this.disposed) return
      await this.renderer.compileAsync(object, camera, scene)
    })
    // The queue waits for a compile at most COMPILE_WAIT_MS: one that never settles (a lost
    // device, a driver stall) must not hold every later compile on the page.
    let timer = 0
    const bounded = Promise.race([run, new Promise<void>(resolve => { timer = window.setTimeout(resolve, COMPILE_WAIT_MS) })])
      .finally(() => clearTimeout(timer))
    this.compiling = bounded.catch(() => {})
    return run
  }

  private draw() {
    if (this.disposed) return
    const t0 = performance.now()
    // A view with no area is skipped: its aspect would not be finite.
    const visible = [...this.views].filter(v => v.visible && !v.paused && v.canvas.clientWidth > 0 && v.canvas.clientHeight > 0)
    const live = visible.filter(v => v.live)
    const rest = visible.filter(v => !v.live)
    const chosen = [...live]
    for (let i = 0; i < Math.min(this.sharedDraws, rest.length); i++) chosen.push(rest[(this.turn + i) % rest.length])
    this.turn += Math.min(this.sharedDraws, rest.length)
    if (!chosen.length) return
    const scale = Math.min(devicePixelRatio || 1, 1.5)
    let needW = 1, needH = 1
    for (const v of chosen) {
      needW = Math.max(needW, Math.round(v.canvas.clientWidth * scale))
      needH = Math.max(needH, Math.round(v.canvas.clientHeight * scale))
    }
    const backing = this.renderer.domElement
    // Grow the backing canvas to the largest view; shrink only when it is far too large.
    if (backing.width < needW || backing.height < needH || backing.width > needW * 1.6 || backing.height > needH * 1.6)
      this.renderer.setSize(needW, needH, false)
    const W = backing.width, H = backing.height
    const now = performance.now()
    for (const v of chosen) {
      const w = Math.max(1, Math.min(W, Math.round(v.canvas.clientWidth * scale))), h = Math.max(1, Math.min(H, Math.round(v.canvas.clientHeight * scale)))
      if (v.canvas.width !== w || v.canvas.height !== h) { v.canvas.width = w; v.canvas.height = h }
      v.camera.aspect = w / h
      v.camera.updateProjectionMatrix()
      const rawDt = v.last ? (now - v.last) / 1000 : 0
      v.update?.(Number.isFinite(rawDt) ? Math.max(0, Math.min(0.25, rawDt)) : 0)
      v.last = now
      const depth = this.opaqueDepth.get(v)
      if (depth) this.drawOpaqueDepth(v, depth, w, h)
      this.renderer.setViewport(0, 0, w, h)
      const timer = now >= this.nextSample && this.sharedDraws === 0 ? this.gpuTimer : undefined
      timer?.begin()
      try { this.renderer.render(v.scene, v.camera) }
      finally {
        if (timer) {
          this.nextSample = Infinity
          void timer.end().then(sample => {
            if (!this.disposed && sample) this.gpuMs = sample.delta
          }).catch(() => { /* Timing is optional in the lab. */ })
            .finally(() => { this.nextSample = performance.now() + 250 })
        }
      }
      v.surface.drawImage(backing, 0, 0, w, h, 0, 0, w, h)
      if (!v.canvas.dataset.drawn) v.canvas.dataset.drawn = 'true'
    }
    this.renderer.setViewport(0, 0, W, H)
    freeRetired(this.renderer as unknown as RetireRenderer)
    this.frameMs = performance.now() - t0
  }

  private groundMaterial(): THREE.MeshStandardNodeMaterial {
    if (!this.groundMat) {
      this.groundMat = new THREE.MeshStandardNodeMaterial({ color: 0x3e3b37, roughness: 0.96, metalness: 0 })
    }
    return this.groundMat
  }

  dispose(): Promise<void> | undefined {
    if (this.disposed) return
    this.disposed = true
    void this.renderer.setAnimationLoop(null)
    this.observer.disconnect()
    this.views.clear()
    for (const target of this.opaqueDepth.values()) target.dispose()
    this.opaqueDepth.clear()
    this.envTarget?.dispose()
    this.groundMat?.dispose()
    this.groundMat = undefined
    this.sky.geometry.dispose()
    ;(this.sky.material as THREE.Material).dispose()
    return this.renderer.dispose()
  }
}

/**
 * A Mira vehicle silhouette at true size (the Omega Leviathan's envelope, the same reference
 * the architecture system audits clearances against), built from rounded boxes and wheels.
 */
export function leviathanSilhouette(): THREE.Group {
  const { length: L, width: W, height: H } = LEVIATHAN_ENVELOPE
  const g = new THREE.Group()
  g.name = 'scale-leviathan'
  const mat = new THREE.MeshStandardNodeMaterial({ color: 0x24262a, roughness: 0.5, metalness: 0.3 })
  const body = new THREE.Mesh(new THREE.BoxGeometry(L * 0.94, H * 0.42, W * 0.86), mat)
  body.position.y = H * 0.48
  const cab = new THREE.Mesh(new THREE.BoxGeometry(L * 0.42, H * 0.34, W * 0.78), mat)
  cab.position.set(L * 0.12, H * 0.84, 0)
  g.add(body, cab)
  const wheel = new THREE.CylinderGeometry(H * 0.27, H * 0.27, W * 0.2, 20).rotateX(Math.PI / 2)
  for (const x of [-L * 0.32, L * 0.32]) for (const z of [-W * 0.42, W * 0.42]) {
    const w = new THREE.Mesh(wheel, mat)
    w.position.set(x, H * 0.27, z)
    g.add(w)
  }
  return g
}

/**
 * A height bar: a thin pale pole from the ground with a tick every power-of-ten step, so a
 * kilometre craft beside it reads as a kilometre.
 */
export function heightBar(height: number): THREE.Group {
  const g = new THREE.Group()
  g.name = 'scale-bar'
  if (!Number.isFinite(height) || height <= 0) return g
  const mat = new THREE.MeshBasicNodeMaterial({ color: 0xf3e6c9 })
  mat.colorNode = vec3(0.95, 0.9, 0.79)
  const w = height * 0.004
  const pole = new THREE.Mesh(new THREE.BoxGeometry(w, height, w), mat)
  pole.position.y = height / 2
  g.add(pole)
  const step = 10 ** Math.floor(Math.log10(height))
  if (!Number.isFinite(step) || step <= 0) return g
  for (let y = step; y <= height * (1 + 1e-6); y += step) {
    const tick = new THREE.Mesh(new THREE.BoxGeometry(w * 6, w, w), mat)
    tick.position.y = y
    g.add(tick)
  }
  return g
}

export function formatMetres(m: number): string {
  if (m >= 1000) return (m / 1000).toFixed(m >= 10000 ? 0 : 1) + ' km'
  if (m >= 10) return Math.round(m) + ' m'
  return m.toFixed(1) + ' m'
}
