/**
 * The Cyber truck's body (issue 450), generated: a folded-steel shell of flat panels lofted
 * between a few stations along its length, a force-field canopy over a real cab, a covered
 * vault behind it, full-width light bars front and rear, and one corner assembly per entry of
 * the vehicle's wheel layout (standard oversized tyre, deeply-lugged Baja knobby tyre,
 * articulated triangular rubber-track pod with animated cleats + podRock, or 6x6 Leviathan).
 * No bitmap and no model file (AGENTS.md, generate it; PATTERN.md).
 *
 * Roles (skins/showroom.ts): the shell is `chrome` (brushed steel), the sills and wheel arches
 * `frame`, the belt line `accent` and the vault's cover `paint`, so a player's two colours both
 * show on a steel truck. The canopy is one closed mesh tagged `canopy`; the cab inside is `trim`.
 *
 * One level of detail for now, inside the pattern's LOD1 budget; authored far levels are owed
 * before it is accepted (PATTERN.md rule 4).
 */
import * as T from 'three/webgpu'
import type { BuggySkin } from '../skins/BuggySkin'
import { applyShowroom, setRole } from '../skins/showroom'
import { vehicleDecoration } from '../skins/decoration'
import { mergeStatic } from '../skins/mergeStatic'
import type { WheelSpec } from '../MiraBuggy'
import { JetPlume, createPlumeGeometry, shareable, type PlumeFittings, type PlumeShape, type PlumeWater, type ThrusterLook } from '../jetgen/JetPlume'
import { CYBER_CONFIG } from './params'
import { CYBER_SHAPE, levelRun, type CyberShape, type Station } from './shape'

/** Collects flat panels as unshared triangles, so every fold is a hard edge. */
class Panels {
  private readonly positions: number[] = []
  /** A quad a, b, c, d, wound so its normal faces outward (counter-clockwise seen from outside). */
  quad(a: T.Vector3Like, b: T.Vector3Like, c: T.Vector3Like, d: T.Vector3Like): void { this.tri(a, b, c); this.tri(a, c, d) }
  tri(a: T.Vector3Like, b: T.Vector3Like, c: T.Vector3Like): void { this.positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z) }
  /** An axis-aligned box from its centre and half sizes. */
  solidBox(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number): void {
    const p = (sx: number, sy: number, sz: number) => ({ x: cx + sx * hx, y: cy + sy * hy, z: cz + sz * hz })
    this.quad(p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1))
    this.quad(p(1, -1, -1), p(-1, -1, -1), p(-1, 1, -1), p(1, 1, -1))
    this.quad(p(1, -1, 1), p(1, -1, -1), p(1, 1, -1), p(1, 1, 1))
    this.quad(p(-1, -1, -1), p(-1, -1, 1), p(-1, 1, 1), p(-1, 1, -1))
    this.quad(p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1), p(-1, 1, -1))
    this.quad(p(-1, -1, -1), p(1, -1, -1), p(1, -1, 1), p(-1, -1, 1))
  }
  /** An extruded closed polygon in the YZ plane, extruded along X from -hx to +hx. */
  prismX(hx: number, pts: readonly (readonly [y: number, z: number])[]): void {
    const n = pts.length
    for (let i = 0; i < n; i++) {
      const [y0, z0] = pts[i], [y1, z1] = pts[(i + 1) % n]
      this.quad(at(-hx, y0, z0), at(hx, y0, z0), at(hx, y1, z1), at(-hx, y1, z1))
    }
    let cy = 0, cz = 0
    for (const [y, z] of pts) { cy += y; cz += z }
    cy /= n; cz /= n
    for (let i = 0; i < n; i++) {
      const [y0, z0] = pts[i], [y1, z1] = pts[(i + 1) % n]
      this.tri(at(hx, cy, cz), at(hx, y0, z0), at(hx, y1, z1))
      this.tri(at(-hx, cy, cz), at(-hx, y1, z1), at(-hx, y0, z0))
    }
  }
  get empty(): boolean { return this.positions.length === 0 }
  geometry(): T.BufferGeometry {
    const g = new T.BufferGeometry()
    g.setAttribute('position', new T.Float32BufferAttribute(this.positions, 3))
    g.computeVertexNormals()
    return g
  }
}
const at = (x: number, y: number, z: number) => ({ x, y, z })

