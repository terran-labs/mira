/**
 * Light at a gear impact, lying on the surface. `ring`: an expanding ring (the push's reach).
 * `glow`: a soft disc at full size that fades, the light the impact throws on the ground (a
 * stand-in for a real light: no light count changes, so no shader is rebuilt). One shared
 * procedural material per pool, no image assets.
 */
import * as THREE from 'three/webgpu'
import { Fn, If, abs, attribute, float, max, positionWorld, uniform, uv, vec3 } from 'three/tsl'
import { vehicleNightAmount } from '../vehicles/skins/nightReadability'
import type { Game } from '../core/Game'
import { hotExposureNode } from '../vehicles/skins/hotExposure'
import { attachWaterHalf, waterHalfWeight } from '../world/water/sideOfSurface'
import { readInstancedHeights } from '../world/water/heightEnvelope'
import { fastNoise3 } from '../core/shaderF16'
import { sharedLook, warmGear } from './warm'

type N = any // TSL's arithmetic nodes are dynamically typed.
const CAPACITY = 16
/** The ring's dark edge: where it lies (the bright band ends at 0.94 of the quad), how wide, how dark. */
const EDGE_AT = 0.965, EDGE_HALF = 0.035, EDGE_ALPHA = 0.85
/** An impact ring's share of that darkness: enough to hold over snow, not enough to look drawn on (#825). */
const EDGE_IMPACT = 0.6
/** The half-width of an impact ring's edge band on screen, pixels: at least, and at most. */
export const EDGE_MIN_PX = 1.5, EDGE_MAX_PX = 3
/** At night, inside your beam: the edge at this share of its daytime strength (and 0.6 of its width). */
const EDGE_NIGHT_ALPHA = 0.7

/** Read the canvas CSS height from the backing buffer without forcing a DOM layout reflow. */
function canvasCssHeight(game: Game): number {
  const renderer = game.renderer as unknown as {
    domElement?: HTMLCanvasElement
    getPixelRatio?: () => number
  } | undefined
  const el = renderer?.domElement
  if (el) {
    const pr = renderer.getPixelRatio?.()
    if (el.height > 0 && pr && pr > 0) return el.height / pr
    return el.clientHeight || 800
  }
  return 800
}

/** Metres one pixel spans at `at`, from the camera's field of view and the canvas height. */
export function metresPerPixel(game: Game, at: THREE.Vector3): number {
  const cam = game.camera as THREE.PerspectiveCamera | undefined
  // No camera (a unit test): no floor or cap; the band keeps its share of the ring.
  if (!cam) return 0
  const distance = Math.max(0.1, cam.position.distanceTo(at))
  const height = canvasCssHeight(game)
  return 2 * distance * Math.tan(((cam.fov ?? 60) * Math.PI) / 360) / height
}
const UP = new THREE.Vector3(0, 0, 1)
const tmpNorm = new THREE.Vector3()

export interface PulseOptions {
  radius: number
  seconds: number
  color: THREE.Color
  /** 0 to 1: how far inside the local player's headlight beam it is (an edge is drawn there at night). */
  beam?: number
  /** Draw the contrasting outline used by dry impact rings. Surface light can opt out. */
  darkEdge?: boolean
}

/** Ring edges drawn at once for the whole game: the impact rings', the Yoink's gust rings' and the Chasers' outlines. */
export const EDGE_SLOTS = 48

/**
 * Every ring's dark edge in the game, by day: one small instanced batch and one material, so a
 * ring holds over a bright sky or snow where its additive light alone washes out. The plain
 * premultiplied blend the Grapple's cord uses (which darkens what is behind it), colour black.
 * Each slot is an owner's ring: its transform, its fade, and where its band lies on the quad
 * (`at`, `half`, in quad radii). Strong (EDGE_ALPHA), since the post chain gives back about half
 * of any darkening; nothing at night. Owners take a range of slots once (take), write them each
 * frame (set) and commit.
 */
export class RingEdges {
  readonly mesh: THREE.InstancedMesh
  readonly beyond: THREE.InstancedMesh
  private readonly look: THREE.InstancedBufferAttribute
  private next = 0
  private wasLive = false
  private prevHigh = 0
  private readonly unwarm: () => void
  private readonly detachHalf: () => void
  private readonly hidden = new THREE.Matrix4().makeScale(0, 0, 0)

