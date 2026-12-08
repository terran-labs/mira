/**
 * Photorealistic procedural Cyber exoskeleton (issue 450):
 *   - Brushed stainless-steel multi-plane origami panels with recessed door/hood/bed shut lines
 *   - Real carved-out trapezoidal wheel wells with deep recessed matte-charcoal inner liners
 *   - Flush integrated arch trim (Standard) or sculpted widebody Baja flares / widened high-clearance
 *     track arches / seamless 6x6 twin tandem carved arches (zero floating boxes)
 *   - Recessed full-width front white LED lightblade, sculpted lower bumper with recessed fog lamps,
 *     air intake & recovery hooks; slatted ribbed tonneau vault cover; full-width crimson rear LED bar
 *   - Flush recessed cold-gas thruster bells in rear diffuser & under-sill rockers (configs 0..2)
 *   - Lathe-profiled 35"/44" tyres on 7-spoke aero wheels (Standard/Leviathan), sculpted Baja knobby
 *     tyres on beadlock rims (Baja Knobby), and mechanical A-frame rubber-track pods (Tracks)
 *   - Discrete LOD0 / LOD1 / LOD2 registered with registerVehicleDetail (zero DynamicDrawUsage, zero bitmaps)
 */
import * as T from 'three/webgpu'
import type { BuggySkin } from '../skins/BuggySkin'
import { applyShowroom, markReducedShowroomDetail, setRole } from '../skins/showroom'
import { vehicleDecoration } from '../skins/decoration'
import { detailLevel, mergeStatic, registerVehicleDetail } from '../skins/mergeStatic'
import type { WheelSpec } from '../MiraBuggy'
import { JetPlume, createPlumeGeometry, shareable, type PlumeFittings, type PlumeShape, type PlumeWater, type ThrusterLook } from '../jetgen/JetPlume'
import { CYBER_CONFIG } from './params'
import { CYBER_SHAPE, levelRun, type CyberShape, type Station } from './shape'
import { buildAeroWheel, buildBajaWheel, buildTrackPod, sampleTrackLoop, type BuiltWheelCorner } from './cyberWheels'