/**
 * A closed prism lofted between stations: for each station a ring of points across the body
 * from the left to the right, joined to the next station's ring, with both ends and the
 * underside closed. `ring(station)` gives the left half's points from the bottom up; the right
 * half mirrors it.
 */
function loft(out: Panels, stations: readonly Station[], ring: (s: Station) => (readonly [number, number])[], floorY: (s: Station) => number): void {
  const full = (s: Station) => {
    const half = ring(s)
    return [...half.map(([x, y]) => at(-x, y, s.z)), ...half.slice().reverse().map(([x, y]) => at(x, y, s.z))]
  }
  for (let i = 0; i + 1 < stations.length; i++) {
    const a = full(stations[i]), b = full(stations[i + 1])
    for (let k = 0; k + 1 < a.length; k++) out.quad(a[k], b[k], b[k + 1], a[k + 1])
    const fa = floorY(stations[i]), fb = floorY(stations[i + 1])
    const la = a[0], ra = a[a.length - 1], lb = b[0], rb = b[b.length - 1]
    out.quad(at(la.x, fa, la.z), at(ra.x, fa, ra.z), at(rb.x, fb, rb.z), at(lb.x, fb, lb.z))
  }
  const cap = (s: Station, nose: boolean) => {
    const loop = full(s), floor = floorY(s)
    const centre = at(0, (floor + loop[Math.floor(loop.length / 2)].y) / 2, s.z)
    for (let k = 0; k + 1 < loop.length; k++) nose ? out.tri(centre, loop[k + 1], loop[k]) : out.tri(centre, loop[k], loop[k + 1])
    const l = loop[0], r = loop[loop.length - 1]
    nose ? out.tri(centre, l, r) : out.tri(centre, r, l)
  }
  cap(stations[0], true); cap(stations[stations.length - 1], false)
}

/**
 * Build a deeply-lugged knobby tyre as one unindexed BufferGeometry (base cylinder + 12 radial
 * staggered block lugs around the circumference). Keeps draw calls to 1 per tyre and fits cleanly
 * inside the LOD1 triangle budget.
 */
function knobbyTyreGeometry(radius: number, halfWidth: number): T.BufferGeometry {
  const out = new Panels()
  const segs = 16
  const baseR = radius * 0.91
  const lugR = radius * 1.02
  const ring: [number, number][] = []
  for (let i = 0; i < segs; i++) {
    const a = (i / segs) * Math.PI * 2
    ring.push([Math.sin(a) * baseR, Math.cos(a) * baseR])
  }
  out.prismX(halfWidth * 1.06, ring)
  // 12 deep off-road lugs alternating slightly left/right across the tread crown.
  const lugCount = 12
  const lugArc = (Math.PI * 2) / lugCount * 0.34
  for (let i = 0; i < lugCount; i++) {
    const a = (i / lugCount) * Math.PI * 2
    const a0 = a - lugArc, a1 = a + lugArc
    const xOff = (i % 2 === 0 ? -1 : 1) * halfWidth * 0.14
    const lx0 = -halfWidth * 0.88 + xOff, lx1 = halfWidth * 0.88 + xOff
    const p = (r: number, ang: number, x: number) => at(x, Math.sin(ang) * r, Math.cos(ang) * r)
    const b0L = p(baseR, a0, lx0), b0R = p(baseR, a0, lx1)
    const b1L = p(baseR, a1, lx0), b1R = p(baseR, a1, lx1)
    const t0L = p(lugR, a0, lx0), t0R = p(lugR, a0, lx1)
    const t1L = p(lugR, a1, lx0), t1R = p(lugR, a1, lx1)
    // Outer tread face + leading/trailing lug walls + side caps.
    out.quad(t0L, t0R, t1R, t1L)
    out.quad(b0L, b0R, t0R, t0L)
    out.quad(t1L, t1R, b1R, b1L)
    out.quad(b0L, t0L, t1L, b1L)
    out.quad(b1R, t1R, t0R, b0R)
  }
  return out.geometry()
}