  constructor(private readonly game: Game) {
    const geometry = new THREE.PlaneGeometry(2, 2)
    this.look = new THREE.InstancedBufferAttribute(new Float32Array(EDGE_SLOTS * 4), 4).setUsage(THREE.StreamDrawUsage)
    geometry.setAttribute('edgeLook', this.look)
    const look: N = attribute('edgeLook', 'vec4')
    const p: N = uv().mul(2).sub(1)
    const makeMat = (half: 'near' | 'far' | 'auto') => {
      const m = new THREE.MeshBasicNodeMaterial({
        name: half === 'far' ? 'gear ring edge beyond water' : 'gear ring edge',
        transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
      })
      m.blending = THREE.CustomBlending
      m.blendSrc = THREE.OneFactor; m.blendDst = THREE.OneMinusSrcAlphaFactor
      m.blendSrcAlpha = THREE.OneFactor; m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor
      m.fog = false
      m.colorNode = vec3(0, 0, 0)
      // Skip sqrt, pow(0.7), and waterHalfWeight outside the narrow ring band (~93% of every quad).
      m.opacityNode = Fn(() => {
        const out = float(0).toVar()
        const fade = look.x.toVar()
        If(fade.greaterThan(0.001), () => {
          const halfW = look.z.max(1e-3).toVar()
          const pv = p.toVar()
          const rSq = pv.dot(pv).toVar()
          const outer = look.y.add(halfW).toVar()
          const inner = max(float(0), look.y.sub(halfW)).toVar()
          If(rSq.lessThan(outer.mul(outer)).and(rSq.greaterThan(inner.mul(inner))), () => {
            // Check waterHalfWeight before sqrt/div/pow(0.7) so inactive water half skips all band shaping.
            const w = waterHalfWeight(positionWorld, half).toVar()
            If(w.greaterThan(0.001), () => {
              const d = abs(rSq.sqrt().sub(look.y)).toVar()
              If(d.lessThan(halfW), () => {
                const band = float(1).sub(d.div(halfW)).pow(0.7)
                out.assign(band.mul(fade).mul(EDGE_ALPHA).mul(w))
              })
            })
          })
        })
        return out
      })()
      return m
    }
    const edgeMat = makeMat('auto')
    this.mesh = new THREE.InstancedMesh(geometry, edgeMat, EDGE_SLOTS)
    this.mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    // Darken first, then the rings' light on top.
    this.mesh.renderOrder = 3
    for (let i = 0; i < EDGE_SLOTS; i++) this.mesh.setMatrixAt(i, this.hidden)
    this.beyond = new THREE.InstancedMesh(geometry, edgeMat, EDGE_SLOTS)
    this.beyond.instanceMatrix = this.mesh.instanceMatrix
    // The far half draws only while a ring reaches past the sea from the camera's side: the
    // edge is chosen per fragment by unbent world position, inside each ring's quad.
    this.detachHalf = attachWaterHalf(this.mesh, this.beyond, 3, undefined, {
      read: out => readInstancedHeights(this.mesh, this.prevHigh, out),
    })
    game.scene.add(this.mesh)
    // The gear warm-up draws this batch, empty or not, while it is armed (warm.ts exposeBatch).
    // A frame counter of its own here used to drain only in commit, which no owner calls while
    // idle, so the empty batch and its far half drew for the rest of the session.
    this.unwarm = warmGear(game, [], undefined, () => [this.mesh])
  }

  /** A range of `n` slots for one owner, taken once; its first index. */
  take(n: number): number {
    const first = this.next
    this.next = Math.min(EDGE_SLOTS, this.next + n)
    return first
  }

  /** Slot `i` this frame: the ring's world matrix, its fade (0 for none), and its band. */
  set(i: number, matrix: THREE.Matrix4 | null, fade: number, at = EDGE_AT, half = EDGE_HALF): void {
    if (i < 0 || i >= EDGE_SLOTS) return
    const safeFade = Number.isFinite(fade) ? Math.max(0, fade) : 0
    const safeAt = Number.isFinite(at) ? at : EDGE_AT
    const safeHalf = Number.isFinite(half) ? Math.max(1e-3, half) : EDGE_HALF
    this.mesh.setMatrixAt(i, matrix && safeFade > 0 ? matrix : this.hidden)
    this.look.setXYZW(i, matrix ? safeFade : 0, safeAt, safeHalf, 0)
  }

