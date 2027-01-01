/**
 * The small curved planet the UFO studies play on: a view on the page's one renderer, a ground drawn exactly
 * as the game bends its flat world (planet.ts), a sky with haze so big hulls wash out with
 * distance, a camera that stands at a vehicle's eye, flies, or steps back to see the ball,
 * and a section diagram that shows the horizon, the sightline and where the craft is.
 *
 * The planet's radius is the default world's drawn radius (770 m), so every distance on screen
 * is the game's. The ground is a polar grid round the observer, fine near and coarse far,
 * mapped flat-to-sphere with the curve's own formula.
 *
 * Built once per study before anything shows (`prepare` compiles every material against the
 * scene); after that, only uniforms and transforms change.
 */
import * as THREE from 'three/webgpu'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { color, exp, mix, positionLocal, positionWorldDirection, smoothstep, uv } from 'three/tsl'
import { bendPoint, clearanceOverSightline, defaultPlanetRadius, hiddenBeyond, horizonDistance } from './planet'
import type { CraftLike, UfoLabViews } from './contract'
import type { MotionSample } from './trajectories'

export interface Hill { x: number; z: number; h: number; rx: number; rz: number }

/** The lab planet's relief: a ridge behind the observer (for cresting), a hill ahead (for peeking). */
export const LAB_HILLS: readonly Hill[] = [
  { x: 0, z: 46, h: 12, rx: 120, rz: 11 },
  { x: 34, z: -112, h: 18, rx: 24, rz: 18 },
  { x: -260, z: -180, h: 40, rx: 70, rz: 60 },
  { x: 300, z: -60, h: 28, rx: 60, rz: 80 },
  { x: -120, z: 200, h: 22, rx: 90, rz: 50 },
]

export function labGround(x: number, z: number): number {
  let h = 0
  for (const k of LAB_HILLS) {
    const dx = (x - k.x) / k.rx, dz = (z - k.z) / k.rz
    h += k.h * Math.exp(-(dx * dx + dz * dz))
  }
  const r = Math.hypot(x, z)
  const amp = 0.15 + Math.min(1, r / 260) * 2.5
  h += amp * (Math.sin(x * 0.043 + Math.cos(z * 0.031) * 2) * Math.cos(z * 0.037 - x * 0.012) + 0.4 * Math.sin(x * 0.11 + z * 0.13))
  return h
}

export type ViewMode = 'eye' | 'flight' | 'orbit' | 'chase'

export interface TheatreOptions {
  title: string
  views: { id: ViewMode; label: string }[]
  signal: AbortSignal
  /** The page's one renderer (UfoLabContext.views): the study draws as one of its views. */
  shared: UfoLabViews
  diagram?: boolean
}

const tmp = { x: 0, y: 0, z: 0 }

/** A soft round beacon, drawn over everything, for the whole-planet view. */
function makeMarker(tint: number): THREE.Sprite {
  // soft-particle-exempt: The planet locator is a diagram overlay with depth testing disabled.
  const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, depthTest: false })
  const p = uv().sub(0.5).mul(2)
  const r2 = p.dot(p)
  m.colorNode = color(tint)
  m.opacityNode = exp(r2.mul(-9)).add(exp(r2.mul(-2.2)).mul(0.35))
  m.fog = false
  const s = new THREE.Sprite(m)
  s.renderOrder = 10
  return s
}
const UP = new THREE.Vector3(0, 1, 0)

/** One ground (about 90 000 triangles) for every theatre on the page, released with the last. */
let sharedGround: { R: number; geometry: THREE.BufferGeometry; material: THREE.MeshStandardNodeMaterial; users: number } | undefined

const SKY_HORIZON = 0xd9cdb8, SKY_ZENITH = 0x5d7f9e, GROUND_TONE = 0x9a8a68

/**
 * The studies' daylight as reflections, rendered once per renderer from a generated dome (no
 * image): the page's own environment is a dusk sky, and a pearl hull under this daylight sky
 * reflecting dusk reads near black. Shared by every study on the renderer, released with the last.
 */