/**
 * Triangular rubber-track pod perimeter points in the wheel's local YZ plane (nose at -Z).
 * The flat bottom run sits at y = -radius so the track rests squarely on the ground.
 */
interface TrackPodAnim {
  readonly rock: T.Group
  readonly sprocket: T.Object3D
  readonly cleats: readonly T.Object3D[]
  readonly path: readonly (readonly [y: number, z: number])[]
  readonly segLengths: readonly number[]
  readonly perimeter: number
}

function trackPerimeter(radius: number): readonly (readonly [y: number, z: number])[] {
  // Ordered counter-clockwise in (z, y) so advancing t moves the bottom run backward (+Z) under forward spin.
  return [
    [radius * 0.44, 0],                // top drive sprocket crest
    [-radius * 0.80, -radius * 0.96],  // front idler nose
    [-radius * 0.98, -radius * 0.78],  // front ground contact corner
    [-radius * 0.98, radius * 0.78],   // rear ground contact corner
    [-radius * 0.80, radius * 0.96],   // rear idler tail
  ]
}

function sampleTrackLoop(
  path: readonly (readonly [y: number, z: number])[],
  segLengths: readonly number[],
  perimeter: number,
  dist: number,
): { y: number; z: number; angle: number } {
  let d = ((dist % perimeter) + perimeter) % perimeter
  for (let i = 0; i < path.length; i++) {
    const len = segLengths[i]
    if (d <= len || i === path.length - 1) {
      const t = len > 1e-6 ? d / len : 0
      const [y0, z0] = path[i]
      const [y1, z1] = path[(i + 1) % path.length]
      return {
        y: y0 + (y1 - y0) * t,
        z: z0 + (z1 - z0) * t,
        angle: Math.atan2(y1 - y0, z1 - z0),
      }
    }
    d -= len
  }
  return { y: path[0][0], z: path[0][1], angle: 0 }
}

const TRACK_CLEAT_COUNT = 10

/**
 * Cold-gas thruster outlets on Cyber configs 0..2 (omitted on 6x6 Leviathan):
 * two rear nozzles under the diffuser + four under-sill vertical lift ports.
 * Reuses JetPlume's shared single thruster shader so zero new shaders compile,
 * inherits water draw ordering (attachWaterHalf), and emits underwater bubble
 * streams via submergedThrusters (thrusterOutlets.ts).
 */
const CYBER_THRUSTER_FITTINGS: PlumeFittings = {
  nozzles: [
    { x: -0.52, y: 0.72 - CYBER_SHAPE.ground, z: CYBER_SHAPE.stations[CYBER_SHAPE.stations.length - 1].z + 0.04, r: 0.13 },
    { x: 0.52, y: 0.72 - CYBER_SHAPE.ground, z: CYBER_SHAPE.stations[CYBER_SHAPE.stations.length - 1].z + 0.04, r: 0.13 },
  ],
  ports: [
    { x: -0.82, y: CYBER_SHAPE.sill[1] - CYBER_SHAPE.ground - 0.04, z: -1.45, r: 0.16 },
    { x: 0.82, y: CYBER_SHAPE.sill[1] - CYBER_SHAPE.ground - 0.04, z: -1.45, r: 0.16 },
    { x: -0.82, y: CYBER_SHAPE.sill[1] - CYBER_SHAPE.ground - 0.04, z: 1.45, r: 0.16 },
    { x: 0.82, y: CYBER_SHAPE.sill[1] - CYBER_SHAPE.ground - 0.04, z: 1.45, r: 0.16 },
  ],
}
const CYBER_THRUSTER_SHAPE: PlumeShape = { main: 9.5, port: 8.5, ports: 'cone' }
const CYBER_COLD_GAS_LOOK: ThrusterLook = {
  hue: 196, length: 1.1, brightness: 1.35, heat: 0.72,
  diamonds: 5.5, pinch: 0.38, sheath: 0.35, flicker: 1.4,
  portRings: 3.5, portSpeed: 0, portSolid: 1, portSharp: 9, portFade: 1.35, portPulse: 2.6, portJet: 1,
}
let sharedCyberPlumeGeo: T.BufferGeometry | undefined
function cyberPlumeGeometry(): T.BufferGeometry {
  if (!sharedCyberPlumeGeo) {
    sharedCyberPlumeGeo = createPlumeGeometry(CYBER_THRUSTER_FITTINGS, CYBER_THRUSTER_SHAPE)
    shareable.add(sharedCyberPlumeGeo)
  }
  return sharedCyberPlumeGeo
}