  /** After the owners' sets, once a frame (any owner may call it). */
  commit(): void {
    const arr = this.look.array as Float32Array
    let high = 0
    for (let i = 0; i < EDGE_SLOTS; i++) if (arr[i * 4] > 0) high = i + 1
    const live = high > 0
    this.mesh.visible = live
    if (!live && !this.wasLive) return
    const uploadCount = Math.max(1, high, this.prevHigh)
    this.prevHigh = high
    this.wasLive = live
    this.mesh.instanceMatrix.clearUpdateRanges()
    this.mesh.instanceMatrix.addUpdateRange(0, uploadCount * 16)
    this.mesh.instanceMatrix.needsUpdate = true
    this.look.clearUpdateRanges()
    this.look.addUpdateRange(0, uploadCount * 4)
    this.look.needsUpdate = true
  }

  dispose(): void { this.unwarm(); this.detachHalf(); this.beyond.dispose(); (this.beyond.material as THREE.Material).dispose(); this.mesh.removeFromParent(); this.mesh.dispose(); this.mesh.geometry.dispose(); (this.mesh.material as THREE.Material).dispose() }
}

/** The game's one ring-edge batch, made by its first user and disposed with its last. */
export function ringEdges(game: Game): { look: RingEdges; release(): void } {
  return sharedLook(game, 'ring edges', () => new RingEdges(game))
}

/**
 * Shared instanced additive pulse/glow material for ImpactPulses (ring & glow) and GroundGlow
 * so all three compile byte-identical WGSL and share one native WebGPU pipeline (#151, #445).
 */
export function createPulseGlowMaterial(kind: 'ring' | 'glow', name?: string): THREE.MeshBasicNodeMaterial {
  const p: N = uv().mul(2).sub(1)
  // Parameterize ring vs glow by uniform so ring, impact light, and firework ground glow share one GPU pipeline.
  const isGlowU = uniform(kind === 'glow' ? 1 : 0)
  const opScaleU = uniform(kind === 'glow' ? 1 : 0.65)
  // Guard 10-wave-sine waterHalfWeight, sqrt, and pow behind unit disc radius squared (skips 21.5% corners + inactive water half).
  const sw: N = Fn(() => {
    const out = float(0).toVar()
    const pv = p.toVar()
    const rSq = pv.dot(pv).toVar()
    If(rSq.lessThan(1), () => {
      const w = waterHalfWeight(positionWorld, 'auto').toVar()
      If(w.greaterThan(0.001), () => {
        const r = rSq.sqrt().toVar()
        const inv = float(1).sub(r).toVar()
        If(isGlowU.greaterThan(0.5), () => {
          out.assign(inv.pow(2.2).mul(w))
        }).Else(() => {
          // Read from the ground it crosses, so the front tears and heals as it runs outward.
          const torn = fastNoise3(positionWorld.mul(0.9)).toVar()
          const front = r.add(torn.mul(0.07)).sub(0.76).toVar()
          // Sharp ahead, trailing off behind: a front has a leading side.
          const band = max(float(0), float(1).sub(max(front.mul(6.5), front.mul(-2.7)))).toVar()
          const wisp = torn.mul(0.75).add(0.62).clamp(0.08, 1.3)
          out.assign(band.mul(band).mul(wisp).add(inv.mul(inv).mul(inv).mul(0.18)).mul(w))
        })
      })
    })
    return out
  })().toVar()
  const m = new THREE.MeshBasicNodeMaterial({
    name: name ?? (kind === 'glow' ? 'gear impact light' : 'gear impact ring'),
    transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
  })
  m.colorNode = sw.mul(hotExposureNode())
  m.opacityNode = sw.mul(opScaleU)
  m.blending = THREE.AdditiveBlending
  m.fog = false
  m.polygonOffset = true
  m.polygonOffsetFactor = -2
  m.polygonOffsetUnits = -2
  return m
}

/** A bounded pool; a busy scene replaces the oldest ring instead of allocating more. */
export class ImpactPulses {
  private readonly geometry = new THREE.PlaneGeometry(2, 2)
  private readonly material: THREE.MeshBasicNodeMaterial
  private readonly beyondMaterial: THREE.MeshBasicNodeMaterial
  private readonly mesh: THREE.InstancedMesh
  private readonly beyond: THREE.InstancedMesh
  private readonly detachHalf: () => void
  private readonly entries = Array.from({ length: CAPACITY }, () => ({ age: Infinity, seconds: 1, radius: 1, at: new THREE.Vector3(), rotation: new THREE.Quaternion(), color: new THREE.Color(), beam: 0, darkEdge: true, zeroed: true }))
  private cursor = 0
  private warming = 0
  private readonly transform = new THREE.Object3D()
  private readonly color = new THREE.Color()
  private readonly hidden = new THREE.Matrix4().makeScale(0, 0, 0)
  private readonly black = new THREE.Color(0, 0, 0)
  private readonly unwarm: () => void
  /** Rings only: their dark edges, by day (RingEdges), and the first of this pool's slots there. */
  private readonly edges: { look: RingEdges; release(): void } | null = null
  private readonly edgeFirst: number = -1

