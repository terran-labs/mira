/**
 * How the Grapple (code name Bungee) is drawn: a "light tether".
 *
 * - The cord is a thin bright filament inside a soft sheath. Beads of light run along it the
 *   way the pull goes, faster and brighter as tension rises, so a player can read the pull at
 *   a glance. A slack cord droops and shimmers. Each cord carries its own colour, cyan when
 *   slack running to the owner's own paint under tension (warm gold for a grey paint).
 * - A taut cord reads as a tow line from 60 m: its filament keeps a few pixels of width
 *   however far away it is (up close it stays the same fine line), the sheath brightens, and
 *   one slow pulse every PULSE_SPACING metres travels along it the way it pulls. All of it
 *   scales with tension, so a slack cord looks exactly as it did. Reduced motion holds the
 *   beads, pulse and shimmer still.
 * - A hook in flight is a small star with a short comet tail.
 * - A ground anchor is a ring that pulses once on attach, then settles into a slow glow. The
 *   far vehicle of a vehicle cord gets a small star at its hitch.
 * - The landing marker while aiming is a thin soft ring with a faint centre.
 *
 * Every cord in the game is one ribbon in one shared buffer and every star, tail and ring is
 * one instance of one quad, so all Grapples together cost two draws and two pipelines. The
 * filament, sheath, beads and ring shapes are computed per pixel; nothing is loaded
 * (AGENTS.md: generate it, do not ship it).
 *
 * Both materials blend with (One, OneMinusSrcAlpha): the alpha carries a deeper shade of the
 * cord's colour that tints what is behind it, as the old normally blended tint layer did, and
 * the colour adds the light on top. One draw then does what an additive layer over a tint
 * layer did, and stays readable over a bright sky where additive light alone washes out.
 * Outside the falloff both colour and alpha are zero, so a quad never shows as a square.
 *
 * A graphics level change moves uniforms and rewrites the index buffer; it compiles nothing.
 * The pipelines compile while the world appears (../warm.ts).
 */
import { softenParticle } from '../../fx/softDepth'
import * as THREE from 'three/webgpu'
import { Fn, If, attribute, cameraPosition, float, max, mix, positionWorld, sin, uniform, uv, vec2, vec4 } from 'three/tsl'
import type { Game } from '../../core/Game'
import { graphicsLevel, levelNumber } from '../../core/quality'
import { hotExposureNode } from '../../vehicles/skins/hotExposure'
import { warmGear } from '../warm'
import { CORD_CLEARANCE, drapeCord, type CordSurface } from './drape'
import { MAX_BOTS, MAX_ROOM_PLAYERS } from '../../../shared/protocol'
import { hexToOklab } from '../../vehicles/tints'
import { vehicleNightAmount } from '../../vehicles/skins/nightReadability'
import { attachWaterHalf, waterHalfWeight } from '../../world/water/sideOfSurface'

// TSL nodes are dynamically typed; the effect sprites use the same alias.
type N = any // eslint-disable-line @typescript-eslint/no-explicit-any

const hermite = (x: N, lo: number, invSpan: number): THREE.Node<'float'> => {
  const s = (lo === 0 ? x : x.sub(lo)).mul(invSpan).clamp(0, 1).toVar()
  return s.mul(s).mul(float(3).sub(s.mul(2)))
}
const invHermite = (x: N, hi: number, invSpan: number): THREE.Node<'float'> => {
  const diff = float(hi).sub(x)
  const s = (invSpan === 1 ? diff : diff.mul(invSpan)).clamp(0, 1).toVar()
  return s.mul(s).mul(float(3).sub(s.mul(2)))
}

/** One cord for each permitted player seat plus every permitted bot id slot. */
export const TETHER_CORDS = MAX_ROOM_PLAYERS + MAX_BOTS
/** Ribbon segments per cord at the mobile and desktop levels, and at level 0. */
export const TETHER_SEGMENTS = 24
const SEGMENTS_LOW = 12
/** Landing markers drawn at once: one per Bungee that aims with a cursor. */
const MARKERS = 4
/** Spark instances per cord: the hook's star, its tail and the anchor. */
const PER_CORD = 3
const POINTS = TETHER_SEGMENTS + 1
const CORD_VERTS = POINTS * 2

/** Ribbon width in metres (the sheath), and the same at level 0 where there is no sheath. */
const WIDTH = 0.62
const WIDTH_LOW = 0.26
/** The ribbon never gets thinner on screen than this many metres of width per metre away. */
const MIN_SCREEN = 0.03
/** Metres between beads, and a bead's half length. */
export const BEAD_SPACING = 2.6
const BEAD_HALF = 0.32
/**
 * Metres between the slow pulses of a taut cord. The pulse runs at half the beads' speed,
 * so the drawing phase wraps at twice this (a whole number of bead spacings).
 */
const PULSE_SPACING = BEAD_SPACING * 4
export const PHASE_WRAP = PULSE_SPACING * 2
/** A pulse's half length as a fraction of PULSE_SPACING. */
const PULSE_HALF = 0.16
/** At full tension the ribbon is this much wider up close, and this much more per metre away. */
const TAUT_WIDEN = 0.3
const TAUT_SCREEN = 0.03
/**
 * At full tension the filament's half width never falls below this many metres per metre
 * away: about two and a half pixels of an 800 pixel tall view at 50 degrees, whatever the distance. Up
 * close the fixed width is larger, so the line near the player stays as fine as it was.
 */