export class CyberSkin implements BuggySkin {
  readonly object = new T.Group()
  readonly ready: Promise<void>
  /** The light bars are the body's own faces. */
  readonly ownLamps = true
  private readonly steel = setRole(new T.MeshStandardMaterial({ color: 0xb9bec4, roughness: 0.34, metalness: 1, name: 'cyber-steel' }), 'chrome')
  private readonly frame = setRole(new T.MeshStandardMaterial({ color: 0x15181c, roughness: 0.8, metalness: 0.3, name: 'cyber-frame' }), 'frame')
  private readonly paint = setRole(new T.MeshStandardMaterial({ color: 0x7a1838, roughness: 0.45, metalness: 0.4, name: 'cyber-cover' }), 'paint')
  private readonly accent = setRole(new T.MeshStandardMaterial({ color: 0xe9a6e0, roughness: 0.4, metalness: 0.5, name: 'cyber-belt' }), 'accent')
  private readonly canopy = setRole(new T.MeshStandardMaterial({ color: 0x10161c, roughness: 0.1, metalness: 0.2, transparent: true, opacity: 0.5, name: 'cyber-canopy' }), 'canopy')
  private readonly trim = setRole(new T.MeshStandardMaterial({ color: 0x23272d, roughness: 0.85, metalness: 0.1, name: 'cyber-cab' }), 'trim')
  private readonly head = setRole(new T.MeshStandardMaterial({ color: 0xf2f6ff, emissive: 0xe8f4ff, emissiveIntensity: 1, roughness: 0.3, name: 'cyber-head' }), 'lamp')
  private readonly tail = setRole(new T.MeshStandardMaterial({ color: 0x3a0606, emissive: 0xff1605, emissiveIntensity: 1, roughness: 0.3, name: 'cyber-tail' }), 'lamp')
  private readonly tyre = setRole(new T.MeshStandardMaterial({ color: 0x0c0d0f, roughness: 0.95, metalness: 0, name: 'cyber-tyre' }), 'tyre')
  private readonly hubcap = setRole(new T.MeshStandardMaterial({ color: 0x8d949c, roughness: 0.4, metalness: 1, name: 'cyber-hub' }), 'chrome')
  /**
   * The light bars' glow. The shared vehicle material reads these colours by reference and only
   * wires a glow for a surface whose emissive intensity is not 0 when it is built, so the
   * intensity stays 1 and the brightness lives in the colour (setLights).
   */
  readonly headGlow = this.head.emissive
  readonly tailGlow = this.tail.emissive
  /** Every material the body is authored with, each tagged with its role for the shared vehicle materials. */
  readonly sources: readonly T.MeshStandardMaterial[] = [this.steel, this.frame, this.paint, this.accent, this.canopy, this.trim, this.head, this.tail, this.tyre, this.hubcap]
  readonly coveredExtraMeshes: T.Mesh[] = []
  private readonly body = new T.Group()
  private readonly wheels: T.Group[] = []
  private readonly spinners: T.Group[] = []
  private readonly trackPods: TrackPodAnim[] = []
  private readonly owned: T.BufferGeometry[] = []
  private readonly config: number
  private readonly wheelRadius: number
  private plume: JetPlume | null = null
  private lastThrustLevel = 0
  private lastThrustMode: 'off' | 'launch' | 'trim' = 'off'
  private detach?: () => void
  private lastHead: boolean | null = null
  private lastTail = -1

  constructor(private readonly layout: readonly WheelSpec[], shape: CyberShape = CYBER_SHAPE, config = 0) {
    this.config = config
    this.wheelRadius = shape.wheelRadius
    this.object.name = config === CYBER_CONFIG.leviathan ? 'cyber-leviathan' : 'cyber'
    this.build(shape)
    this.ready = Promise.resolve()
  }