const daylight = new WeakMap<object, { texture: THREE.Texture; target: THREE.RenderTarget; users: number }>()
function acquireDaylight(renderer: THREE.WebGPURenderer): THREE.Texture {
  const have = daylight.get(renderer)
  if (have) { have.users++; return have.texture }
  const room = new THREE.Scene()
  const dome = new THREE.MeshBasicNodeMaterial({ side: THREE.BackSide })
  dome.fog = false
  const up = positionLocal.normalize().y
  // Ground below the horizon, the sky's gradient above, with a soft seam between them.
  dome.colorNode = mix(color(GROUND_TONE), mix(color(SKY_HORIZON), color(SKY_ZENITH), smoothstep(0, 0.6, up)), smoothstep(-0.02, 0, up))
  room.add(new THREE.Mesh(new THREE.SphereGeometry(10, 48, 24), dome))
  // The sun, for one bright soft highlight on mirror and pearl hulls.
  const sun = new THREE.Mesh(new THREE.SphereGeometry(0.9, 16, 8), new THREE.MeshBasicNodeMaterial({ color: new THREE.Color(0xfff1dc).multiplyScalar(6) }))
  sun.position.set(-0.45, 0.62, 0.35).normalize().multiplyScalar(8)
  room.add(sun)
  const pmrem = new THREE.PMREMGenerator(renderer)
  const target = pmrem.fromScene(room, 0.03)
  pmrem.dispose()
  room.traverse(x => { if (x instanceof THREE.Mesh) { x.geometry.dispose(); (x.material as THREE.Material).dispose() } })
  daylight.set(renderer, { texture: target.texture, target, users: 1 })
  return target.texture
}
function releaseDaylight(renderer: THREE.WebGPURenderer): void {
  const have = daylight.get(renderer)
  if (!have || --have.users > 0) return
  deferTextureDispose(have.target)
  daylight.delete(renderer)
}

export class Theatre {
  readonly R = defaultPlanetRadius()
  readonly root: HTMLElement
  readonly stage: HTMLElement
  readonly bench: HTMLElement
  readonly status: HTMLElement
  readonly captionEl: HTMLElement
  readonly scene = new THREE.Scene()
  readonly camera = new THREE.PerspectiveCamera(52, 16 / 9, 0.1, 12000)
  private slot?: ReturnType<UfoLabViews['add']>
  private readonly canvas: HTMLCanvasElement
  private readonly diagram?: HTMLCanvasElement
  private readonly ground: THREE.Mesh
  private readonly sun = new THREE.DirectionalLight(0xfff1dc, 2.4)
  private disposed = false
  private ready = false
  private frames = 0
  private onFrameCbs: ((dt: number, now: number) => void)[] = []
  private readonly ro: ResizeObserver
  view: ViewMode
  /** Observer on the flat world (ground point) and eye height above the ground. */
  observer = { x: 0, z: 0, eye: 2, yaw: 0, pitch: 0.1 }
  /** Chase and orbit view: what the camera looks at (scene space) and from how far. */
  chase = { target: new THREE.Vector3(0, 2, 0), distance: 24, yaw: 0.0, pitch: 0.22 }
  /** For the section diagram: the current craft position (flat), its top above it, and a path. */
  diagramState = { x: 0, y: 0, z: 0, half: 1, path: [] as number[], label: '' }

  constructor(container: HTMLElement, private readonly opts: TheatreOptions) {
    this.view = opts.views[0].id
    container.replaceChildren()
    container.classList.add('ufs-study-host')
    this.root = document.createElement('div')
    this.root.className = 'ufs-study'
    // The card around the study carries its title; the stage, its caption and the section
    // diagram stack in one column, the bench beside them (below them when the card is narrow).
    this.root.innerHTML = `
      <div class="ufs-left">
        <div class="ufs-stage">
          <canvas aria-label="${opts.title}"></canvas>
          <div class="ufs-views" role="group" aria-label="Viewpoint"></div>
          <span class="ufs-status">Preparing the planet…</span>
        </div>
        <p class="ufs-caption"></p>
        ${opts.diagram ? '<canvas class="ufs-diagram" aria-label="Section through the planet along the craft\'s bearing"></canvas>' : ''}
      </div>
      <div class="ufs-bench"></div>`
    container.append(this.root)
    this.stage = this.root.querySelector('.ufs-stage')!
    this.bench = this.root.querySelector('.ufs-bench')!
    this.status = this.root.querySelector('.ufs-status')!
    this.captionEl = this.root.querySelector('.ufs-caption')!
    this.canvas = this.root.querySelector('.ufs-stage > canvas')!
    this.diagram = this.root.querySelector<HTMLCanvasElement>('.ufs-diagram') ?? undefined
    const views = this.root.querySelector('.ufs-views')!
    for (const v of opts.views) {
      const b = document.createElement('button')
      b.type = 'button'; b.textContent = v.label; b.dataset.view = v.id
      b.setAttribute('aria-pressed', String(v.id === this.view))
      b.addEventListener('click', () => this.setView(v.id), { signal: opts.signal })
      views.append(b)
    }
    this.buildSky()
    this.ground = this.buildGround()
    this.scene.add(this.ground, ...this.markers)
    for (const m of this.markers) m.visible = false
    this.bindDrag(opts.signal)
    this.ro = new ResizeObserver(() => this.resize())
    if (this.diagram) this.ro.observe(this.diagram)
    opts.signal.addEventListener('abort', () => this.dispose(), { once: true })
  }