const TAUT_FILAMENT = 0.003
/** Sheath and tint fade in over this many metres at each end, so the ribbon has no cut edge. */
const END_FADE = 0.45
/** By day, how much the cord darkens what is behind its centre (see cordMaterial). */
const DAY_DARKEN = 0.85
/** Deeper shade of the cord's own colour that tints what is behind it. */
const TINT = 0.14

/** Linear RGB at daytime exposure: slack is cool plasma cyan, taut runs warm gold. */
export const SLACK_RGB = [0.25, 1.4, 2.2] as const
export const TAUT_RGB = [3.2, 2.0, 0.55] as const

/** Spark shapes, as the shader reads them from the centre's w. */
const Kind = { Star: 0, Tail: 1, Ring: 2, Marker: 3 } as const
type Kind = (typeof Kind)[keyof typeof Kind]

/** Blending for both materials: colour adds light, alpha darkens toward the tint. */
function tintAndLight(m: THREE.MeshBasicNodeMaterial): void {
  m.transparent = true
  m.depthWrite = false
  m.blending = THREE.CustomBlending
  m.blendSrc = THREE.OneFactor
  m.blendDst = THREE.OneMinusSrcAlphaFactor
  m.blendSrcAlpha = THREE.OneFactor
  m.blendDstAlpha = THREE.OneMinusSrcAlphaFactor
  m.side = THREE.DoubleSide
  m.forceSinglePass = true
}

const CORD_STRIDE = 12
const SPARK_STRIDE = 16

/** Same layout as a real cord buffer, with `verts` vertices packed into one interleaved buffer. */
function cordGeometry(verts: number): { geometry: THREE.BufferGeometry; buffer: THREE.InterleavedBuffer } {
  const g = new THREE.BufferGeometry()
  const buffer = new THREE.InterleavedBuffer(new Float32Array(verts * CORD_STRIDE), CORD_STRIDE).setUsage(THREE.StreamDrawUsage)
  g.setAttribute('position', new THREE.InterleavedBufferAttribute(buffer, 3, 0))
  // s metres from the owner's end, metres to the far end, across (-1 to 1), tension 0 to 1.
  g.setAttribute('gtAlong', new THREE.InterleavedBufferAttribute(buffer, 4, 3))
  // Linear colour, and the bead phase in metres.
  g.setAttribute('gtColor', new THREE.InterleavedBufferAttribute(buffer, 4, 7))
  // How much of the cord shows, 0 to 1: a let-go cord fades out (Bungee's release effects).
  g.setAttribute('gtFade', new THREE.InterleavedBufferAttribute(buffer, 1, 11))
  return { geometry: g, buffer }
}

function sparkGeometry(instances: number): { geometry: THREE.InstancedBufferGeometry; buffer: THREE.InstancedInterleavedBuffer } {
  const plane = new THREE.PlaneGeometry(1, 1)
  const g = new THREE.InstancedBufferGeometry().copy(plane as unknown as THREE.InstancedBufferGeometry)
  plane.dispose()
  const buffer = new THREE.InstancedInterleavedBuffer(new Float32Array(instances * SPARK_STRIDE), SPARK_STRIDE, 1).setUsage(THREE.StreamDrawUsage)
  g.setAttribute('gsCentre', new THREE.InterleavedBufferAttribute(buffer, 4, 0)) // centre, kind
  g.setAttribute('gsAxisU', new THREE.InterleavedBufferAttribute(buffer, 4, 4)) // half axis along the quad's x, brightness
  g.setAttribute('gsAxisV', new THREE.InterleavedBufferAttribute(buffer, 4, 8)) // half axis along y, pulse wave 0 to 1 (rings)
  g.setAttribute('gsColor', new THREE.InterleavedBufferAttribute(buffer, 4, 12)) // linear colour, tint strength
  g.instanceCount = instances
  return { geometry: g, buffer }
}

/**
 * Everything every Grapple in one game draws with. Shared through `sharedLook` (../warm.ts):
 * each Bungee takes a cord slot per cord and writes it every frame.
 */
export class TetherLook {
  readonly cord: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial>
  readonly sparks: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshBasicNodeMaterial>
  readonly cordBeyond: THREE.Mesh<THREE.BufferGeometry, THREE.MeshBasicNodeMaterial>
  readonly sparksBeyond: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.MeshBasicNodeMaterial>
  private readonly clock: N = uniform(0)
  /** 1 by day, 0 at night (vehicleNightAmount): how much of the daytime darkening the cord draws. */
  private readonly day: N = uniform(1)
  /** Sheath brightness: 0 at level 0. */
  private readonly sheath: N = uniform(1)
  /** Core half width as a fraction of the ribbon's half width. */
  private readonly core: N = uniform(0.16)
  /** The ribbon's width in metres at this level (the shader rebuilds each pixel's width). */
  private readonly ribbon: N = uniform(WIDTH)
  private readonly cordBuf: THREE.InterleavedBuffer
  private readonly sparkBuf: THREE.InstancedInterleavedBuffer
  private readonly cordData: Float32Array
  private readonly sparkData: Float32Array
  private cordDirty = false
  private sparkDirty = false
  private readonly cordUsed = new Array<boolean>(TETHER_CORDS).fill(false)
  private readonly markerUsed = new Array<boolean>(MARKERS).fill(false)
  private readonly markerShown = new Array<boolean>(MARKERS).fill(false)
  private cordTop = 0
  private wasCordLive = false
  private wasSparkLive = false
  private level = -1
  /** Ribbon segments drawn per cord at this graphics level. */
  segments = TETHER_SEGMENTS
  /** Ribbon width at this level. */
  width = WIDTH
  /** False at level 0: no comet tails. */
  tails = true
  private readonly camRight = new THREE.Vector3()
  private readonly camUp = new THREE.Vector3()
  private readonly camPos = new THREE.Vector3()
  private readonly tan = new THREE.Vector3()
  private readonly view = new THREE.Vector3()
  private readonly side = new THREE.Vector3()
  private readonly edges = [Array.from({ length: POINTS }, () => new THREE.Vector3()), Array.from({ length: POINTS }, () => new THREE.Vector3())]
  private readonly segDist = new Float32Array(POINTS)
  private readonly t1 = new THREE.Vector3()
  private readonly t2 = new THREE.Vector3()
  private readonly proxies: THREE.BufferGeometry[]
  private readonly unwarm: () => void
  private readonly detachHalves: (() => void)[]