  private add(panels: Panels, material: T.Material, name: string, shadow = true): void {
    if (panels.empty) return
    const geometry = panels.geometry()
    this.owned.push(geometry)
    const mesh = new T.Mesh(geometry, material)
    mesh.name = name; mesh.castShadow = mesh.receiveShadow = shadow
    this.body.add(mesh)
  }

  private build(shape: CyberShape): void {
    const { sill, stations, cab } = shape
    const [sx, sy] = sill
    const steel = new Panels(), frame = new Panels(), cover = new Panels(), belt = new Panels(), glass = new Panels(), cabin = new Panels(), head = new Panels(), tail = new Panels()

    // The tub: sill to belt, the whole length, closed on top at the belt so the cab and the
    // canopy above it are walled off from the hull's inside (PATTERN.md rule 5).
    loft(steel, stations, s => [[sx, s.sill ?? sy], [s.belt[0], s.belt[1]]], s => s.sill ?? sy)
    for (let i = 0; i + 1 < stations.length; i++) {
      const a = stations[i], b = stations[i + 1]
      steel.quad(at(-a.belt[0], a.belt[1], a.z), at(a.belt[0], a.belt[1], a.z), at(b.belt[0], b.belt[1], b.z), at(-b.belt[0], b.belt[1], b.z))
    }
    const upper = (from: number, to: number, out: Panels) => loft(out, stations.slice(from, to + 1), s => [[s.belt[0], s.belt[1]], [s.top[0], s.top[1]]], s => s.belt[1])
    upper(0, cab[0], steel)
    upper(cab[2], stations.length - 1, cover)
    upper(cab[0], cab[2], glass)

    // Sills: a dark band under the tub, and a belt line in the player's accent along each side.
    const z0 = stations[0].z, z1 = stations[stations.length - 1].z, mid = (z0 + z1) / 2, half = (z1 - z0) / 2
    const run = levelRun(shape)
    const maxBeltX = Math.max(...stations.map(s => s.belt[0]))
    const beltY = stations[cab[1]].belt[1]
    frame.solidBox(0, sy - 0.07, (run.from + run.to) / 2, sx - 0.02, 0.07, (run.to - run.from) / 2 - 0.05)
    for (const side of [-1, 1]) belt.solidBox(side * (maxBeltX + 0.005), beltY, mid + 0.2, 0.012, 0.022, half - 0.5)

    // Leviathan 6x6 heavy front bull-bar and armoured vault rails so the mega-chassis stands apart.
    if (this.config === CYBER_CONFIG.leviathan) {
      const nose = stations[0]
      frame.solidBox(0, nose.belt[1] - 0.14, nose.z - 0.10, nose.belt[0] * 0.82, 0.09, 0.08)
      const back = stations[cab[2]], rear = stations[stations.length - 1]
      for (const side of [-1, 1]) {
        frame.solidBox(side * (back.top[0] - 0.02), (back.top[1] + rear.top[1]) * 0.5 + 0.03, (back.z + rear.z) * 0.5, 0.05, 0.05, (rear.z - back.z) * 0.44)
      }
    }

    // Wheel arches: a heavy trapezoid over each wheel, standing a little proud of the side.
    const arch = shape.wheelRadius + 0.16
    for (const wheel of this.layout) {
      const z = -shape.hub.z * wheel.axle, x = wheel.side * (shape.hub.x + 0.02)
      const o = wheel.side * 0.09, top = sy + arch + 0.22
      const p = (dz: number, y: number, dx: number) => at(x + dx, y, z + dz)
      const a = p(-arch - 0.12, sy, o), b = p(-arch * 0.55, top, o), c = p(arch * 0.55, top, o), d = p(arch + 0.12, sy, o)
      const ai = p(-arch - 0.12, sy, -o), bi = p(-arch * 0.55, top, -o), ci = p(arch * 0.55, top, -o), di = p(arch + 0.12, sy, -o)
      const flip = wheel.side < 0
      const q = (k: T.Vector3Like, l: T.Vector3Like, m: T.Vector3Like, n: T.Vector3Like) => flip ? frame.quad(n, m, l, k) : frame.quad(k, l, m, n)
      q(a, ai, bi, b); q(b, bi, ci, c); q(c, ci, di, d)
      q(a, b, p(-arch * 0.5, top - 0.07, o), p(-arch - 0.02, sy, o)); q(c, d, p(arch + 0.02, sy, o), p(arch * 0.5, top - 0.07, o))
    }

    // Light bars across the full width: white ahead, red behind.
    const nose = stations[0], rear = stations[stations.length - 1]
    head.solidBox(0, nose.top[1] - 0.03, nose.z - 0.012, nose.top[0] - 0.02, 0.022, 0.014)
    tail.solidBox(0, rear.top[1] - 0.04, rear.z + 0.012, rear.top[0] - 0.03, 0.022, 0.014)

    // Cold-gas thruster housings on configs 0..2 (absent on 6x6 Leviathan).
    if (this.config !== CYBER_CONFIG.leviathan) {
      for (const side of [-1, 1]) {
        frame.solidBox(side * 0.52, 0.72, rear.z + 0.01, 0.14, 0.11, 0.06)
        frame.solidBox(side * 0.82, sy - 0.03, -1.45, 0.15, 0.05, 0.17)
        frame.solidBox(side * 0.82, sy - 0.03, 1.45, 0.15, 0.05, 0.17)
      }
    }

    // The cab: floor, a dash under the screen and a seat back, facing inward, well clear of the eye.
    const front = stations[cab[0]], back = stations[cab[2]]
    const floor = Math.max(front.belt[1], back.belt[1]) + 0.012
    const cabHalfW = front.belt[0] * 0.88
    cabin.solidBox(0, floor, (front.z + back.z) / 2, cabHalfW, 0.012, (back.z - front.z) / 2 - 0.05)
    cabin.solidBox(0, floor + 0.11, front.z + 0.3, cabHalfW * 0.85, 0.1, 0.16)
    cabin.solidBox(0, floor + 0.2, back.z - 0.16, cabHalfW * 0.68, 0.2, 0.07)

    this.add(steel, this.steel, 'cyber-shell'); this.add(frame, this.frame, 'cyber-arches'); this.add(cover, this.paint, 'cyber-vault')
    this.add(belt, this.accent, 'cyber-belt'); this.add(cabin, this.trim, 'cyber-cab'); this.add(head, this.head, 'cyber-head', false); this.add(tail, this.tail, 'cyber-tail', false)
    mergeStatic(this.body)
    const canopy = new T.Mesh(glass.geometry(), this.canopy)
    this.owned.push(canopy.geometry); canopy.name = 'cyber-canopy'
    this.body.add(canopy)
    this.body.position.y = -shape.ground
    this.object.add(this.body)

    if (this.config === CYBER_CONFIG.tracks) this.buildTrackPods(shape)
    else this.buildWheels(shape)

    this.setLights(false, false)
    this.detach = applyShowroom(this.object, vehicleDecoration)

    // Attach shared-shader cold-gas Mach-diamond plumes AFTER applyShowroom (plumes use their own TSL shader).
    if (this.config !== CYBER_CONFIG.leviathan) {
      const plume = new JetPlume(CYBER_THRUSTER_FITTINGS, cyberPlumeGeometry(), CYBER_THRUSTER_SHAPE)
      plume.mesh.name = 'cyber-cold-gas-plume'
      plume.setLook(CYBER_COLD_GAS_LOOK)
      plume.setLevels(0, 0, 0, 0, 0.6, 0.6)
      this.object.add(plume.mesh)
      this.plume = plume
      this.coveredExtraMeshes.push(plume.mesh, plume.beyond)
    }
  }