  private buildSky(): void {
    const horizon = new THREE.Color(SKY_HORIZON), zenith = new THREE.Color(SKY_ZENITH)
    this.scene.backgroundNode = mix(color(horizon), color(zenith), smoothstep(-0.02, 0.55, positionWorldDirection.y))
    // Haze: a big hull a kilometre off is a fifth washed out, at two and a half most of the way.
    this.fog = new THREE.FogExp2(horizon.getHex(), 0.00042)
    this.scene.fog = this.fog
    this.scene.add(new THREE.HemisphereLight(0xf4ead8, 0xa8987a, 1.6))
    this.sun.position.set(-0.45, 0.62, 0.35).multiplyScalar(1000)
    this.scene.add(this.sun)
  }

  /** The lab planet's ground, built once and shared by every theatre on the page. */
  private buildGround(): THREE.Mesh {
    if (sharedGround && sharedGround.R === this.R) {
      sharedGround.users++
      const mesh = new THREE.Mesh(sharedGround.geometry, sharedGround.material)
      mesh.frustumCulled = false
      return mesh
    }
    const R = this.R
    const rings = 150, sectors = 300
    const maxR = Math.PI * R * 0.985
    const k = Math.log(maxR / 0.5 + 1) / rings
    const pos = new Float32Array((rings + 1) * (sectors + 1) * 3)
    const col = new Float32Array((rings + 1) * (sectors + 1) * 3)
    const low = new THREE.Color(0x8a7a5c), high = new THREE.Color(0xb6a179), green = new THREE.Color(0x6f7b55), c = new THREE.Color()
    let p = 0
    for (let i = 0; i <= rings; i++) {
      const r = 0.5 * (Math.exp(k * i) - 1)
      for (let j = 0; j <= sectors; j++) {
        const a = (j / sectors) * Math.PI * 2
        const x = Math.cos(a) * r, z = Math.sin(a) * r
        const h = labGround(x, z)
        bendPoint(R, x, h, z, tmp)
        pos[p] = tmp.x; pos[p + 1] = tmp.y; pos[p + 2] = tmp.z
        const n = 0.5 + 0.5 * Math.sin(x * 0.07 + Math.sin(z * 0.05) * 3) * Math.cos(z * 0.06)
        c.copy(low).lerp(high, Math.min(1, Math.max(0, h / 24))).lerp(green, n * 0.45)
        col[p] = c.r; col[p + 1] = c.g; col[p + 2] = c.b
        p += 3
      }
    }
    const idx: number[] = []
    for (let i = 0; i < rings; i++) for (let j = 0; j < sectors; j++) {
      const a = i * (sectors + 1) + j, b = a + sectors + 1
      idx.push(a, a + 1, b, a + 1, b + 1, b)
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3))
    g.setAttribute('color', new THREE.BufferAttribute(col, 3))
    g.setIndex(idx)
    g.computeVertexNormals()
    const m = new THREE.MeshStandardNodeMaterial({ vertexColors: true, roughness: 0.94, metalness: 0 })
    sharedGround = { R, geometry: g, material: m, users: 1 }
    const mesh = new THREE.Mesh(g, m)
    mesh.frustumCulled = false
    return mesh
  }

  /** Scene position for a flat world point. */
  bend(x: number, y: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
    bendPoint(this.R, x, y, z, tmp)
    return out.set(tmp.x, tmp.y, tmp.z)
  }

  /** Local up in the scene at a flat ground point. */
  upAt(x: number, z: number, out = new THREE.Vector3()): THREE.Vector3 {
    this.bend(x, 0, z, out)
    out.y += this.R
    return out.normalize()
  }

  private readonly qTilt = new THREE.Quaternion()
  private readonly qLocal = new THREE.Quaternion()
  private readonly euler = new THREE.Euler(0, 0, 0, 'YXZ')
  private readonly vUp = new THREE.Vector3()

  /** Place an object at a flat world pose, turned to the planet's local up there. */
  placeObject(o: THREE.Object3D, x: number, y: number, z: number, yaw: number, pitch: number, roll: number): void {
    this.bend(x, y, z, o.position)
    this.qTilt.setFromUnitVectors(UP, this.upAt(x, z, this.vUp))
    this.euler.set(pitch, yaw, roll, 'YXZ')
    this.qLocal.setFromEuler(this.euler)
    o.quaternion.copy(this.qTilt).multiply(this.qLocal)
  }

  /** Pose a craft from a motion sample. */
  poseCraft(craft: CraftLike, s: MotionSample): void {
    const o = craft.object
    this.placeObject(o, s.x, s.y, s.z, s.yaw, s.pitch, s.roll)
    o.scale.set(s.scale * Math.max(0.002, s.fold), s.scale, s.scale)
    o.visible = s.presence > 0.001
    craft.setPresence?.(s.presence, s.dissolve, s.glow)
  }

  setView(v: ViewMode): void {
    this.view = v
    for (const b of this.root.querySelectorAll<HTMLButtonElement>('.ufs-views button')) b.setAttribute('aria-pressed', String(b.dataset.view === v))
  }

  setCaption(text: string): void { this.captionEl.textContent = text }

  private bindDrag(signal: AbortSignal): void {
    let drag: { x: number; y: number; id: number } | undefined
    this.canvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, id: e.pointerId }; this.canvas.setPointerCapture(e.pointerId) }, { signal })
    this.canvas.addEventListener('pointermove', e => {
      if (drag?.id !== e.pointerId) return
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y
      drag = { x: e.clientX, y: e.clientY, id: e.pointerId }
      if (this.view === 'eye' || this.view === 'flight') {
        this.observer.yaw += dx * 0.005
        this.observer.pitch = Math.max(-1.2, Math.min(1.4, this.observer.pitch + dy * 0.004))
      } else {
        this.chase.yaw -= dx * 0.006
        this.chase.pitch = Math.max(-0.1, Math.min(1.45, this.chase.pitch + dy * 0.004))
      }
    }, { signal })
    this.canvas.addEventListener('lostpointercapture', () => { drag = undefined }, { signal })
    this.canvas.addEventListener('wheel', e => {
      if (this.view !== 'chase' && this.view !== 'orbit') return
      e.preventDefault()
      this.chase.distance = Math.max(4, Math.min(6000, this.chase.distance * Math.exp(e.deltaY * 0.001)))
    }, { passive: false, signal })
  }

  /** The observer's eye in scene space. */
  eyePosition(out = new THREE.Vector3()): THREE.Vector3 {
    const o = this.observer
    const eye = this.view === 'flight' ? 120 : o.eye
    return this.bend(o.x, labGround(o.x, o.z) + eye, o.z, out)
  }

  /** The observer's eye height above the sea, for horizon arithmetic. */
  eyeHeight(): number {
    const o = this.observer
    return labGround(o.x, o.z) + (this.view === 'flight' ? 120 : o.eye)
  }

  /** Beacons for the whole-planet view, where an 18 m craft is far smaller than a pixel. */
  private readonly markers = [makeMarker(0xfff7e9), makeMarker(0x9fe3a8)]
  private fog?: THREE.FogExp2

  private placeMarkers(): void {
    const orbit = this.view === 'orbit'
    // Haze off from orbit by density, not by removing the fog: that would rebuild every material.
    if (this.fog) this.fog.density = orbit ? 0 : 0.00042
    const [eye, craft] = this.markers
    eye.visible = craft.visible = orbit
    if (!orbit) return
    this.eyePosition(eye.position)
    const d = this.diagramState
    this.bend(d.x, Math.max(0, d.y), d.z, craft.position)
    const s = this.camera.position.distanceTo(eye.position) * 0.035
    eye.scale.setScalar(s); craft.scale.setScalar(s * 1.2)
  }

  private placeCamera(): void {
    const cam = this.camera
    if (this.view === 'eye' || this.view === 'flight') {
      this.eyePosition(cam.position)
      this.qTilt.setFromUnitVectors(UP, this.upAt(this.observer.x, this.observer.z, this.vUp))
      this.euler.set(this.observer.pitch, this.observer.yaw, 0, 'YXZ')
      this.qLocal.setFromEuler(this.euler)
      cam.quaternion.copy(this.qTilt).multiply(this.qLocal)
      cam.up.copy(this.vUp)
    } else {
      const c = this.chase
      const d = this.view === 'orbit' ? Math.max(c.distance, this.R * 2.2) : c.distance
      const target = this.view === 'orbit' ? new THREE.Vector3(0, -this.R * 0.35, 0) : c.target
      cam.position.set(Math.sin(c.yaw) * Math.cos(c.pitch), Math.sin(c.pitch), Math.cos(c.yaw) * Math.cos(c.pitch)).multiplyScalar(d).add(target)
      cam.up.set(0, 1, 0)
      cam.lookAt(target)
    }
  }

  /** The diagram's backing size. The stage's own size and aspect are the shared renderer's job. */
  private resize(): void {
    if (this.diagram) {
      const dw = this.diagram.clientWidth, dh = this.diagram.clientHeight
      const s = Math.min(devicePixelRatio, 2)
      this.diagram.width = Math.round(dw * s); this.diagram.height = Math.round(dh * s)
    }
  }

  onFrame(cb: (dt: number, now: number) => void): void { this.onFrameCbs.push(cb) }

  /** Compile every material in the scene, then start drawing. Everything must be added first. */
  async prepare(): Promise<void> {
    if (this.disposed) return
    const shared = this.opts.shared
    // Generated daylight reflections: pearl and mirror hulls are black without an environment.
    this.scene.environment = acquireDaylight(shared.renderer)
    this.scene.environmentIntensity = 1
    this.resize()
    this.placeCamera()
    // Compile with everything visible, so nothing builds once the study is in view.
    await this.compile(this.scene)
    if (this.disposed) return
    this.ready = true
    this.status.textContent = ''
    this.root.classList.add('ready')
    // A live view of the shared renderer: drawn every frame while on screen, not at all off it.
    this.slot = shared.add(this.canvas, this.scene, this.camera, true, dt => this.frame(dt))
  }

  /** Build every pipeline an object needs against this scene, hidden parts included. */
  async compile(object: THREE.Object3D): Promise<void> {
    const hidden: THREE.Object3D[] = []
    object.traverse(o => { if (!o.visible) { hidden.push(o); o.visible = true } })
    try { await this.opts.shared.compile(object, this.camera, this.scene) }
    finally { for (const o of hidden) o.visible = false }
  }

  private frame(dt: number): void {
    if (this.disposed || !this.ready) return
    for (const cb of this.onFrameCbs) cb(Math.min(0.1, dt), performance.now() / 1000)
    this.placeCamera()
    this.placeMarkers()
    if (this.diagram) this.drawDiagram()
    // Frames drawn, for anything waiting on the study to have settled (captures, checks).
    this.root.dataset.frames = String(++this.frames)
  }

  /**
   * The section: the planet cut along the bearing from the observer to the craft. Shows the
   * eye, its sightline grazing the horizon, the hidden zone beyond, the craft's path and the
   * craft, green while above the sightline, red while the planet hides it.
   */
  private drawDiagram(): void {
    const cv = this.diagram!
    const g = cv.getContext('2d')
    if (!g || !cv.width) return
    const W = cv.width, H = cv.height, s = W / 320
    g.clearRect(0, 0, W, H)
    const R = this.R
    const eye = Math.max(0.5, this.eyeHeight())
    const d = this.diagramState
    const ox = this.observer.x, oz = this.observer.z
    const dist = Math.hypot(d.x - ox, d.z - oz)
    const bx = dist > 1e-3 ? (d.x - ox) / dist : 0, bz = dist > 1e-3 ? (d.z - oz) / dist : -1
    const top = Math.max(0, d.y) + d.half
    const hide = hiddenBeyond(R, eye, top)
    const span = Math.min(Math.PI * R * 0.9, Math.max(420, hide * 1.25, dist * 1.15))
    const m = (W * 0.86) / span
    const cx = W * 0.07, cy = H * 0.3
    // Section coordinates: x along the ground at angle t = s / R, the planet centre below.
    const P = (sAlong: number, h: number) => {
      const t = sAlong / R
      return [cx + (R + h) * Math.sin(t) * m, cy - ((R + h) * Math.cos(t) - R) * m] as const
    }
    g.fillStyle = 'rgba(20,18,15,.62)'
    g.beginPath(); g.roundRect(0, 0, W, H, 10 * s); g.fill()
    // Ground.
    g.beginPath()
    for (let i = 0; i <= 80; i++) { const [x, y] = P(-span * 0.06 + (span * 1.06 * i) / 80, 0); i ? g.lineTo(x, y) : g.moveTo(x, y) }
    g.lineTo(W, H); g.lineTo(0, H); g.closePath()
    g.fillStyle = 'rgba(160,140,104,.9)'; g.fill()
    // Hidden zone: below the grazing sightline beyond the horizon.
    const h0 = horizonDistance(R, eye)
    const [ex, ey] = P(0, eye)
    const [hx, hy] = P(h0, 0)
    const k = (hy - ey) / (hx - ex)
    g.beginPath(); g.moveTo(hx, hy); g.lineTo(W, hy + k * (W - hx)); g.lineTo(W, H)
    for (let i = 80; i >= 0; i--) { const [x, y] = P(h0 + ((span - h0) * i) / 80, 0); g.lineTo(x, y) }
    g.closePath(); g.fillStyle = 'rgba(40,36,60,.55)'; g.fill()
    g.strokeStyle = 'rgba(255,240,210,.75)'; g.lineWidth = 1.2 * s; g.setLineDash([4 * s, 3 * s])
    g.beginPath(); g.moveTo(ex, ey); g.lineTo(W, ey + k * (W - ex)); g.stroke(); g.setLineDash([])
    // Path.
    g.fillStyle = 'rgba(255,240,210,.45)'
    for (let i = 0; i + 2 < d.path.length; i += 3) {
      const ps = (d.path[i] - ox) * bx + (d.path[i + 2] - oz) * bz
      const [x, y] = P(ps, d.path[i + 1])
      if (x > 0 && x < W && y > 0 && y < H) g.fillRect(x - s, y - s, 2 * s, 2 * s)
    }
    // Eye and craft.
    g.fillStyle = '#fff7e9'; g.beginPath(); g.arc(ex, ey, 3 * s, 0, Math.PI * 2); g.fill()
    const clear = clearanceOverSightline(R, eye, dist, top)
    const [qx, qy] = P(dist, Math.max(0, d.y))
    g.fillStyle = clear > 0 ? '#9fe3a8' : '#ff8f7a'
    g.beginPath(); g.arc(Math.min(W - 4 * s, qx), Math.max(4 * s, qy), 4 * s, 0, Math.PI * 2); g.fill()
    g.fillStyle = '#fff7e9'; g.font = `${10.5 * s}px system-ui, sans-serif`
    g.fillText(`eye ${eye.toFixed(0)} m · horizon ${h0.toFixed(0)} m · this craft hides beyond ${hide.toFixed(0)} m`, 8 * s, H - 22 * s)
    g.fillText(`craft ${dist.toFixed(0)} m away, ${clear > 0 ? 'in sight' : 'below the horizon'}${d.label ? ' · ' + d.label : ''}`, 8 * s, H - 8 * s)
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.ro.disconnect()
    if (this.slot) this.opts.shared.remove(this.slot)
    if (this.scene.environment) releaseDaylight(this.opts.shared.renderer)
    if (sharedGround && --sharedGround.users <= 0) { sharedGround.geometry.dispose(); sharedGround.material.dispose(); sharedGround = undefined }
    for (const m of this.markers) { m.geometry.dispose(); (m.material as THREE.Material).dispose() }
    this.sun.dispose()
    this.scene.clear()
    this.root.remove()
  }
}