  constructor(private readonly game: Game, private readonly kind: 'ring' | 'glow' = 'ring') {
    this.material = createPulseGlowMaterial(kind)
    this.beyondMaterial = this.material
    this.mesh = new THREE.InstancedMesh(this.geometry, this.material, CAPACITY)
    this.mesh.instanceMatrix.setUsage(THREE.StreamDrawUsage)
    this.mesh.frustumCulled = false
    this.mesh.visible = false
    this.mesh.renderOrder = 4
    // Allocate instance colors before warm-up, so first use cannot change the shader layout.
    for (let i = 0; i < CAPACITY; i++) {
      this.mesh.setMatrixAt(i, this.hidden)
      this.mesh.setColorAt(i, this.black)
    }
    this.mesh.instanceColor!.setUsage(THREE.StreamDrawUsage)
    this.beyond = new THREE.InstancedMesh(this.geometry, this.beyondMaterial, CAPACITY)
    this.beyond.instanceMatrix = this.mesh.instanceMatrix
    this.beyond.instanceColor = this.mesh.instanceColor
    this.detachHalf = attachWaterHalf(this.mesh, this.beyond, 4)
    game.scene.add(this.mesh)
    if (kind === 'ring') {
      this.edges = ringEdges(game)
      this.edgeFirst = this.edges.look.take(CAPACITY)
    }
    this.unwarm = warmGear(game, [], () => { this.warming = 2 }, () => [this.mesh])
  }

  get active(): number {
    let n = 0
    for (let i = 0; i < CAPACITY; i++) if (this.entries[i].age < this.entries[i].seconds) n++
    return n
  }

  /** Frames left to write zeros after the last entry ended; then the pool sits idle. */
  private settle = 0
  private hasLive = false
  private prevHigh = 0

  emit(at: THREE.Vector3, normal: THREE.Vector3, options: PulseOptions): void {
    if (!Number.isFinite(at.x) || !Number.isFinite(at.y) || !Number.isFinite(at.z)) return
    const idx = this.cursor
    this.cursor = idx + 1 >= CAPACITY ? 0 : idx + 1
    const e = this.entries[idx]
    e.age = 0
    e.seconds = Number.isFinite(options.seconds) ? Math.max(0.05, options.seconds) : 0.05
    e.radius = Number.isFinite(options.radius) ? Math.max(0.1, options.radius) : 0.1
    tmpNorm.copy(normal)
    const nLenSq = tmpNorm.lengthSq()
    if (!Number.isFinite(nLenSq) || nLenSq < 1e-8) tmpNorm.copy(UP)
    else tmpNorm.multiplyScalar(1 / Math.sqrt(nLenSq))
    e.at.copy(at).addScaledVector(tmpNorm, 0.09)
    e.rotation.setFromUnitVectors(UP, tmpNorm)
    e.color.copy(options.color)
    const beam = options.beam ?? 0
    e.beam = Number.isFinite(beam) ? Math.max(0, Math.min(1, beam)) : 0
    e.darkEdge = options.darkEdge ?? true
    e.zeroed = false
    this.hasLive = true
  }