  private buildWheels(shape: CyberShape): void {
    const knobby = this.config === CYBER_CONFIG.knobby
    const tyre = knobby
      ? knobbyTyreGeometry(shape.wheelRadius, shape.tyreHalfWidth)
      : new T.CylinderGeometry(shape.wheelRadius, shape.wheelRadius, shape.tyreHalfWidth * 2, 20, 1).rotateZ(Math.PI / 2)
    const hub = new T.CylinderGeometry(shape.wheelRadius * (knobby ? 0.48 : 0.58), shape.wheelRadius * (knobby ? 0.48 : 0.58), shape.tyreHalfWidth * 2 + 0.025, 7, 1).rotateZ(Math.PI / 2)
    this.owned.push(tyre, hub)
    for (let i = 0; i < this.layout.length; i++) {
      const group = new T.Group(), spinner = new T.Group()
      const t = new T.Mesh(tyre, this.tyre), h = new T.Mesh(hub, this.hubcap)
      t.castShadow = h.castShadow = true
      spinner.add(t, h); group.add(spinner)
      group.name = `cyber-wheel-${i}`
      this.wheels.push(group); this.spinners.push(spinner); this.object.add(group)
    }
  }

  private buildTrackPods(shape: CyberShape): void {
    const r = shape.wheelRadius
    const hw = shape.tyreHalfWidth * 1.15
    const path = trackPerimeter(r)
    const segLengths: number[] = []
    let perimeter = 0
    for (let i = 0; i < path.length; i++) {
      const [y0, z0] = path[i], [y1, z1] = path[(i + 1) % path.length]
      const len = Math.hypot(y1 - y0, z1 - z0)
      segLengths.push(len)
      perimeter += len
    }
    // Outer triangular rubber belt body.
    const beltPanels = new Panels()
    beltPanels.prismX(hw, path)
    const beltGeo = beltPanels.geometry()
    // Inner recessed suspension frame + bogie bogie carrier.
    const framePanels = new Panels()
    framePanels.prismX(hw * 0.72, [
      [r * 0.25, 0],
      [-r * 0.72, -r * 0.75],
      [-r * 0.72, r * 0.75],
    ])
    const frameGeo = framePanels.geometry()
    // Upper steel drive sprocket.
    const sprocketGeo = new T.CylinderGeometry(r * 0.34, r * 0.34, hw * 2.15, 8, 1).rotateZ(Math.PI / 2)
    // Shared rubber tread cleat box animated continuously around the perimeter.
    const cleatGeo = new T.BoxGeometry(hw * 2.06, r * 0.09, r * 0.16)
    this.owned.push(beltGeo, frameGeo, sprocketGeo, cleatGeo)

    for (let i = 0; i < this.layout.length; i++) {
      const group = new T.Group()
      const rock = new T.Group()
      const belt = new T.Mesh(beltGeo, this.tyre)
      const carrier = new T.Mesh(frameGeo, this.frame)
      const sprocket = new T.Mesh(sprocketGeo, this.hubcap)
      sprocket.position.set(0, r * 0.14, 0)
      belt.castShadow = carrier.castShadow = sprocket.castShadow = true
      rock.add(belt, carrier, sprocket)
      const cleats: T.Mesh[] = []
      for (let c = 0; c < TRACK_CLEAT_COUNT; c++) {
        const cleat = new T.Mesh(cleatGeo, this.tyre)
        cleat.castShadow = false
        rock.add(cleat)
        cleats.push(cleat)
      }
      group.add(rock)
      group.name = `cyber-wheel-${i}`
      this.wheels.push(group)
      this.spinners.push(rock)
      this.trackPods.push({ rock, sprocket, cleats, path, segLengths, perimeter })
      this.object.add(group)
    }
    this.updateTrackCleats(0)
  }