/** Collects flat panels as unshared triangles, so every stamped steel fold is a crisp edge. */
class Panels {
  private readonly positions: number[] = []
  quad(a: T.Vector3Like, b: T.Vector3Like, c: T.Vector3Like, d: T.Vector3Like): void { this.tri(a, b, c); this.tri(a, c, d) }
  tri(a: T.Vector3Like, b: T.Vector3Like, c: T.Vector3Like): void { this.positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z) }
  /** Emit a quad with automatic side-aware winding so side=+1 and side=-1 always face outward. */
  sideQuad(side: number, a: T.Vector3Like, b: T.Vector3Like, c: T.Vector3Like, d: T.Vector3Like): void {
    if (side > 0) this.quad(a, b, c, d)
    else this.quad(d, c, b, a)
  }
  sideTri(side: number, a: T.Vector3Like, b: T.Vector3Like, c: T.Vector3Like): void {
    if (side > 0) this.tri(a, b, c)
    else this.tri(c, b, a)
  }
  /** Clean closed box (all 6 faces with outward normals). */
  box(cx: number, cy: number, cz: number, hx: number, hy: number, hz: number): void {
    const p = (sx: number, sy: number, sz: number) => ({ x: cx + sx * hx, y: cy + sy * hy, z: cz + sz * hz })
    this.quad(p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1))
    this.quad(p(1, -1, -1), p(-1, -1, -1), p(-1, 1, -1), p(1, 1, -1))
    this.quad(p(1, -1, 1), p(1, -1, -1), p(1, 1, -1), p(1, 1, 1))
    this.quad(p(-1, -1, -1), p(-1, -1, 1), p(-1, 1, 1), p(-1, 1, -1))
    this.quad(p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1), p(-1, 1, -1))
    this.quad(p(-1, -1, -1), p(1, -1, -1), p(1, -1, 1), p(-1, -1, 1))
  }
  /** Octagonal tube segment from point A to point B (for Baja pre-runner bull bar & exhaust collars). */
  tube(a: T.Vector3Like, b: T.Vector3Like, r: number, segs = 8): void {
    const dx = b.x - a.x, dy = b.y - a.y, dz = b.z - a.z
    const len = Math.hypot(dx, dy, dz)
    if (len < 1e-5) return
    const ux = dx / len, uy = dy / len, uz = dz / len
    const refX = Math.abs(uy) < 0.9 ? 0 : 1, refY = Math.abs(uy) < 0.9 ? 1 : 0, refZ = 0
    let bx = uy * refZ - uz * refY, by = uz * refX - ux * refZ, bz = ux * refY - uy * refX
    const bl = Math.hypot(bx, by, bz) || 1
    bx /= bl; by /= bl; bz /= bl
    const cx = by * uz - bz * uy, cy = bz * ux - bx * uz, cz = bx * uy - by * ux
    const ring = (p: T.Vector3Like) => {
      const pts: T.Vector3Like[] = []
      for (let i = 0; i < segs; i++) {
        const ang = (i / segs) * Math.PI * 2, cs = Math.cos(ang) * r, sn = Math.sin(ang) * r
        pts.push({ x: p.x + bx * cs + cx * sn, y: p.y + by * cs + cy * sn, z: p.z + bz * cs + cz * sn })
      }
      return pts
    }
    const ra = ring(a), rb = ring(b)
    for (let i = 0; i < segs; i++) {
      const j = (i + 1) % segs
      this.quad(ra[i], ra[j], rb[j], rb[i])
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

interface SampledStation {
  readonly z: number
  readonly sillX: number
  readonly sillY: number
  readonly beltX: number
  readonly beltY: number
  readonly topX: number
  readonly topY: number
}

function sampleShape(shape: CyberShape, z: number): SampledStation {
  const st = shape.stations
  const [sx, sy] = shape.sill
  const make = (s: Station): SampledStation => ({
    z: s.z, sillX: sx, sillY: s.sill ?? sy,
    beltX: s.belt[0], beltY: s.belt[1], topX: s.top[0], topY: s.top[1],
  })
  if (z <= st[0].z) return make(st[0])
  if (z >= st[st.length - 1].z) return make(st[st.length - 1])
  for (let i = 0; i + 1 < st.length; i++) {
    const a = st[i], b = st[i + 1]
    if (z <= b.z) {
      const t = (z - a.z) / Math.max(1e-6, b.z - a.z)
      const sa = a.sill ?? sy, sb = b.sill ?? sy
      return {
        z,
        sillX: sx,
        sillY: sa + (sb - sa) * t,
        beltX: a.belt[0] + (b.belt[0] - a.belt[0]) * t,
        beltY: a.belt[1] + (b.belt[1] - a.belt[1]) * t,
        topX: a.top[0] + (b.top[0] - a.top[0]) * t,
        topY: a.top[1] + (b.top[1] - a.top[1]) * t,
      }
    }
  }
  return make(st[st.length - 1])
}

/** X coordinate on the angled lower stainless body side at height y between sill and belt. */
function sideXAtY(s: SampledStation, y: number): number {
  const span = Math.max(1e-4, s.beltY - s.sillY)
  const t = Math.max(0, Math.min(1, (y - s.sillY) / span))
  return s.sillX + (s.beltX - s.sillX) * t
}

interface ArchSpec {
  readonly z: number
  readonly halfBase: number
  readonly halfTop: number
  readonly topY: number
  readonly flareOut: number
  readonly claddingW: number
  readonly innerX: number
}

function archSpecsFor(shape: CyberShape, layout: readonly WheelSpec[], config: number): ArchSpec[] {
  const axles = [...new Set(layout.map(w => -shape.hub.z * w.axle))].sort((a, b) => a - b)
  const isBaja = config === CYBER_CONFIG.knobby
  const isTracks = config === CYBER_CONFIG.tracks
  const isLevi = config === CYBER_CONFIG.leviathan
  const baseHalf = isLevi ? 0.64 : isTracks ? 0.72 : isBaja ? 0.67 : 0.54
  const topHalf = isLevi ? 0.40 : isTracks ? 0.48 : isBaja ? 0.43 : 0.34
  const topY = isLevi ? 1.16 : isTracks ? 1.00 : isBaja ? 1.00 : 0.96
  const flareOut = isLevi ? 0.11 : isTracks ? 0.15 : isBaja ? 0.18 : 0.022
  const claddingW = isLevi ? 0.085 : isTracks ? 0.08 : isBaja ? 0.095 : 0.055
  const innerX = Math.max(0.52, shape.hub.x - shape.tyreHalfWidth - (isBaja || isTracks ? 0.08 : 0.12))

  // Ensure tandem arches on 6x6 keep a clean stainless bridge between adjacent cutouts.
  return axles.map((z, idx) => {
    let hb = baseHalf
    if (idx > 0) hb = Math.min(hb, (z - axles[idx - 1]) * 0.44)
    if (idx + 1 < axles.length) hb = Math.min(hb, (axles[idx + 1] - z) * 0.44)
    const ht = Math.min(topHalf, hb * 0.68)
    return { z, halfBase: hb, halfTop: ht, topY, flareOut, claddingW, innerX }
  })
}

/**
 * Cold-gas thruster outlets on Cyber configs 0..2 (omitted on 6x6 Leviathan):
 * two recessed rear diffuser bells + four flush under-sill vertical lift ports.
 */
const CYBER_THRUSTER_FITTINGS: PlumeFittings = {
  nozzles: [
    { x: -0.54, y: 0.58 - CYBER_SHAPE.ground, z: CYBER_SHAPE.stations[CYBER_SHAPE.stations.length - 1].z + 0.02, r: 0.11 },
    { x: 0.54, y: 0.58 - CYBER_SHAPE.ground, z: CYBER_SHAPE.stations[CYBER_SHAPE.stations.length - 1].z + 0.02, r: 0.11 },
  ],
  ports: [
    { x: -0.74, y: CYBER_SHAPE.sill[1] - CYBER_SHAPE.ground - 0.02, z: -0.95, r: 0.14 },
    { x: 0.74, y: CYBER_SHAPE.sill[1] - CYBER_SHAPE.ground - 0.02, z: -0.95, r: 0.14 },
    { x: -0.74, y: CYBER_SHAPE.sill[1] - CYBER_SHAPE.ground - 0.02, z: 0.95, r: 0.14 },
    { x: 0.74, y: CYBER_SHAPE.sill[1] - CYBER_SHAPE.ground - 0.02, z: 0.95, r: 0.14 },
  ],
}
const CYBER_THRUSTER_SHAPE: PlumeShape = { main: 9.2, port: 8.2, ports: 'cone' }
const CYBER_COLD_GAS_LOOK: ThrusterLook = {
  hue: 196, length: 1.05, brightness: 1.35, heat: 0.72,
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

/** Build a simplified closed origami wedge hull for LOD1 / LOD2 distance models. */
function buildDistanceBody(
  shape: CyberShape,
  layout: readonly WheelSpec[],
  far: boolean,
  steelMat: T.MeshStandardMaterial,
  frameMat: T.MeshStandardMaterial,
  glassMat: T.MeshStandardMaterial,
  headMat: T.MeshStandardMaterial,
  tailMat: T.MeshStandardMaterial,
  tyreMat: T.MeshStandardMaterial,
): { group: T.Group; owned: T.BufferGeometry[] } {
  const group = new T.Group()
  group.name = far ? 'cyber-lod2' : 'cyber-lod1'
  const owned: T.BufferGeometry[] = []
  const steel = new Panels(), frame = new Panels(), glass = new Panels(), head = new Panels(), tail = new Panels()
  const { sill, stations, cab } = shape
  const [sx, sy] = sill
  const loftClosed = (out: Panels, sts: readonly Station[], ring: (s: Station) => [number, number][], floorY: (s: Station) => number) => {
    const full = (s: Station) => {
      const half = ring(s)
      return [...half.map(([x, y]) => at(-x, y, s.z)), ...half.slice().reverse().map(([x, y]) => at(x, y, s.z))]
    }
    for (let i = 0; i + 1 < sts.length; i++) {
      const a = full(sts[i]), b = full(sts[i + 1])
      for (let k = 0; k + 1 < a.length; k++) out.quad(a[k], b[k], b[k + 1], a[k + 1])
      const fa = floorY(sts[i]), fb = floorY(sts[i + 1])
      out.quad(at(a[0].x, fa, a[0].z), at(a[a.length - 1].x, fa, a[a.length - 1].z), at(b[b.length - 1].x, fb, b[b.length - 1].z), at(b[0].x, fb, b[0].z))
    }
    const cap = (s: Station, nose: boolean) => {
      const loop = full(s), f = floorY(s)
      const c = at(0, (f + loop[Math.floor(loop.length / 2)].y) * 0.5, s.z)
      for (let k = 0; k + 1 < loop.length; k++) nose ? out.tri(c, loop[k + 1], loop[k]) : out.tri(c, loop[k], loop[k + 1])
      nose ? out.tri(c, loop[0], loop[loop.length - 1]) : out.tri(c, loop[loop.length - 1], loop[0])
    }
    cap(sts[0], true); cap(sts[sts.length - 1], false)
  }
  loftClosed(steel, stations, s => [[sx, s.sill ?? sy], [s.belt[0], s.belt[1]]], s => s.sill ?? sy)
  loftClosed(steel, stations.slice(0, cab[0] + 1), s => [[s.belt[0], s.belt[1]], [s.top[0], s.top[1]]], s => s.belt[1])
  loftClosed(glass, stations.slice(cab[0], cab[2] + 1), s => [[s.belt[0], s.belt[1]], [s.top[0], s.top[1]]], s => s.belt[1])
  loftClosed(frame, stations.slice(cab[2]), s => [[s.belt[0], s.belt[1]], [s.top[0], s.top[1]]], s => s.belt[1])
  const nose = stations[0], rear = stations[stations.length - 1]
  head.box(0, nose.top[1] - 0.02, nose.z - 0.01, nose.top[0] * 0.96, 0.022, 0.014)
  tail.box(0, rear.top[1] - 0.03, rear.z + 0.01, rear.top[0] * 0.96, 0.022, 0.014)
  const addP = (p: Panels, m: T.Material, shadow: boolean) => {
    if (p.empty) return
    const g = p.geometry(); owned.push(g)
    const mesh = new T.Mesh(g, m); mesh.castShadow = mesh.receiveShadow = shadow
    group.add(mesh)
  }
  addP(steel, steelMat, !far); addP(frame, frameMat, !far); addP(glass, glassMat, false); addP(head, headMat, false); addP(tail, tailMat, false)
  if (far) {
    for (const w of layout) {
      const wg = new T.CylinderGeometry(shape.wheelRadius, shape.wheelRadius, shape.tyreHalfWidth * 2, 8)
      wg.rotateZ(Math.PI / 2)
      wg.translate(w.side * shape.hub.x, shape.wheelRadius, -shape.hub.z * w.axle)
      owned.push(wg)
      group.add(new T.Mesh(wg, tyreMat))
    }
  }
  mergeStatic(group, true)
  group.position.y = -shape.ground
  markReducedShowroomDetail(group)
  return { group, owned }
}

export class CyberSkin implements BuggySkin {
  readonly object = new T.Group()
  readonly ready: Promise<void>
  readonly ownLamps = true

  // Brushed 30X cold-rolled stainless steel exoskeleton + automotive charcoal cladding + dark satin alloy.
  private readonly steel = setRole(new T.MeshStandardMaterial({ color: 0xc8ced4, roughness: 0.28, metalness: 0.94, name: 'cyber-steel' }), 'chrome')
  private readonly frame = setRole(new T.MeshStandardMaterial({ color: 0x16191e, roughness: 0.78, metalness: 0.22, name: 'cyber-cladding' }), 'frame')
  private readonly darkAlloy = setRole(new T.MeshStandardMaterial({ color: 0x262b32, roughness: 0.42, metalness: 0.72, name: 'cyber-alloy' }), 'frame')
  private readonly paint = setRole(new T.MeshStandardMaterial({ color: 0x3b444f, roughness: 0.42, metalness: 0.55, name: 'cyber-vault-trim' }), 'paint')
  private readonly accent = setRole(new T.MeshStandardMaterial({ color: 0x49e6ff, roughness: 0.35, metalness: 0.55, name: 'cyber-accent' }), 'accent')
  private readonly canopy = setRole(new T.MeshStandardMaterial({ color: 0x0b1016, roughness: 0.08, metalness: 0.25, transparent: true, opacity: 0.62, name: 'cyber-glass' }), 'canopy')
  private readonly trim = setRole(new T.MeshStandardMaterial({ color: 0x1d2127, roughness: 0.86, metalness: 0.08, name: 'cyber-interior' }), 'trim')
  private readonly head = setRole(new T.MeshStandardMaterial({ color: 0xf4f8ff, emissive: 0xeef6ff, emissiveIntensity: 1, roughness: 0.25, name: 'cyber-headlight' }), 'lamp')
  private readonly tail = setRole(new T.MeshStandardMaterial({ color: 0x3e0505, emissive: 0xff1608, emissiveIntensity: 1, roughness: 0.28, name: 'cyber-taillight' }), 'lamp')
  private readonly tyre = setRole(new T.MeshStandardMaterial({ color: 0x121417, roughness: 0.92, metalness: 0, name: 'cyber-tyre' }), 'tyre')
  private readonly track = setRole(new T.MeshStandardMaterial({ color: 0x13161a, roughness: 0.9, metalness: 0, name: 'cyber-track' }), 'track')

  readonly headGlow = this.head.emissive
  readonly tailGlow = this.tail.emissive
  readonly sources: readonly T.MeshStandardMaterial[] = [
    this.steel, this.frame, this.darkAlloy, this.paint, this.accent,
    this.canopy, this.trim, this.head, this.tail, this.tyre, this.track,
  ]
  readonly coveredExtraMeshes: T.Mesh[] = []

  private readonly body = new T.Group()
  private lod1!: T.Group
  private lod2!: T.Group
  private readonly wheelsGroup = new T.Group()
  private readonly wheels: T.Group[] = []
  private readonly spinners: T.Group[] = []
  private readonly trackAnims: NonNullable<BuiltWheelCorner['trackAnim']>[] = []
  private readonly cleatDummy = new T.Object3D()
  private readonly owned: T.BufferGeometry[] = []
  private readonly config: number
  private readonly wheelRadius: number
  private plume: JetPlume | null = null
  private lastThrustLevel = 0
  private lastThrustMode: 'off' | 'launch' | 'trim' = 'off'
  private detach?: () => void
  private detachDetail: () => void = () => {}
  private detail: 0 | 1 | 2 = 0
  private lastHead: boolean | null = null
  private lastTail = -1

  constructor(private readonly layout: readonly WheelSpec[], shape: CyberShape = CYBER_SHAPE, config = 0) {
    this.config = config
    this.wheelRadius = shape.wheelRadius
    this.track.userData.trackWidth = shape.tyreHalfWidth * 2.48
    this.object.name = config === CYBER_CONFIG.leviathan ? 'cyber-leviathan' : 'cyber'
    this.build(shape)
    this.ready = Promise.resolve()
  }

  private add(panels: Panels, material: T.Material, name: string, shadow = true): void {
    if (panels.empty) return
    const geometry = panels.geometry()
    this.owned.push(geometry)
    const mesh = new T.Mesh(geometry, material)
    mesh.name = name
    mesh.castShadow = mesh.receiveShadow = shadow
    this.body.add(mesh)
  }

  private build(shape: CyberShape): void {
    const { sill, stations, cab } = shape
    const [sx, sy] = sill
    const arches = archSpecsFor(shape, this.layout, this.config)
    const isBaja = this.config === CYBER_CONFIG.knobby
    const isLevi = this.config === CYBER_CONFIG.leviathan

    const steel = new Panels()
    const frame = new Panels()
    const alloy = new Panels()
    const vault = new Panels()
    const accent = new Panels()
    const glass = new Panels()
    const cabin = new Panels()
    const head = new Panels()
    const tail = new Panels()

    // -------------------------------------------------------------------------
    // 1. CARVED LOWER EXOSKELETON SIDES + REAL TRAPEZOIDAL WHEEL WELLS & FLARES
    // -------------------------------------------------------------------------
    const zMin = stations[0].z
    const zMax = stations[stations.length - 1].z

    for (const side of [-1, 1] as const) {
      // Build continuous outer stainless side skin partitioned cleanly around each carved arch.
      const emitSolidBay = (zA: number, zB: number) => {
        if (zB - zA < 1e-4) return
        const cuts = [zA]
        for (const s of stations) if (s.z > zA + 1e-4 && s.z < zB - 1e-4) cuts.push(s.z)
        cuts.push(zB)
        for (let i = 0; i + 1 < cuts.length; i++) {
          const sa = sampleShape(shape, cuts[i])
          const sb = sampleShape(shape, cuts[i + 1])
          const aBot = at(side * sa.sillX, sa.sillY, sa.z)
          const bBot = at(side * sb.sillX, sb.sillY, sb.z)
          const aTop = at(side * sa.beltX, sa.beltY, sa.z)
          const bTop = at(side * sb.beltX, sb.beltY, sb.z)
          steel.sideQuad(side, aBot, bBot, bTop, aTop)
        }
      }

      let cursor = zMin
      for (const arch of arches) {
        const z0 = Math.max(zMin + 0.04, arch.z - arch.halfBase)
        const z3 = Math.min(zMax - 0.04, arch.z + arch.halfBase)
        const z1 = arch.z - arch.halfTop
        const z2 = arch.z + arch.halfTop
        emitSolidBay(cursor, z0)

        const s0 = sampleShape(shape, z0)
        const s1 = sampleShape(shape, z1)
        const s2 = sampleShape(shape, z2)
        const s3 = sampleShape(shape, z3)
        const yTop1 = Math.min(arch.topY, s1.beltY - 0.035)
        const yTop2 = Math.min(arch.topY, s2.beltY - 0.035)

        // Exact cutout corner points on the outer stainless plane.
        const p0 = at(side * s0.sillX, s0.sillY, z0)
        const p1 = at(side * sideXAtY(s1, yTop1), yTop1, z1)
        const p2 = at(side * sideXAtY(s2, yTop2), yTop2, z2)
        const p3 = at(side * s3.sillX, s3.sillY, z3)
        const b0 = at(side * s0.beltX, s0.beltY, z0)
        const b1 = at(side * s1.beltX, s1.beltY, z1)
        const b2 = at(side * s2.beltX, s2.beltY, z2)
        const b3 = at(side * s3.beltX, s3.beltY, z3)

        // Stainless fender panels surrounding the open trapezoidal cutout (NO steel across the opening!).
        steel.sideQuad(side, p0, p1, b1, b0)
        steel.sideQuad(side, p1, p2, b2, b1)
        steel.sideQuad(side, p2, p3, b3, b2)

        // Deep recessed matte-charcoal inner wheel-well tub (lined walls + arched roof).
        const ix = side * arch.innerX
        const q0 = at(ix, s0.sillY, z0)
        const q1 = at(ix, yTop1, z1)
        const q2 = at(ix, yTop2, z2)
        const q3 = at(ix, s3.sillY, z3)
        // Inner vertical back wall facing outward toward the tyre.
        frame.sideQuad(side, q0, q3, q2, q1)
        // Front inner mudguard wall, wheel-well ceiling, rear inner mudguard wall.
        frame.sideQuad(side, p0, q0, q1, p1)
        frame.sideQuad(side, p1, q1, q2, p2)
        frame.sideQuad(side, p2, q2, q3, p3)

        // Integrated sculpted matte-charcoal wheel-arch cladding / widebody flare welded seamlessly onto body.
        const cw = arch.claddingW
        const fo = arch.flareOut
        const f0 = at(side * (s0.sillX + fo), s0.sillY, z0)
        const f1 = at(side * (sideXAtY(s1, yTop1) + fo), yTop1, z1)
        const f2 = at(side * (sideXAtY(s2, yTop2) + fo), yTop2, z2)
        const f3 = at(side * (s3.sillX + fo), s3.sillY, z3)

        const z0o = Math.max(zMin + 0.01, z0 - cw)
        const z3o = Math.min(zMax - 0.01, z3 + cw)
        const z1o = z1 - cw * 0.72
        const z2o = z2 + cw * 0.72
        const s0o = sampleShape(shape, z0o), s1o = sampleShape(shape, z1o)
        const s2o = sampleShape(shape, z2o), s3o = sampleShape(shape, z3o)
        const y1o = Math.min(s1o.beltY - 0.008, yTop1 + cw * 0.85)
        const y2o = Math.min(s2o.beltY - 0.008, yTop2 + cw * 0.85)

        // Outer flare weld seam sitting flush against the stainless fender shoulder.
        const w0 = at(side * (s0o.sillX + 0.004), s0o.sillY, z0o)
        const w1 = at(side * (sideXAtY(s1o, y1o) + 0.004), y1o, z1o)
        const w2 = at(side * (sideXAtY(s2o, y2o) + 0.004), y2o, z2o)
        const w3 = at(side * (s3o.sillX + 0.004), s3o.sillY, z3o)

        // Outer beveled widebody flare top/side faces (w -> f).
        frame.sideQuad(side, w0, f0, f1, w1)
        frame.sideQuad(side, w1, f1, f2, w2)
        frame.sideQuad(side, w2, f2, f3, w3)
        // Underside return lip from flare edge straight into the carved wheel well (f -> p).
        frame.sideQuad(side, f0, p0, p1, f1)
        frame.sideQuad(side, f1, p1, p2, f2)
        frame.sideQuad(side, f2, p2, p3, f3)
        // Clean front & rear bottom flare end-caps.
        frame.sideTri(side, w0, p0, f0)
        frame.sideTri(side, w3, f3, p3)

        cursor = z3
      }
      emitSolidBay(cursor, zMax)

      // Matte-charcoal sculpted lower rocker sill trim running cleanly between front & first rear arch.
      if (arches.length >= 2) {
        const rz0 = arches[0].z + arches[0].halfBase + arches[0].claddingW * 0.6
        const rz1 = arches[1].z - arches[1].halfBase - arches[1].claddingW * 0.6
        if (rz1 > rz0 + 0.2) {
          const sa = sampleShape(shape, rz0), sb = sampleShape(shape, rz1)
          const rH = 0.095, rOut = 0.020
          const a0 = at(side * (sa.sillX + rOut), sa.sillY - 0.02, rz0)
          const b0 = at(side * (sb.sillX + rOut), sb.sillY - 0.02, rz1)
          const a1 = at(side * (sideXAtY(sa, sa.sillY + rH) + rOut), sa.sillY + rH, rz0)
          const b1 = at(side * (sideXAtY(sb, sb.sillY + rH) + rOut), sb.sillY + rH, rz1)
          const a2 = at(side * sideXAtY(sa, sa.sillY + rH + 0.02), sa.sillY + rH + 0.02, rz0)
          const b2 = at(side * sideXAtY(sb, sb.sillY + rH + 0.02), sb.sillY + rH + 0.02, rz1)
          const aIn = at(side * (sa.sillX - 0.08), sa.sillY - 0.02, rz0)
          const bIn = at(side * (sb.sillX - 0.08), sb.sillY - 0.02, rz1)
          frame.sideQuad(side, a0, b0, b1, a1)
          frame.sideQuad(side, a1, b1, b2, a2)
          frame.sideQuad(side, aIn, bIn, b0, a0)
        }
      }

      // Crisp automotive door / hood / cab-bed panel shut lines along the brushed stainless flank.
      const shutZs = [stations[cab[0]].z + 0.02, stations[cab[1]].z + 0.36, stations[cab[2]].z]
      for (const sz of shutZs) {
        const ss = sampleShape(shape, sz)
        const s0x = side * (ss.sillX + 0.005), b0x = side * (ss.beltX + 0.005)
        frame.sideQuad(side, at(s0x, ss.sillY + 0.11, sz - 0.006), at(s0x, ss.sillY + 0.11, sz + 0.006), at(b0x, ss.beltY - 0.004, sz + 0.006), at(b0x, ss.beltY - 0.004, sz - 0.006))
      }

      // Razor-thin precision accent beltline reveal tucked cleanly along the stainless shoulder crease.
      const beltZ0 = stations[1].z, beltZ1 = stations[stations.length - 2].z
      const bs0 = sampleShape(shape, beltZ0), bs1 = sampleShape(shape, beltZ1)
      accent.sideQuad(
        side,
        at(side * (bs0.beltX + 0.004), bs0.beltY - 0.012, beltZ0),
        at(side * (bs1.beltX + 0.004), bs1.beltY - 0.012, beltZ1),
        at(side * (bs1.beltX + 0.004), bs1.beltY + 0.004, beltZ1),
        at(side * (bs0.beltX + 0.004), bs0.beltY + 0.004, beltZ0),
      )
    }

    // -------------------------------------------------------------------------
    // 2. UNDERBODY ARMORED SKID PAN (narrows cleanly through wheel wells!)
    // -------------------------------------------------------------------------
    const innerSpanX = arches[0]?.innerX ?? sx * 0.7
    for (let i = 0; i + 1 < stations.length; i++) {
      const a = sampleShape(shape, stations[i].z)
      const b = sampleShape(shape, stations[i + 1].z)
      // Bottom floor plate across the central battery tub (never intrudes into wheel wells).
      frame.quad(at(-innerSpanX, a.sillY, a.z), at(innerSpanX, a.sillY, a.z), at(innerSpanX, b.sillY, b.z), at(-innerSpanX, b.sillY, b.z))
      // Closed interior sub-floor deck at the beltline so the cabin stays watertight from beneath.
      frame.quad(at(-a.beltX + 0.04, a.beltY - 0.02, a.z), at(a.beltX - 0.04, a.beltY - 0.02, a.z), at(b.beltX - 0.04, b.beltY - 0.02, b.z), at(-b.beltX + 0.04, b.beltY - 0.02, b.z))
    }

    // -------------------------------------------------------------------------
    // 3. UPPER ORIGAMI HOOD, TRIANGULAR SAIL PILLARS, SLATTED VAULT & GLASS CAB
    // -------------------------------------------------------------------------
    // Front hood + beveled fender shoulders (stations 0 .. cab[0]).
    for (let i = 0; i < cab[0]; i++) {
      const a = stations[i], b = stations[i + 1]
      // Flat raked brushed-stainless hood top.
      steel.quad(at(-a.top[0], a.top[1], a.z), at(-b.top[0], b.top[1], b.z), at(b.top[0], b.top[1], b.z), at(a.top[0], a.top[1], a.z))
      // Chamfered upper front fender shoulder folds.
      for (const side of [-1, 1] as const) {
        steel.sideQuad(side, at(side * a.belt[0], a.belt[1], a.z), at(side * b.belt[0], b.belt[1], b.z), at(side * b.top[0], b.top[1], b.z), at(side * a.top[0], a.top[1], a.z))
      }
    }

    // Greenhouse (stations cab[0] .. cab[2]): raked armored glass windshield, panoramic roof,
    // frameless side windows + crisp matte-charcoal A/B/C pillars & triangular side mirrors.
    const stWind = stations[cab[0]], stApex = stations[cab[1]], stRearCab = stations[cab[2]]
    // Continuous raked windshield + rear roof glass panel.
    glass.quad(at(-stWind.top[0] + 0.05, stWind.top[1], stWind.z), at(-stApex.top[0] + 0.05, stApex.top[1], stApex.z), at(stApex.top[0] - 0.05, stApex.top[1], stApex.z), at(stWind.top[0] - 0.05, stWind.top[1], stWind.z))
    glass.quad(at(-stApex.top[0] + 0.05, stApex.top[1], stApex.z), at(-stRearCab.top[0] + 0.05, stRearCab.top[1], stRearCab.z), at(stRearCab.top[0] - 0.05, stRearCab.top[1], stRearCab.z), at(stApex.top[0] - 0.05, stApex.top[1], stApex.z))

    for (const side of [-1, 1] as const) {
      // Side greenhouse windows (recessed 0.012 m inside the stainless cantrail).
      for (let i = cab[0]; i < cab[2]; i++) {
        const a = stations[i], b = stations[i + 1]
        glass.sideQuad(
          side,
          at(side * (a.belt[0] - 0.015), a.belt[1] + 0.02, a.z),
          at(side * (b.belt[0] - 0.015), b.belt[1] + 0.02, b.z),
          at(side * (b.top[0] - 0.015), b.top[1] - 0.025, b.z),
          at(side * (a.top[0] - 0.015), a.top[1] - 0.025, a.z),
        )
      }
      // Sculpted brushed-stainless cantrail / roofline frame bar sweeping from windshield base over apex!
      for (let i = cab[0]; i < cab[2]; i++) {
        const a = stations[i], b = stations[i + 1]
        const w = 0.058
        steel.sideQuad(side, at(side * (a.top[0] + 0.006), a.top[1] - 0.035, a.z), at(side * (b.top[0] + 0.006), b.top[1] - 0.035, b.z), at(side * b.top[0], b.top[1] + 0.005, b.z), at(side * a.top[0], a.top[1] + 0.005, a.z))
        // Upper roof edge lip framing the panoramic glass.
        steel.quad(
          at(side * (a.top[0] - (side > 0 ? w : 0)), a.top[1] + 0.004, a.z),
          at(side * (b.top[0] - (side > 0 ? w : 0)), b.top[1] + 0.004, b.z),
          at(side * (b.top[0] - (side > 0 ? 0 : w)), b.top[1] + 0.004, b.z),
          at(side * (a.top[0] - (side > 0 ? 0 : w)), a.top[1] + 0.004, a.z),
        )
      }
      // Matte-charcoal A-pillar, B-pillar, C-pillar mullions.
      const pillar = (s: Station, halfZ: number) => {
        frame.sideQuad(
          side,
          at(side * (s.belt[0] - 0.008), s.belt[1], s.z - halfZ),
          at(side * (s.belt[0] - 0.008), s.belt[1], s.z + halfZ),
          at(side * (s.top[0] - 0.008), s.top[1] - 0.02, s.z + halfZ),
          at(side * (s.top[0] - 0.008), s.top[1] - 0.02, s.z - halfZ),
        )
      }
      pillar(stWind, 0.045)
      pillar(stApex, 0.05)
      pillar(stRearCab, 0.055)

      // Triangular aerodynamic Cybertruck side mirrors mounted cleanly at the A-pillar corner.
      const mz = stWind.z + 0.24
      const ms = sampleShape(shape, mz)
      const mx = side * ms.beltX, my = ms.beltY + 0.06
      frame.tube(at(mx - side * 0.02, my, mz), at(mx + side * 0.14, my + 0.03, mz + 0.04), 0.022, 6)
      // Sculpted wedge mirror housing.
      const m0 = at(mx + side * 0.11, my - 0.03, mz - 0.02)
      const m1 = at(mx + side * 0.26, my - 0.01, mz + 0.05)
      const m2 = at(mx + side * 0.24, my + 0.09, mz + 0.06)
      const m3 = at(mx + side * 0.11, my + 0.08, mz + 0.01)
      const mb = at(mx + side * 0.18, my + 0.03, mz + 0.11)
      frame.sideQuad(side, m0, m1, m2, m3)
      frame.sideTri(side, m0, mb, m1); frame.sideTri(side, m1, mb, m2); frame.sideTri(side, m2, mb, m3); frame.sideTri(side, m3, mb, m0)
    }

    // Iconic triangular brushed-stainless vault sail pillars + slatted ribbed tonneau cover!
    const stLast = stations[stations.length - 1]
    for (let i = cab[2]; i + 1 < stations.length; i++) {
      const a = stations[i], b = stations[i + 1]
      for (const side of [-1, 1] as const) {
        // Outer stainless sail-pillar wall sweeping seamlessly from cab back to tailgate.
        steel.sideQuad(side, at(side * a.belt[0], a.belt[1], a.z), at(side * b.belt[0], b.belt[1], b.z), at(side * b.top[0], b.top[1], b.z), at(side * a.top[0], a.top[1], a.z))
        // Top cap rail of each sail pillar (0.12 m wide sculpted bed rail!).
        const rw = 0.12
        const aOut = at(side * a.top[0], a.top[1], a.z), bOut = at(side * b.top[0], b.top[1], b.z)
        const aIn = at(side * (a.top[0] - rw), a.top[1] - 0.02, a.z), bIn = at(side * (b.top[0] - rw), b.top[1] - 0.02, b.z)
        if (side > 0) steel.quad(aIn, bIn, bOut, aOut)
        else steel.quad(aOut, bOut, bIn, aIn)
        // Inner recessed drop-wall into the slatted tonneau vault channel.
        const aDrop = at(side * (a.top[0] - rw), a.top[1] - 0.075, a.z)
        const bDrop = at(side * (b.top[0] - rw), b.top[1] - 0.075, b.z)
        steel.sideQuad(-side, aDrop, bDrop, bIn, aIn)
      }
    }

    // Slatted ribbed anodized tonneau cover (12 realistic stepped vault slats between the sail pillars!).
    const slatCount = isLevi ? 16 : 12
    const vz0 = stRearCab.z, vz1 = stLast.z - 0.05
    for (let i = 0; i < slatCount; i++) {
      const t0 = i / slatCount, t1 = (i + 0.86) / slatCount
      const s0 = sampleShape(shape, vz0 + (vz1 - vz0) * t0)
      const s1 = sampleShape(shape, vz0 + (vz1 - vz0) * t1)
      const w0 = s0.topX - 0.125, w1 = s1.topX - 0.125
      const y0 = s0.topY - 0.062, y1 = s1.topY - 0.062
      // Alternating subtle paint-tinted vault slats & dark shadow grooves for crisp metallic ribs.
      const dst = i % 2 === 0 ? vault : frame
      dst.quad(at(-w0, y0, s0.z), at(-w1, y1, s1.z), at(w1, y1, s1.z), at(w0, y0, s0.z))
      // Crisp 1.8 cm step riser at the trailing edge of each slat.
      frame.quad(at(-w1, y1, s1.z), at(-w1, y1 - 0.018, s1.z), at(w1, y1 - 0.018, s1.z), at(w1, y1, s1.z))
    }

    // -------------------------------------------------------------------------
    // 4. FRONT FASCIA: RECESSED LIGHTBLADE, SCULPTED BUMPER, FOG LAMPS & SKID
    // -------------------------------------------------------------------------
    const nose = stations[0]
    const nW = nose.top[0], nBW = nose.belt[0], nYTop = nose.top[1], nYBelt = nose.belt[1], nYSill = nose.sill ?? sy
    // Upper stainless hood lip overhang above recessed lightbar channel.
    steel.quad(at(-nW, nYTop, nose.z), at(nW, nYTop, nose.z), at(nW, nYTop - 0.025, nose.z - 0.012), at(-nW, nYTop - 0.025, nose.z - 0.012))
    // Recessed dark bezel housing + razor-sharp full-width white LED lightblade!
    frame.box(0, nYTop - 0.048, nose.z + 0.01, nW - 0.01, 0.028, 0.025)
    head.box(0, nYTop - 0.048, nose.z - 0.008, nW - 0.025, 0.014, 0.010)
    // Brushed stainless upper front fascia panel between lightblade and matte bumper.
    const bumpTopY = nYBelt - 0.08
    steel.quad(at(-nW, nYTop - 0.072, nose.z), at(-nBW, bumpTopY, nose.z - 0.01), at(nBW, bumpTopY, nose.z - 0.01), at(nW, nYTop - 0.072, nose.z))
    // Sculpted chamfered matte-charcoal lower front bumper.
    frame.box(0, (bumpTopY + nYSill) * 0.5, nose.z - 0.025, nBW * 0.96, (bumpTopY - nYSill) * 0.52, 0.075)
    // Recessed lower air-intake grille + brushed steel angled front skid plate.
    alloy.box(0, nYSill + 0.06, nose.z - 0.08, nBW * 0.50, 0.045, 0.022)
    steel.quad(at(-nBW * 0.55, nYSill + 0.01, nose.z - 0.04), at(nBW * 0.55, nYSill + 0.01, nose.z - 0.04), at(nBW * 0.48, sy, stations[1].z + 0.15), at(-nBW * 0.48, sy, stations[1].z + 0.15))
    // Twin recessed low-beam LED bumper lamps & twin steel tow recovery hooks.
    for (const side of [-1, 1] as const) {
      head.box(side * nBW * 0.72, bumpTopY - 0.045, nose.z - 0.095, 0.11, 0.018, 0.012)
      alloy.box(side * 0.46, nYSill + 0.055, nose.z - 0.11, 0.042, 0.028, 0.042)
    }

    // Config 1 (Baja Knobby): integrated pre-runner steel tubular bull bar + heavy skid + aux LED pods!
    if (isBaja) {
      const bz = nose.z - 0.14
      const bLow = nYSill + 0.04, bHi = nYBelt + 0.03
      // Angled tubular pre-runner hoop & brace struts (octagonal tubes, zero Lego boxes!).
      alloy.tube(at(-0.58, bLow, bz), at(-0.46, bHi, bz - 0.06), 0.034)
      alloy.tube(at(0.58, bLow, bz), at(0.46, bHi, bz - 0.06), 0.034)
      alloy.tube(at(-0.46, bHi, bz - 0.06), at(0.46, bHi, bz - 0.06), 0.034)
      alloy.tube(at(-0.92, bLow + 0.08, nose.z - 0.04), at(-0.56, bLow + 0.02, bz), 0.030)
      alloy.tube(at(0.92, bLow + 0.08, nose.z - 0.04), at(0.56, bLow + 0.02, bz), 0.030)
      // Reinforced brushed-steel pre-runner bash skid plate.
      steel.quad(at(-0.56, bLow + 0.02, bz), at(0.56, bLow + 0.02, bz), at(0.48, sy - 0.02, stations[1].z + 0.25), at(-0.48, sy - 0.02, stations[1].z + 0.25))
      // Dual auxiliary Baja off-road LED light pods mounted cleanly inside the hoop.
      for (const side of [-1, 1] as const) {
        frame.box(side * 0.22, bHi - 0.065, bz - 0.03, 0.075, 0.042, 0.04)
        head.box(side * 0.22, bHi - 0.065, bz - 0.072, 0.064, 0.032, 0.008)
      }
    }

    // Config 3 (Leviathan 6x6): heavy steel front winch guard + stainless vault roof rails!
    if (isLevi) {
      const bz = nose.z - 0.14
      alloy.tube(at(-0.98, nYSill + 0.14, nose.z - 0.04), at(-0.78, nYBelt + 0.02, bz), 0.042)
      alloy.tube(at(0.98, nYSill + 0.14, nose.z - 0.04), at(0.78, nYBelt + 0.02, bz), 0.042)
      alloy.tube(at(-0.78, nYBelt + 0.02, bz), at(0.78, nYBelt + 0.02, bz), 0.042)
      alloy.tube(at(-0.72, nYSill + 0.06, bz + 0.02), at(0.72, nYSill + 0.06, bz + 0.02), 0.042)
      // Heavy stainless tubular vault rack rails along both 6x6 sail pillars.
      for (const side of [-1, 1] as const) {
        const pA = at(side * (stRearCab.top[0] - 0.06), stRearCab.top[1] + 0.07, stRearCab.z + 0.15)
        const pB = at(side * (stLast.top[0] - 0.06), stLast.top[1] + 0.08, stLast.z - 0.18)
        alloy.tube(pA, pB, 0.032)
        alloy.tube(at(pA.x, pA.y - 0.08, pA.z), pA, 0.026)
        alloy.tube(at(pB.x, pB.y - 0.08, pB.z), pB, 0.026)
      }
    }

    // -------------------------------------------------------------------------
    // 5. REAR FASCIA: VERTICAL TAILGATE, CRIMSON LED BAR, DIFFUSER & COLD-GAS PORTS
    // -------------------------------------------------------------------------
    const rW = stLast.top[0], rBW = stLast.belt[0], rYTop = stLast.top[1], rYBelt = stLast.belt[1], rYSill = stLast.sill ?? sy
    // Vertical brushed-stainless tailgate slab with recessed upper tail lightbar channel.
    steel.quad(at(-rW, rYTop, stLast.z), at(rW, rYTop, stLast.z), at(rW, rYTop - 0.028, stLast.z), at(-rW, rYTop - 0.028, stLast.z))
    frame.box(0, rYTop - 0.052, stLast.z - 0.01, rW - 0.01, 0.028, 0.025)
    tail.box(0, rYTop - 0.052, stLast.z + 0.008, rW - 0.025, 0.014, 0.010)
    const rBumpY = rYBelt - 0.24
    steel.quad(at(-rW, rYTop - 0.078, stLast.z), at(rW, rYTop - 0.078, stLast.z), at(rBW, rBumpY, stLast.z), at(-rBW, rBumpY, stLast.z))
    // Sculpted matte-charcoal rear step bumper + angled diffuser with vertical aero strakes.
    frame.box(0, (rBumpY + rYSill) * 0.5, stLast.z + 0.015, rBW * 0.96, (rBumpY - rYSill) * 0.52, 0.068)
    for (const dx of [-0.30, -0.10, 0.10, 0.30]) {
      alloy.box(dx, rYSill - 0.01, stLast.z - 0.02, 0.014, 0.055, 0.09)
    }

    // Flush recessed cold-gas thruster bells (configs 0..2; omitted on 6x6 Leviathan).
    if (!isLevi) {
      for (const side of [-1, 1] as const) {
        // Recessed stainless thruster collar ring nested flush into the rear diffuser.
        const nx = side * 0.54, ny = 0.58, nz = stLast.z + 0.015
        alloy.tube(at(nx, ny, nz - 0.06), at(nx, ny, nz + 0.02), 0.105, 10)
        frame.tube(at(nx, ny, nz - 0.05), at(nx, ny, nz + 0.025), 0.082, 10)
        // Flush circular under-sill lift ports nested cleanly into the battery tub floor.
        for (const pz of [-0.95, 0.95]) {
          alloy.tube(at(side * 0.74, sy + 0.02, pz), at(side * 0.74, sy - 0.025, pz), 0.135, 10)
          frame.tube(at(side * 0.74, sy + 0.01, pz), at(side * 0.74, sy - 0.028, pz), 0.108, 10)
        }
      }
    }

    // -------------------------------------------------------------------------
    // 6. DETAILED COCKPIT INTERIOR (dashboard, touchscreen, yoke, seats)
    // -------------------------------------------------------------------------
    const cabFloor = Math.max(stWind.belt[1], stRearCab.belt[1]) - 0.08
    const cabW = stWind.belt[0] * 0.84
    cabin.box(0, cabFloor, (stWind.z + stRearCab.z) * 0.5, cabW, 0.025, (stRearCab.z - stWind.z) * 0.46)
    // Sculpted angular dashboard + center touchscreen display with thin accent trim.
    cabin.box(0, cabFloor + 0.22, stWind.z + 0.32, cabW * 0.92, 0.14, 0.22)
    frame.box(0, cabFloor + 0.34, stWind.z + 0.46, 0.20, 0.12, 0.02)
    accent.box(0, cabFloor + 0.34, stWind.z + 0.475, 0.18, 0.10, 0.008)
    // Center console & driver yoke steering wheel.
    cabin.box(0, cabFloor + 0.14, (stWind.z + stRearCab.z) * 0.5 + 0.1, 0.16, 0.14, 0.85)
    alloy.box(-0.38, cabFloor + 0.34, stWind.z + 0.56, 0.17, 0.09, 0.025)
    // Twin front bolstered seats + rear bench seat.
    for (const side of [-1, 1] as const) {
      cabin.box(side * 0.42, cabFloor + 0.26, stApex.z + 0.22, 0.24, 0.24, 0.10)
      cabin.box(side * 0.42, cabFloor + 0.52, stApex.z + 0.26, 0.16, 0.11, 0.07)
    }
    cabin.box(0, cabFloor + 0.28, stRearCab.z - 0.22, cabW * 0.78, 0.24, 0.12)

    this.add(steel, this.steel, 'cyber-shell')
    this.add(frame, this.frame, 'cyber-cladding')
    this.add(alloy, this.darkAlloy, 'cyber-alloy')
    this.add(vault, this.paint, 'cyber-vault')
    this.add(accent, this.accent, 'cyber-accent')
    this.add(cabin, this.trim, 'cyber-cab')
    this.add(head, this.head, 'cyber-head', false)
    this.add(tail, this.tail, 'cyber-tail', false)
    mergeStatic(this.body)

    const canopy = new T.Mesh(glass.geometry(), this.canopy)
    this.owned.push(canopy.geometry)
    canopy.name = 'cyber-canopy'
    canopy.castShadow = false
    canopy.receiveShadow = false
    this.body.add(canopy)
    this.body.position.y = -shape.ground
    this.object.add(this.body)

    // -------------------------------------------------------------------------
    // 7. PHOTOREALISTIC WHEELS / MECHANICAL TRACK PODS
    // -------------------------------------------------------------------------
    const wMats = {
      steel: this.steel, frame: this.frame, darkAlloy: this.darkAlloy,
      accent: this.accent, tyre: this.tyre, track: this.track,
    }
    this.wheelsGroup.name = 'cyber-wheels'
    for (let i = 0; i < this.layout.length; i++) {
      const side = this.layout[i].side
      const built = this.config === CYBER_CONFIG.tracks
        ? buildTrackPod(shape.wheelRadius, shape.tyreHalfWidth, side, wMats)
        : this.config === CYBER_CONFIG.knobby
          ? buildBajaWheel(shape.wheelRadius, shape.tyreHalfWidth, side, wMats)
          : buildAeroWheel(shape.wheelRadius, shape.tyreHalfWidth, side, wMats)
      built.root.name = `cyber-wheel-${i}`
      this.owned.push(...built.owned)
      this.wheels.push(built.root)
      this.spinners.push(built.spinner)
      if (built.trackAnim) this.trackAnims.push(built.trackAnim)
      this.wheelsGroup.add(built.root)
    }
    this.object.add(this.wheelsGroup)

    // -------------------------------------------------------------------------
    // 8. DISCRETE LOD1 & LOD2 (remote distance models; local player stays LOD0)
    // -------------------------------------------------------------------------
    const d1 = buildDistanceBody(shape, this.layout, false, this.steel, this.frame, this.canopy, this.head, this.tail, this.tyre)
    const d2 = buildDistanceBody(shape, this.layout, true, this.steel, this.frame, this.canopy, this.head, this.tail, this.tyre)
    this.lod1 = d1.group; this.lod2 = d2.group
    this.lod1.visible = false; this.lod2.visible = false
    this.owned.push(...d1.owned, ...d2.owned)
    this.object.add(this.lod1, this.lod2)

    this.setLights(false, false)
    if (typeof window !== 'undefined') this.detach = applyShowroom(this.object, vehicleDecoration)
    this.detachDetail = registerVehicleDetail(this.object, (distance, remote) => {
      const next = detailLevel(distance, remote, this.detail)
      if (next === this.detail) return
      this.detail = next
      this.body.visible = next === 0
      this.lod1.visible = next === 1
      this.lod2.visible = next === 2
      this.wheelsGroup.visible = next < 2
    })

    // -------------------------------------------------------------------------
    // 9. COLD-GAS THRUSTER PLUMES (configs 0..2; omitted on Leviathan 6x6)
    //    Attached AFTER applyShowroom because JetPlume owns its own TSL shader.
    // -------------------------------------------------------------------------
    if (!isLevi) {
      const plume = new JetPlume(CYBER_THRUSTER_FITTINGS, cyberPlumeGeometry(), CYBER_THRUSTER_SHAPE)
      plume.mesh.name = 'cyber-cold-gas-plume'
      plume.setLook(CYBER_COLD_GAS_LOOK)
      plume.setLevels(0, 0, 0, 0, 0.6, 0.6)
      this.object.add(plume.mesh)
      this.plume = plume
      this.coveredExtraMeshes.push(plume.mesh, plume.beyond)
    }
  }

  /** Triangle count of the close-up LOD0 body + wheels. */
  triangles(): number {
    let n = 0
    const countRoot = (root: T.Object3D) => {
      root.traverse(o => {
        if (!(o instanceof T.Mesh)) return
        const g = o.geometry
        n += (g.index ? g.index.count : g.attributes.position.count) / 3
      })
    }
    countRoot(this.body)
    countRoot(this.wheelsGroup)
    return n
  }

  setWheel(index: number, position: T.Vector3, steerAngle: number, spinAngle: number): void {
    const wheel = this.wheels[index]
    if (!wheel) return
    wheel.position.copy(position)
    wheel.rotation.y = steerAngle
    const anim = this.trackAnims[index]
    if (anim) {
      anim.sprocket.rotation.x = spinAngle
      const run = -spinAngle * this.wheelRadius
      anim.belt.userData.trackScroll = run
      const count = anim.cleatCount
      const dummy = this.cleatDummy
      for (let c = 0; c < count; c++) {
        const sample = sampleTrackLoop(anim.path, anim.segLengths, anim.perimeter, run + (c / count) * anim.perimeter)
        dummy.position.set(0, sample.y, sample.z)
        dummy.rotation.set(-sample.angle, 0, 0)
        dummy.updateMatrix()
        anim.cleats.setMatrixAt(c, dummy.matrix)
      }
      anim.cleats.instanceMatrix.needsUpdate = true
    } else {
      this.spinners[index].rotation.x = spinAngle
    }
  }

  setPodRock(index: number, pitchAngle: number): void {
    const anim = this.trackAnims[index]
    if (anim) anim.rock.rotation.x = pitchAngle
  }

  setTyreScale(radiusScale: number, widthScale: number): void {
    for (const s of this.spinners) s.scale.set(widthScale, radiusScale, radiusScale)
  }

  setWings(): void {}

  setColors(body: T.ColorRepresentation, accent: T.ColorRepresentation): void {
    this.paint.color.set(body)
    this.accent.color.set(accent)
  }

  setLights(braking: boolean, headlights = false): void {
    if (headlights !== this.lastHead) {
      this.lastHead = headlights
      this.head.emissive.set(0xeef6ff).multiplyScalar(headlights ? 3 : 0.35)
    }
    const mode = braking ? 2 : headlights ? 1 : 0
    if (mode !== this.lastTail) {
      this.lastTail = mode
      this.tail.emissive.set(0xff1608).multiplyScalar(braking ? 2.0 : headlights ? 0.65 : 0.16)
    }
  }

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

  drawCoveredParts(draw: () => void): void {
    const prevBody = this.body.visible, prevL1 = this.lod1.visible, prevL2 = this.lod2.visible, prevW = this.wheelsGroup.visible
    this.body.visible = true; this.lod1.visible = true; this.lod2.visible = true; this.wheelsGroup.visible = true
    const plume = this.plume
    const prevLevel = this.lastThrustLevel
    const prevMode = this.lastThrustMode
    if (plume) plume.setLevels(1, 1.2, 1.2, 1.4, 0.9, 0.95)
    try {
      draw()
    } finally {
      if (plume) {
        if (prevLevel <= 0) plume.setLevels(0, 0, 0, 0, 0.5, 0.5)
        else this.setThrusters(prevLevel, prevMode, 0, 0, 0)
      }
      this.body.visible = prevBody; this.lod1.visible = prevL1; this.lod2.visible = prevL2; this.wheelsGroup.visible = prevW
    }
  }

  dispose(): void {
    this.detachDetail()
    this.plume?.dispose()
    this.plume = null
    this.detach?.()
    this.detach = undefined
    this.object.removeFromParent()
    for (const g of this.owned) g.dispose()
    for (const m of this.sources) m.dispose()
  }
}