  constructor(private readonly game: Game) {
    const { geometry: cordGeo, buffer: cordBuf } = cordGeometry(TETHER_CORDS * CORD_VERTS)
    const index = new Uint16Array(TETHER_CORDS * TETHER_SEGMENTS * 6)
    cordGeo.setIndex(new THREE.BufferAttribute(index, 1))
    this.cordBuf = cordBuf
    this.cordData = cordBuf.array as Float32Array
    cordGeo.setDrawRange(0, 0)

    const { geometry: sparkGeo, buffer: sparkBuf } = sparkGeometry(MARKERS + TETHER_CORDS * PER_CORD)
    this.sparkBuf = sparkBuf
    this.sparkData = sparkBuf.array as Float32Array
    sparkGeo.instanceCount = 0

    const cordMat = this.cordMaterial('auto')
    const sparkMat = this.sparkMaterial('auto')
    this.cord = new THREE.Mesh(cordGeo, cordMat)
    this.cordBeyond = new THREE.Mesh(cordGeo, cordMat)
    this.sparks = new THREE.Mesh(sparkGeo, sparkMat)
    this.sparksBeyond = new THREE.Mesh(sparkGeo, sparkMat)
    for (const m of [this.cord, this.sparks]) { m.frustumCulled = false; m.visible = false }
    this.cord.renderOrder = 3
    this.sparks.renderOrder = 4
    this.detachHalves = [
      attachWaterHalf(this.cord, this.cordBeyond, 3),
      attachWaterHalf(this.sparks, this.sparksBeyond, 4),
    ]
    game.scene.add(this.cord, this.sparks)
    this.retier()

    // Proxies with the same layout and nothing in them: all zero, so they cover no pixel.
    const cordProxy = cordGeometry(4).geometry
    cordProxy.setIndex([0, 1, 2, 1, 3, 2])
    const sparkProxy = sparkGeometry(1).geometry
    this.proxies = [cordProxy, sparkProxy]
    this.unwarm = warmGear(game, [
      [cordProxy, this.cord.material],
      [sparkProxy, this.sparks.material],
    ], undefined, () => [this.cord, this.sparks])
  }