  private updateTrackCleats(spinAngle: number): void {
    const travel = -spinAngle * this.wheelRadius
    for (const pod of this.trackPods) {
      pod.sprocket.rotation.x = spinAngle * 1.8
      const step = pod.perimeter / pod.cleats.length
      for (let c = 0; c < pod.cleats.length; c++) {
        const s = sampleTrackLoop(pod.path, pod.segLengths, pod.perimeter, travel + c * step)
        const cleat = pod.cleats[c]
        cleat.position.set(0, s.y, s.z)
        cleat.rotation.x = -s.angle
      }
    }
  }

  setWheel(index: number, localPosition: T.Vector3, steerAngle: number, spinAngle: number): void {
    const wheel = this.wheels[index]
    if (!wheel) return
    wheel.position.copy(localPosition)
    wheel.rotation.y = steerAngle
    const pod = this.trackPods[index]
    if (pod) {
      if (index === 0) this.updateTrackCleats(spinAngle)
    } else {
      this.spinners[index].rotation.x = spinAngle
    }
  }
  setPodRock(index: number, pitchAngle: number): void {
    const pod = this.trackPods[index]
    if (pod) pod.rock.rotation.x = pitchAngle
  }
  /** Radius and width as multiples of the standard wheel's (see BuggySkin.setTyreScale). */
  setTyreScale(radius: number, width: number): void {
    for (const spinner of this.spinners) spinner.scale.set(width, radius, radius)
  }
  /** A truck has no wings. */
  setWings(): void {}
  /** Drive cold-gas Mach-diamond plumes and underwater bubble outlets (thrusterOutlets.ts). */
  setThrusters(level: number, mode: 'off' | 'launch' | 'trim', steerX: number, steerY: number, dt: number, water?: PlumeWater): void {
    const plume = this.plume
    if (!plume) return
    const eased = this.lastThrustLevel + (level - this.lastThrustLevel) * Math.min(1, dt * (level > this.lastThrustLevel ? 22 : 12))
    this.lastThrustLevel = eased < 1e-3 && level === 0 ? 0 : eased
    this.lastThrustMode = this.lastThrustLevel > 0 ? mode : 'off'
    const active = this.lastThrustLevel
    if (active <= 0) {
      plume.setLevels(0, 0, 0, 0, 0.5, 0.5)
      plume.setVector(0, 0, 0)
    } else if (this.lastThrustMode === 'trim') {
      plume.setLevels(active * 1.1, active * 1.35, active * 0.55, active * 0.8, 0.85, 0.75)
      plume.setVector(-steerY * 0.25, -steerX * 0.25, 0)
    } else {
      plume.setLevels(active * 0.55, active * 0.85, active * 1.25, active * 1.5, 0.75, 0.95)
      plume.setVector(-steerY * 0.35, -steerX * 0.3, 0)
    }
    if (water && (active > 0 || dt > 0)) plume.setWater(water, dt)
  }
  /** Expose cold-gas plumes under cover so zero thruster pipelines compile on first E press. */
  drawCoveredParts(draw: () => void): void {
    const plume = this.plume
    if (!plume) { draw(); return }
    const prevLevel = this.lastThrustLevel
    const prevMode = this.lastThrustMode
    plume.setLevels(1, 1.2, 1.2, 1.4, 0.9, 0.95)
    try { draw() } finally {
      if (prevLevel <= 0) plume.setLevels(0, 0, 0, 0, 0.5, 0.5)
      else this.setThrusters(prevLevel, prevMode, 0, 0, 0)
    }
  }
  setColors(body: T.ColorRepresentation, accent: T.ColorRepresentation): void {
    this.paint.color.set(body); this.accent.color.set(accent)
  }
  setLights(braking: boolean, headlights = false): void {
    if (headlights !== this.lastHead) {
      this.lastHead = headlights
      this.head.emissive.set(0xe8f4ff).multiplyScalar(headlights ? 3 : 0.25)
    }
    const mode = braking ? 2 : headlights ? 1 : 0
    if (mode !== this.lastTail) {
      this.lastTail = mode
      this.tail.emissive.set(0xff1605).multiplyScalar(braking ? 1.5 : headlights ? 0.6 : 0.12)
    }
  }
  triangles(): number {
    let n = 0
    this.object.traverse(o => {
      if (o instanceof T.Mesh && o !== this.plume?.mesh && o !== this.plume?.beyond) {
        const g = o.geometry as T.BufferGeometry
        n += (g.index ? g.index.count : g.getAttribute('position').count) / 3
      }
    })
    return n
  }
  dispose(): void {
    this.plume?.dispose()
    this.plume = null
    this.detach?.(); this.detach = undefined
    this.object.removeFromParent()
    for (const geometry of this.owned) geometry.dispose()
    this.object.traverse(o => { if (o instanceof T.Mesh) (o.geometry as T.BufferGeometry).dispose() })
    for (const m of this.sources) m.dispose()
  }
}