  update(dt: number): void {
    // Nothing alive and the last zeros written: skip the loop and the uploads entirely.
    if (!this.hasLive && this.settle === 0 && this.warming === 0) {
      if (this.mesh.visible) this.mesh.visible = false
      return
    }
    const safeDt = Number.isFinite(dt) && dt > 0 ? dt : 0
    let active = false
    let high = 0
    const day = this.edges ? 1 - vehicleNightAmount(this.game.scene) : 1
    const cam = this.edges ? (this.game.camera as THREE.PerspectiveCamera | undefined) : undefined
    const mPerPxScale = cam
      ? 2 * Math.tan(((cam.fov ?? 60) * Math.PI) / 360) / canvasCssHeight(this.game)
      : 0
    for (let i = 0; i < CAPACITY; i++) {
      const e = this.entries[i]
      if (e.zeroed && e.age >= e.seconds) continue
      high = i + 1
      e.age += safeDt
      const t = e.age / e.seconds
      const alive = t < 1
      if (!alive) {
        this.mesh.setMatrixAt(i, this.hidden)
        this.mesh.setColorAt(i, this.black)
        if (this.edges) this.edges.look.set(this.edgeFirst + i, null, 0, EDGE_AT, EDGE_HALF)
        e.zeroed = true
        continue
      }
      this.transform.position.copy(e.at)
      this.transform.quaternion.copy(e.rotation)
      const rem = 1 - t
      const rem2 = rem * rem
      // A ring races out and slows (ease-out): most of its reach in the first third of its life,
      // while it is still bright, so it reads at a glance; growing evenly, it was small while visible.
      const scale = e.radius * (this.kind === 'glow' ? 1 : 0.15 + 0.85 * (1 - rem2 * rem))
      this.transform.scale.setScalar(scale)
      this.transform.updateMatrix()
      this.mesh.setMatrixAt(i, this.transform.matrix)
      this.mesh.setColorAt(i, this.color.copy(e.color).multiplyScalar(this.kind === 'glow' ? rem ** 1.6 : rem2))
      if (this.edges && e.darkEdge) {
        // The band's width on screen: never thinner than EDGE_MIN_PX (at 40 m it was about two
        // pixels and barely read) nor thicker than EDGE_MAX_PX (a ring bursting on your own car,
        // metres from the lens, would grow a thick black hoop). In quad radii, just outside the
        // bright band, which ends at 0.94.
        let half = EDGE_HALF, at = EDGE_AT
        const mPerPx = scale > 0 && cam ? Math.max(0.1, cam.position.distanceTo(this.transform.position)) * mPerPxScale : 0
        if (mPerPx > 0) {
          const px = Math.min(EDGE_MAX_PX, Math.max(EDGE_MIN_PX, EDGE_HALF * scale / mPerPx))
          half = px * mPerPx / scale
          at = 0.94 + half
        }
        // By day it is drawn for every ring; at night only for one inside your own headlight beam,
        // where the hit's light washes into the beam's glare, and thinner (EDGE_NIGHT), since a
        // strong black band against dark ground would look cut out.
        const lit = Math.max(day, e.beam * EDGE_NIGHT_ALPHA)
        if (day < 1 && e.beam > day) { half *= 0.6 + 0.4 * day; at = 0.94 + half }
        this.edges.look.set(this.edgeFirst + i, this.transform.matrix, rem2 * lit * EDGE_IMPACT, at, half)
      } else {
        // A water contact can overwrite a live dry ring in this shared pool.
        this.edges?.look.set(this.edgeFirst + i, null, 0)
      }
      active = true
    }
    this.hasLive = active
    this.settle = active ? 1 : Math.max(0, this.settle - 1)
    this.mesh.visible = active || this.warming > 0
    if (this.warming > 0) this.warming--
    const uploadCount = Math.max(high, this.prevHigh)
    this.prevHigh = high
    if (uploadCount > 0) {
      this.mesh.instanceMatrix.clearUpdateRanges()
      this.mesh.instanceMatrix.addUpdateRange(0, uploadCount * 16)
      this.mesh.instanceMatrix.needsUpdate = true
      this.mesh.instanceColor!.clearUpdateRanges()
      this.mesh.instanceColor!.addUpdateRange(0, uploadCount * 3)
      this.mesh.instanceColor!.needsUpdate = true
    }
    this.edges?.look.commit()
  }

  reset(): void {
    this.hasLive = false
    for (const e of this.entries) e.age = Infinity
    this.mesh.visible = false
    if (this.edges) { for (let i = 0; i < CAPACITY; i++) this.edges.look.set(this.edgeFirst + i, null, 0); this.edges.look.commit() }
  }
  /** Carry the rings and lights across a world seam with the local player. */
  shift(dx: number, dz: number): void { for (const e of this.entries) { e.at.x += dx; e.at.z += dz } }
  dispose(): void {
    this.unwarm(); this.detachHalf(); this.beyond.dispose(); this.beyondMaterial.dispose(); this.mesh.removeFromParent(); this.mesh.dispose(); this.geometry.dispose(); this.material.dispose()
    this.edges?.release()
  }
}