  private cordMaterial(sideHalf: 'near' | 'far' | 'auto'): THREE.MeshBasicNodeMaterial {
    const m = new THREE.MeshBasicNodeMaterial({ name: sideHalf === 'far' ? 'gear bungee tether beyond water' : 'gear bungee tether' })
    tintAndLight(m)
    const along: N = attribute('gtAlong', 'vec4'), col: N = attribute('gtColor', 'vec4'), fade: N = attribute('gtFade', 'float')
    // Pack hotExposure and camera distance into one vec2 varying (saves 1 varying slot).
    const vMeta: N = vec2(hotExposureNode(), positionWorld.distance(cameraPosition)).toVarying('vTetherMeta')
    const w: N = waterHalfWeight(positionWorld, sideHalf)
    // Pass waterHalfWeight as an explicit Fn arg so node traversal keeps seeing it, while guarding
    // the full filament/pulse/sheath/bead ALU on the inactive water-half pass (w == 0) and faded cords.
    const evalCord = Fn(([hw]: [N]) => {
      const out = vec4(0).toVar()
      If(hw.greaterThan(0.001).and(fade.greaterThan(0.001)), () => {
        const s = along.x, rest = along.y, across = along.z.abs().toVar(), tension = along.w
        // Middle >95% of cord length (s >= END_FADE and rest >= END_FADE) has ends === 1: skip both Hermites.
        const ends = float(1).toVar()
        If(s.min(rest).lessThan(END_FADE), () => {
          If(s.lessThan(END_FADE), () => { ends.mulAssign(hermite(s, 0, 1 / END_FADE)) })
          If(rest.lessThan(END_FADE), () => { ends.mulAssign(hermite(rest, 0, 1 / END_FADE)) })
        })
        const dist = vMeta.y
        const half = max(this.ribbon.mul(tension.mul(TAUT_WIDEN).add(1)), dist.mul(this.ribbon).mul(tension.mul(TAUT_SCREEN).add(MIN_SCREEN))).mul(0.5)
        const core = max(this.core, dist.mul(TAUT_FILAMENT).mul(tension).div(half)).toVar()
        const filament = float(0).toVar()
        // Filament vanishes for across >= core (~84% of ribbon width): skip division and mix outside core.
        If(across.lessThan(core), () => {
          const c = float(1).sub(across.div(core)).toVar()
          filament.assign(c.mul(c).mul(mix(0.9, 1.5, tension)))
        })
        const pulse = float(0).toVar()
        // Slack cords (tension == 0) skip pulse fract and Hermite ramp.
        If(tension.greaterThan(0.001), () => {
          const pf = s.add(col.w.mul(0.5)).mul(1 / PULSE_SPACING).fract().sub(0.5).abs().mul(1 / PULSE_HALF).toVar()
          If(pf.lessThan(1), () => {
            pulse.assign(invHermite(pf, 1, 1).mul(tension).mul(ends))
          })
        })
        const soft = float(1).sub(across).toVar()
        const soft2 = soft.mul(soft).toVar()
        const soft4 = soft2.mul(soft2)
        const sheath = float(0).toVar()
        // Level 0 (sheath == 0) skips shimmer sin() and sheath lighting completely.
        If(this.sheath.greaterThan(0.001), () => {
          const shimmer = float(0.7).toVar()
          If(tension.lessThan(0.999), () => {
            shimmer.assign(sin(s.mul(1.9).sub(this.clock.mul(2.6))).mul(0.5).add(0.5).mul(float(1).sub(tension)).mul(0.6).add(0.7))
          })
          sheath.assign(soft2.mul(soft).mul(this.sheath).mul(ends).mul(shimmer).mul(tension.mul(0.9).add(pulse.mul(1.2)).add(1)).mul(0.32))
        })
        const bead = float(0).toVar()
        const beadBand = this.core.mul(2.6).toVar()
        // Beads vanish for across >= 2.6 * core (~58% of ribbon width): skip fract and division outside band.
        If(across.lessThan(beadBand), () => {
          const f = s.add(col.w).mul(1 / BEAD_SPACING).fract().sub(0.5).abs().mul(BEAD_SPACING / BEAD_HALF)
          const along1 = max(float(0), float(1).sub(f)).toVar()
          const wide = float(1).sub(across.div(beadBand)).toVar()
          bead.assign(along1.mul(along1).mul(wide.mul(wide)).mul(mix(0.35, 2.4, tension)).mul(ends))
        })
        const nightA = soft2.mul(0.42)
        const dayA = soft4.mul(DAY_DARKEN)
        const tintA = mix(nightA, dayA, this.day).mul(ends).clamp(0, 1).mul(fade).toVar()
        const totalLight = filament.mul(pulse.mul(0.8).add(0.9)).add(sheath).add(bead).mul(fade).add(tintA.mul(TINT).mul(float(1).sub(this.day)))
        const rgb = col.xyz.mul(totalLight).mul(vMeta.x).mul(hw)
        out.assign(vec4(rgb, tintA.mul(hw)))
      })
      return out
    })(w).toVar()
    m.colorNode = evalCord.xyz
    m.opacityNode = evalCord.w
    softenParticle(m, .055)
    return m
  }

  private sparkMaterial(half: 'near' | 'far' | 'auto'): THREE.MeshBasicNodeMaterial {
    const m = new THREE.MeshBasicNodeMaterial({ name: half === 'far' ? 'gear bungee spark beyond water' : 'gear bungee spark' })
    tintAndLight(m)
    const centre: N = attribute('gsCentre', 'vec4'), axisU: N = attribute('gsAxisU', 'vec4')
    const axisV: N = attribute('gsAxisV', 'vec4'), col: N = attribute('gsColor', 'vec4')
    // The plane runs -0.5 to 0.5; the axes are half extents.
    const q: N = attribute('position', 'vec3').mul(2)
    m.positionNode = centre.xyz.add(axisU.xyz.mul(q.x)).add(axisV.xyz.mul(q.y))
    // Hoist per-instance colour*exposure and metadata to vertex varyings.
    const vCol: N = col.xyz.mul(hotExposureNode()).toVarying('vTetherSparkCol')
    const vMeta: N = vec4(centre.w, axisU.w, axisV.w, col.w).toVarying('vTetherSparkMeta')
    const p: N = uv().mul(2).sub(1)
    const w: N = waterHalfWeight(positionWorld, half)
    // Branch by spark kind and guard behind waterHalfWeight so each sprite computes only 1 of 4
    // shapes and skips inactive water-half draws and circular quad corners.
    const evalSpark = Fn(([hw, meta]: [N, N]) => {
      const out = vec2(0).toVar() // (shape * hw, tintA * hw)
      If(hw.greaterThan(0.001), () => {
        const pv = p.toVar()
        const kind = meta.x, wave = meta.z, tintStr = meta.w
        const band = (r: N, radius: N, h: number) => { const d = max(float(0), float(1).sub(r.sub(radius).abs().mul(1 / h))).toVar(); return d.mul(d) }
        If(kind.lessThan(0.5), () => {
          // Star: a soft glow with a hot heart and two faint flares.
          const r2 = pv.dot(pv).toVar()
          If(r2.lessThan(1.0), () => {
            const s = float(1).sub(r2.sqrt()).toVar()
            const s2 = s.mul(s).toVar(), s3 = s2.mul(s).toVar(), s4 = s2.mul(s2), s7 = s4.mul(s3).toVar(), s14 = s7.mul(s7)
            const flare = max(float(0), float(1).sub(pv.y.abs().mul(16))).add(max(float(0), float(1).sub(pv.x.abs().mul(16)))).mul(s3).mul(0.5)
            const ta: N = s2.mul(tintStr).clamp(0, 1)
            out.assign(vec2(s3.mul(0.55).add(s14.mul(2.4)).add(flare), ta))
          })
        }).ElseIf(kind.lessThan(1.5), () => {
          // Tail: brightest at the head (x = 1), thinning to nothing behind.
          const t = pv.x.add(1).mul(0.5).clamp(0, 1).toVar()
          const across = max(float(0), float(1).sub(pv.y.abs())).toVar()
          const across3 = across.mul(across).mul(across)
          const tip = float(1).toVar()
          If(pv.x.greaterThan(0.82), () => { tip.assign(invHermite(pv.x, 1, 1 / 0.18)) })
          const tail = t.mul(t).mul(across3).mul(tip).mul(0.9).toVar()
          out.assign(vec2(tail, tail.mul(0.6).mul(tintStr).clamp(0, 1)))
        }).ElseIf(kind.lessThan(2.5), () => {
          // Ring: a crisp band with a soft halo, and one wave that runs outward on attach.
          const r2 = pv.dot(pv).toVar()
          If(r2.lessThan(1.0), () => {
            const r = r2.sqrt().toVar()
            const s = float(1).sub(r).toVar(), s2 = s.mul(s)
            const pulse = float(0).toVar()
            If(wave.greaterThan(0.001), () => {
              pulse.assign(band(r, mix(0.2, 1, wave), 0.09).mul(float(1).sub(wave)).mul(1.6))
            })
            const ring = band(r, float(0.74), 0.07).add(band(r, float(0.74), 0.32).mul(0.3)).add(s2.mul(0.12)).add(pulse).toVar()
            const ta: N = ring.clamp(0, 1).mul(0.55).mul(tintStr).clamp(0, 1)
            out.assign(vec2(ring, ta))
          })
        }).Else(() => {
          // Landing marker: thinner, with a faint centre point.
          const r2 = pv.dot(pv).toVar()
          If(r2.lessThan(1.0), () => {
            const r = r2.sqrt().toVar()
            const centerDot = max(float(0), float(1).sub(r.mul(10))).toVar()
            const marker = band(r, float(0.84), 0.05).add(band(r, float(0.84), 0.22).mul(0.22)).add(centerDot.mul(centerDot).mul(0.7)).toVar()
            const ta: N = marker.clamp(0, 1).mul(0.55).mul(tintStr).clamp(0, 1)
            out.assign(vec2(marker, ta))
          })
        })
        out.mulAssign(hw)
      })
      return out
    })(w, vMeta).toVar()
    const shape = evalSpark.x, tintA = evalSpark.y
    m.colorNode = vCol.mul(shape.mul(vMeta.y).add(tintA.mul(TINT)))
    m.opacityNode = tintA
    softenParticle(m, .09)
    return m
  }

  // --- cords ---------------------------------------------------------------------------

  /** A cord slot, or -1 when all are taken: that cord pulls unseen. */
  takeCord(): number {
    const slot = this.cordUsed.indexOf(false)
    if (slot < 0) return -1
    this.cordUsed[slot] = true
    this.cordTop = Math.max(this.cordTop, slot + 1)
    this.hideCord(slot)
    return slot
  }

  freeCord(slot: number): void {
    if (slot < 0 || !this.cordUsed[slot]) return
    this.hideCord(slot)
    this.cordUsed[slot] = false
    this.cordTop = this.cordUsed.lastIndexOf(true) + 1
    this.flush()
  }

  /** Draw nothing for this cord this frame: its ribbon and sparks collapse to a point. */
  hideCord(slot: number): void {
    if (slot < 0) return
    const d = this.cordData
    const end = (slot + 1) * CORD_VERTS * CORD_STRIDE
    for (let o = slot * CORD_VERTS * CORD_STRIDE; o < end; o += CORD_STRIDE) {
      if (d[o] !== 0 || d[o + 1] !== 0 || d[o + 2] !== 0) {
        d[o] = 0; d[o + 1] = 0; d[o + 2] = 0
        this.cordDirty = true
      }
    }
    for (let k = 0; k < PER_CORD; k++) this.hideSpark(MARKERS + slot * PER_CORD + k)
  }

  /**
   * Write one cord's ribbon through `points` (this.segments + 1 of them, owner's end first).
   * `tension` is 0 to 1, `phase` is the bead offset in metres, `rgb` its linear colour, and
   * `fade` how much of it shows (1 for a live cord, toward 0 as a let-go cord fades out).
   */
  writeCord(slot: number, points: readonly THREE.Vector3[], tension: number, phase: number, rgb: readonly number[], surface?: CordSurface, fade = 1): void {
    if (slot < 0) return
    const n = this.segments
    const segDist = this.segDist
    let total = 0
    segDist[0] = 0
    for (let i = 1; i <= n; i++) {
      const a = points[i - 1], b = points[i]
      const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z
      total += Math.sqrt(dx * dx + dy * dy + dz * dz)
      segDist[i] = total
    }
    const base = slot * CORD_VERTS
    const minW = this.width * (1 + TAUT_WIDEN * tension)
    const distScale = this.width * (MIN_SCREEN + TAUT_SCREEN * tension)
    const cord = this.cordData
    const r0 = rgb[0], r1 = rgb[1], r2 = rgb[2]
    const edges0 = this.edges[0], edges1 = this.edges[1]
    const camX = this.camPos.x, camY = this.camPos.y, camZ = this.camPos.z
    for (let i = 0; i <= n; i++) {
      const p = points[i]
      const px = p.x, py = p.y, pz = p.z
      const s = segDist[i]
      const pNext = points[i < n ? i + 1 : n], pPrev = points[i > 0 ? i - 1 : 0]
      const tx = pNext.x - pPrev.x, ty = pNext.y - pPrev.y, tz = pNext.z - pPrev.z
      const vx = camX - px, vy = camY - py, vz = camZ - pz
      // Kept in step with the cord shader, which rebuilds this width per pixel.
      const w = Math.max(minW, Math.sqrt(vx * vx + vy * vy + vz * vz) * distScale)
      let sx = ty * vz - tz * vy, sy = tz * vx - tx * vz, sz = tx * vy - ty * vx
      const len = Math.sqrt(sx * sx + sy * sy + sz * sz)
      if (len > 1e-8) { const k = (w * 0.5) / len; sx *= k; sy *= k; sz *= k }
      else { sx = w * 0.5; sy = 0; sz = 0 }
      // Preserve full width when airborne and clear. At surface contact (including
      // a wide ribbon whose edge would hit the ground), taper this endpoint to its
      // unchanged centre BEFORE edge draping. The adjoining triangles provide the
      // width ramp without new vertices. A buried centre skips this taper; the
      // edge drape still applies its visual fallback, not exact attachment.
      if (surface && (i === 0 || i === n) && py >= surface.heightAt(px, pz)) {
        const leftGap = py - sy - surface.heightAt(px - sx, pz - sz)
        const rightGap = py + sy - surface.heightAt(px + sx, pz + sz)
        if ((leftGap < rightGap ? leftGap : rightGap) <= CORD_CLEARANCE) { sx = 0; sy = 0; sz = 0 }
      }
      const restS = total - s
      const v0 = base + i * 2, v1 = v0 + 1
      if (surface) {
        edges0[i].set(px - sx, py - sy, pz - sz)
        edges1[i].set(px + sx, py + sy, pz + sz)
      }
      const o0 = v0 * CORD_STRIDE, o1 = v1 * CORD_STRIDE
      cord[o0] = px - sx; cord[o0 + 1] = py - sy; cord[o0 + 2] = pz - sz
      cord[o0 + 3] = s; cord[o0 + 4] = restS; cord[o0 + 5] = -1; cord[o0 + 6] = tension
      cord[o0 + 7] = r0; cord[o0 + 8] = r1; cord[o0 + 9] = r2; cord[o0 + 10] = phase
      cord[o0 + 11] = fade
      cord[o1] = px + sx; cord[o1 + 1] = py + sy; cord[o1 + 2] = pz + sz
      cord[o1 + 3] = s; cord[o1 + 4] = restS; cord[o1 + 5] = 1; cord[o1 + 6] = tension
      cord[o1 + 7] = r0; cord[o1 + 8] = r1; cord[o1 + 9] = r2; cord[o1 + 10] = phase
      cord[o1 + 11] = fade
    }
    if (surface) {
      for (let k = 0; k < 2; k++) {
        // False means visual-clearance fallback, not untouched geometry. Keep
        // writing it: physical anchors stay fixed and attachment is not certified.
        const edge = this.edges[k]
        drapeCord(edge, n + 1, surface)
        for (let i = 0; i <= n; i++) {
          const p = edge[i], o = (base + i * 2 + k) * CORD_STRIDE
          cord[o] = p.x; cord[o + 1] = p.y; cord[o + 2] = p.z
        }
      }
    }
    this.cordDirty = true
  }

  // --- sparks --------------------------------------------------------------------------

  /** Spark index of a cord's star (0), tail (1) or anchor (2). */
  cordSpark(slot: number, k: 0 | 1 | 2): number {
    return slot < 0 ? -1 : MARKERS + slot * PER_CORD + k
  }

  takeMarker(): number {
    const i = this.markerUsed.indexOf(false)
    if (i >= 0) this.markerUsed[i] = true
    return i
  }

  freeMarker(i: number): void {
    if (i < 0) return
    this.markerUsed[i] = false
    this.showMarker(i, false)
  }

  /** Hide a marker, or note that it is shown; write it with `ring`. */
  showMarker(i: number, shown: boolean): void {
    if (i < 0) return
    this.markerShown[i] = shown
    if (!shown) this.hideSpark(i)
  }

  hideSpark(i: number): void {
    if (i < 0) return
    const d = this.sparkData, o = i * SPARK_STRIDE
    for (let k = 4; k < 12; k++) {
      if (d[o + k] !== 0) { d[o + k] = 0; this.sparkDirty = true }
    }
  }

  /** A camera facing star of radius `size`. */
  star(i: number, at: THREE.Vector3, size: number, rgb: readonly number[], bright: number, tint: number): void {
    if (i < 0) return
    this.spark(i, at, Kind.Star, this.t1.copy(this.camRight).multiplyScalar(size), this.t2.copy(this.camUp).multiplyScalar(size), bright, 0, rgb, tint)
  }

  /** A streak from `head` back along -`dir` (unit) for `length` metres, `width` wide. */
  tail(i: number, head: THREE.Vector3, dir: THREE.Vector3, length: number, width: number, rgb: readonly number[], bright: number): void {
    if (i < 0) return
    if (!this.tails || length < 0.05) { this.hideSpark(i); return }
    const c = this.view.copy(head).addScaledVector(dir, -length / 2)
    this.t1.copy(dir).multiplyScalar(length / 2)
    this.side.subVectors(this.camPos, c)
    this.t2.crossVectors(dir, this.side)
    const l = this.t2.length()
    if (l < 1e-6) { this.hideSpark(i); return }
    this.t2.multiplyScalar(width / 2 / l)
    this.spark(i, c, Kind.Tail, this.t1, this.t2, bright, 0, rgb, 0.5)
  }

  /** A ring of `radius` lying on the surface with this unit normal. */
  ring(i: number, at: THREE.Vector3, normal: THREE.Vector3, radius: number, rgb: readonly number[], bright: number, wave: number, marker = false): void {
    if (i < 0) return
    // Any tangent: cross with whichever axis is least parallel.
    this.t1.set(Math.abs(normal.y) < 0.9 ? 0 : 1, Math.abs(normal.y) < 0.9 ? 1 : 0, 0).cross(normal).normalize()
    this.t2.crossVectors(normal, this.t1)
    this.t1.multiplyScalar(radius); this.t2.multiplyScalar(radius)
    this.spark(i, at, marker ? Kind.Marker : Kind.Ring, this.t1, this.t2, bright, wave, rgb, marker ? 0.5 : 0.7)
  }

  private spark(i: number, at: THREE.Vector3, kind: Kind, u: THREE.Vector3, v: THREE.Vector3, bright: number, wave: number, rgb: readonly number[], tint: number): void {
    const s = this.sparkData, o = i * SPARK_STRIDE
    if (
      s[o] === at.x && s[o + 1] === at.y && s[o + 2] === at.z && s[o + 3] === kind &&
      s[o + 4] === u.x && s[o + 5] === u.y && s[o + 6] === u.z && s[o + 7] === bright &&
      s[o + 8] === v.x && s[o + 9] === v.y && s[o + 10] === v.z && s[o + 11] === wave &&
      s[o + 12] === rgb[0] && s[o + 13] === rgb[1] && s[o + 14] === rgb[2] && s[o + 15] === tint
    ) return
    s[o] = at.x; s[o + 1] = at.y; s[o + 2] = at.z; s[o + 3] = kind
    s[o + 4] = u.x; s[o + 5] = u.y; s[o + 6] = u.z; s[o + 7] = bright
    s[o + 8] = v.x; s[o + 9] = v.y; s[o + 10] = v.z; s[o + 11] = wave
    s[o + 12] = rgb[0]; s[o + 13] = rgb[1]; s[o + 14] = rgb[2]; s[o + 15] = tint
    this.sparkDirty = true
  }

  // --- frame ---------------------------------------------------------------------------

  /** Before writing this frame: the camera, the clock and the graphics level. */
  begin(camera: THREE.Camera, time: number): THREE.Vector3 {
    if (this.level !== levelNumber(graphicsLevel.value)) this.retier()
    // Reduced motion: the slack shimmer holds still (the bead and pulse phase is held by the
    // caller, see reducedMotion).
    if (!reducedMotion()) this.clock.value = time
    this.day.value = 1 - vehicleNightAmount(this.game.scene)
    camera.updateMatrixWorld()
    const e = camera.matrixWorld.elements
    const rLenSq = e[0] * e[0] + e[1] * e[1] + e[2] * e[2]
    if (Math.abs(rLenSq - 1) <= 1e-4) this.camRight.set(e[0], e[1], e[2])
    else { const invR = rLenSq > 0 ? 1 / Math.sqrt(rLenSq) : 1; this.camRight.set(e[0] * invR, e[1] * invR, e[2] * invR) }
    const uLenSq = e[4] * e[4] + e[5] * e[5] + e[6] * e[6]
    if (Math.abs(uLenSq - 1) <= 1e-4) this.camUp.set(e[4], e[5], e[6])
    else { const invU = uLenSq > 0 ? 1 / Math.sqrt(uLenSq) : 1; this.camUp.set(e[4] * invU, e[5] * invU, e[6] * invU) }
    this.camPos.set(e[12], e[13], e[14])
    return this.camPos
  }

  /**
   * Every idle frame (Bungee.update): an empty cord or spark batch stays out of the draw. flush()
   * hides them only on the frame they empty, and a warm-up that showed them again could leave them
   * drawing nothing, every pass, for the rest of the session. Only the flushed-empty state is
   * hidden (no range, no instances): a warm-up's exposure gives them one of each, and is left alone.
   */
  hideIdle(): void {
    if (this.cord.visible && this.cordTop === 0 && this.cord.geometry.drawRange.count === 0) this.cord.visible = false
    if (this.sparks.visible && this.sparks.geometry.instanceCount === 0) this.sparks.visible = false
  }

  /** After writing: upload what is in use. Cheap to call more than once a frame. */
  flush(): void {
    const top = this.cordTop
    if (top > 0 || this.wasCordLive) {
      this.wasCordLive = top > 0
      const g = this.cord.geometry
      g.setDrawRange(0, top * this.segments * 6)
      this.cord.visible = top > 0
      const verts = top * CORD_VERTS
      this.cordBuf.clearUpdateRanges()
      if (top > 0 && this.cordDirty) {
        this.cordBuf.addUpdateRange(0, verts * CORD_STRIDE)
        this.cordBuf.needsUpdate = true
        this.cordDirty = false
      }
    }
    let markers = false
    for (let i = 0; i < this.markerShown.length; i++) if (this.markerShown[i]) { markers = true; break }
    const sparks = top > 0 || markers ? MARKERS + top * PER_CORD : 0
    if (sparks > 0 || this.wasSparkLive) {
      this.wasSparkLive = sparks > 0
      this.sparks.geometry.instanceCount = sparks
      this.sparks.visible = sparks > 0
      this.sparkBuf.clearUpdateRanges()
      if (sparks > 0 && this.sparkDirty) {
        this.sparkBuf.addUpdateRange(0, sparks * SPARK_STRIDE)
        this.sparkBuf.needsUpdate = true
        this.sparkDirty = false
      }
    }
  }

  dispose(): void {
    this.unwarm()
    for (const detach of this.detachHalves) detach()
    for (const g of this.proxies) g.dispose()
    for (const m of [this.cordBeyond, this.sparksBeyond]) { m.dispose(); m.material.dispose() }
    for (const m of [this.cord, this.sparks]) { m.removeFromParent(); m.dispose(); m.geometry.dispose(); m.material.dispose() }
  }

  /** Segments, width, sheath and tails for this graphics level. */
  private retier(): void {
    this.level = levelNumber(graphicsLevel.value)
    const low = this.level === 0
    this.segments = low ? SEGMENTS_LOW : TETHER_SEGMENTS
    this.width = low ? WIDTH_LOW : WIDTH
    this.tails = !low
    this.sheath.value = low ? 0 : 1
    this.ribbon.value = this.width
    // The filament keeps about the same width in metres whatever the ribbon's width.
    this.core.value = Math.min(0.6, (0.05 / this.width) * 2)
    const index = this.cord.geometry.getIndex()!
    const a = index.array as Uint16Array
    let k = 0
    for (let c = 0; c < TETHER_CORDS; c++) {
      for (let i = 0; i < this.segments; i++) {
        const v = c * CORD_VERTS + i * 2
        a[k++] = v; a[k++] = v + 1; a[k++] = v + 2; a[k++] = v + 1; a[k++] = v + 3; a[k++] = v + 2
      }
    }
    index.needsUpdate = true
    // Collapse any cord drawn with the other segment count until it is written again.
    for (let c = 0; c < TETHER_CORDS; c++) if (this.cordUsed[c]) this.hideCord(c)
    this.flush()
  }
}

/**
 * Linear colour for a glow of 0 (slack) to 1 (taut), into `out`. `taut` is the colour at full
 * tension: the owner's paint (paintGlow), or warm gold.
 */
export function tetherColor(glow: number, out: number[], taut: readonly number[] = TAUT_RGB): number[] {
  const g = Math.min(1, Math.max(0, glow))
  for (let i = 0; i < 3; i++) out[i] = SLACK_RGB[i] + (taut[i] - SLACK_RGB[i]) * g
  return out
}

/** Luminance of TAUT_RGB: a paint colour is scaled to glow as brightly as the gold did. */
const TAUT_LUMA = 0.2126 * TAUT_RGB[0] + 0.7152 * TAUT_RGB[1] + 0.0722 * TAUT_RGB[2]

/**
 * A vehicle's paint as a taut cord's light, into `out` (linear, HDR): the more colourful of
 * its body and accent, lifted to a light, saturated tone of the same hue and as bright as the
 * gold it replaces, so a dark or muted paint still reads as light. A paint with no real hue
 * (grey, white, black) keeps the gold. Call it when the paint changes, not every frame.
 */
export function paintGlow(body: string, accent: string, out: number[]): number[] {
  const valid = (hex: string) => /^#[0-9a-f]{6}$/i.test(hex)
  const a = valid(body) ? hexToOklab(body) : null, b = valid(accent) ? hexToOklab(accent) : null
  const ca = a ? Math.hypot(a[1], a[2]) : 0, cb = b ? Math.hypot(b[1], b[2]) : 0
  const lab = ca >= cb ? a : b, chroma = Math.max(ca, cb)
  if (!lab || chroma < 0.04) { for (let i = 0; i < 3; i++) out[i] = TAUT_RGB[i]; return out }
  // Same hue at a fixed light, colourful tone: OKLCH L 0.78, C 0.15, brought into gamut.
  const h = Math.atan2(lab[2], lab[1])
  const cosH = Math.cos(h), sinH = Math.sin(h)
  let C = 0.15, r = 0, g = 0, bl = 0
  for (let k = 0; k < 8; k++, C *= 0.8) {
    const L = 0.78, A = C * cosH, B = C * sinH
    const l0 = L + 0.3963377774 * A + 0.2158037573 * B, l = l0 * l0 * l0
    const m0 = L - 0.1055613458 * A - 0.0638541728 * B, m = m0 * m0 * m0
    const s0 = L - 0.0894841775 * A - 1.2914855480 * B, s = s0 * s0 * s0
    r = 4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s
    g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s
    bl = -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s
    if (r >= 0 && g >= 0 && bl >= 0) break
  }
  r = Math.max(0, r); g = Math.max(0, g); bl = Math.max(0, bl)
  const k = TAUT_LUMA / Math.max(1e-4, 0.2126 * r + 0.7152 * g + 0.0722 * bl)
  out[0] = r * k; out[1] = g * k; out[2] = bl * k
  return out
}

let motionQuery: MediaQueryList | null | undefined
/** True when the player asked for reduced motion: cords hold their beads and pulse still. */
export function reducedMotion(): boolean {
  if (motionQuery === undefined) motionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
  return motionQuery?.matches ?? false
}
