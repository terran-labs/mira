/**
 * The shipped Mk2's tail ring as separate moving parts, for the tail fold study (issue #287).
 *
 * Vehicle lab only. Nothing here is imported by the game, and the shipped design
 * (src/vehicles/jetgen/shipped.ts) is read, never edited: its own build function is run against
 * a recording stand-in for the Builder, which keeps the ring's panels and joints back and lets
 * everything else through. The ring is then rebuilt from those recorded numbers, piece by piece,
 * with the same Builder calls the shipped jet makes. So at 0 % fold the tail is the shipped
 * tail, and a change to the shipped design moves this study with it (or stops it with a clear
 * error if the ring no longer has the shape the schemes expect).
 *
 * Seen from behind, on the right side of the jet (the left is the mirror image):
 *
 *            T            T, B        top and bottom nodes (chrome longerons, split down the middle)
 *          /   \          UR, LR      corner nodes, on the tips of the two fins
 *        ua     .         ua, la      upper and lower arms, each in two halves (1 at the corner)
 *        /       UR---    fl          the upright side column, in two halves (1 at the bottom)
 *       |        |    \   R           where the two fins meet in the boom ("wing pod")
 *       fl       |     R
 *       |        |    /
 *        \       LR---
 *        la     .
 *          \   /
 *            B
 *
 * A bar is posed by where it starts, which way it points and what share of its length shows
 * (the rest is inside whatever it is retracting into, so it is simply not drawn). A node is
 * posed by position, roll, length and girth. Every scheme is a pure function of fold 0..1.
 */
import * as THREE from 'three/webgpu'
import { bodyRings, Builder, cr, loft, type Mat } from '../../../vehicles/jetgen/shapes'
import { MK2_FITTINGS, SHIPPED_JET, type JetDesign } from '../../../vehicles/jetgen/shipped'

export const TAIL_SCHEMES = [
  { id: 'stock', short: 'Stock', name: 'Stock', caption: 'The shipped tail ring. Nothing folds.' },
  { id: 'slide', short: '1 Slide', name: 'Counter-slide retract', caption: 'The four corner torpedoes stay on the fin tips. Seen from behind, the top torpedo slides down and left and the bottom one up and right, each seating in a corner torpedo as all four arms draw in. The side columns follow the same way round, whole: the right one slides up into its upper corner, the left one down into its lower.' },
  { id: 'scissor', short: '2 Scissor', name: 'Scissor accordion tuck', caption: 'Each arm jackknifes at a mid hinge and swings about its corner pin to lie along its fin. The packs ride the fins into the pods while the side column buckles flat between them.' },
  { id: 'split', short: '3 Split', name: 'Split-bar telescope and dock', caption: 'Roof and floor drop to a low box around the nozzle. All four sides then part in the middle and telescope into the corner nodes, which run down the fins and dock in the pods.' },
  { id: 'iris', short: '4 Iris', name: 'Radial iris collapse', caption: 'The ring lets go of the fins and spirals shut around the main nozzle like a camera aperture. The blades draw into their nodes and the nodes seat in the hull.' },
] as const

type SurfOptions = NonNullable<Parameters<Builder['surf']>[1]>
type BodyOptions = NonNullable<Parameters<Builder['body']>[2]>
interface Recorded {
  panels: { keys: number[][]; o: SurfOptions }[]; joints: { keys: number[][]; o: BodyOptions }[]; fixed: number[][][]
  /** The boom the fins grow from: its section rows and how far off the centre line it sits. */
  boom?: { keys: number[][]; x: number }
  /** Each fin's rows as this study builds it: root on the boom's skin, then the shipped tip. */
  fins: number[][][]
}
const recording = (): Recorded => ({ panels: [], joints: [], fixed: [], fins: [] })

/** How far a fin's root is tucked under the boom's skin, metres: enough to clear the skin's facets. */
const ROOT_TUCK = .015

/** A lofted body's section at station z: [halfWidth, top, bottom, centreY, exponent]. */
function sectionAt(keys: number[][], z: number): number[] {
  let lo = 0, hi = 1
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (cr(keys, mid)[0] < z) lo = mid; else hi = mid }
  return cr(keys, (lo + hi) / 2).slice(1)
}

/**
 * Where (x, y) at station z lies against a boom's skin: under 1 is inside it, 1 is on it. The
 * skin is the superellipse bodyRings draws, about the boom's own axis.
 */
export function boomSkin(boom: { keys: number[][]; x: number }, x: number, y: number, z: number): number {
  const [w, t, b, cy, e] = sectionAt(boom.keys, z), n = Math.max(e, 1.2), dy = y - cy
  return (Math.abs(x - boom.x) / w) ** n + (Math.abs(dy) / (dy >= 0 ? t : b)) ** n
}

/**
 * A fin as the shipped design gives it, root row first, with its root moved out along the fin's
 * own line to the boom's skin. The shipped root is on the boom's axis, which puts the last of
 * the fin inside the boom thruster's open throat (the owner, 4 December 2026: a black V in the
 * nozzle). The boom narrows aft, so the root is placed by the skin at the fin's trailing edge:
 * it is on or under the skin along its whole chord and never reaches the nozzle's inner wall.
 * The rest of the fin is the shipped surface, untouched.
 */
function trimFin(keys: number[][], boom: { keys: number[][]; x: number }): number[][] {
  const [root, tip] = keys, at = (u: number) => root.map((v, i) => v + (tip[i] - v) * u)
  const inside = (u: number) => { const r = at(u); return boomSkin(boom, r[0], r[1], r[2] + r[3]) < 1 }
  let lo = 0, hi = 1
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (inside(mid)) lo = mid; else hi = mid }
  return [at(Math.max(0, hi - ROOT_TUCK / Math.hypot(tip[0] - root[0], tip[1] - root[1]))), tip]
}
interface Panel { a: number[]; b: number[]; o: SurfOptions }
interface Joint { keys: number[][]; o: BodyOptions; x: number; y: number; z: number }

/** The ring as the shipped design builds it: three mirrored panels, four joints, and the fins' root. */
export interface TailSpec {
  upper: Panel; lower: Panel; flank: Panel
  top: Joint; bottom: Joint; upperCorner: Joint; lowerCorner: Joint
  /** Where the two fins of one side meet: the boom's axis, [x, y]. */
  root: [number, number]
}

/**
 * Stands in for the Builder while the shipped design builds. The ring's panels are the only
 * surfaces with control surfaces, and its joints the only eight-sided chrome bodies of three
 * segments: those are recorded. Everything else goes to `b`, or nowhere when there is none.
 */
function withoutTail(b: Builder | null, rec: Recorded): Builder {
  const stand: Pick<Builder, 'fuselage' | 'cockpit' | 'port' | 'leg' | 'body' | 'surf'> = {
    fuselage: (...a) => { b?.fuselage(...a) },
    cockpit: (...a) => { b?.cockpit(...a) },
    port: (...a) => { b?.port(...a) },
    leg: (...a) => { b?.leg(...a) },
    body: (mat, keys, o = {}) => {
      if (mat === 'chrome' && o.seg === 3 && o.around === 8) { rec.joints.push({ keys, o }); return }
      // The booms: the mirrored bodies that end in a thruster.
      if (o.exhaust && o.mirror && o.x) rec.boom = { keys, x: o.x }
      b?.body(mat, keys, o)
    },
    surf: (keys, o = {}) => {
      if (o.flap) { rec.panels.push({ keys, o }); return }
      rec.fixed.push(keys)
      // A fin: two rows, from the boom's axis to a corner of the side column (built before it).
      const column = rec.panels.find(p => p.keys[p.keys.length - 1][0] !== 0), boom = rec.boom
      const fin = keys.length === 2 && boom && keys[0][0] === boom.x && column?.keys.some(row => Math.hypot(row[0] - keys[1][0], row[1] - keys[1][1]) < .06)
      if (fin) { const trimmed = trimFin(keys, boom); rec.fins.push(trimmed); b?.surf(trimmed, o) } else b?.surf(keys, o)
    },
  }
  return stand as unknown as Builder
}

/** The shipped jet with its tail ring left out. The fins that carried the ring stay, their roots trimmed to the booms' skin. */
export const TAILLESS_JET: JetDesign = {
  ...SHIPPED_JET, id: 'hex-mk2-tail-study', name: 'Hexring Mk2 tail fold',
  build: b => SHIPPED_JET.build(withoutTail(b, recording())),
}

/** The fins as the study builds them (root row, tip row; right side) and the boom they meet, for checks. */
export function readFins(): { fins: number[][][]; boom: { keys: number[][]; x: number } } {
  const rec = recording()
  SHIPPED_JET.build(withoutTail(null, rec))
  if (!rec.boom || rec.fins.length !== 2) throw new Error('Tail fold study: the shipped jet no longer has two fins on a boom.')
  return { fins: rec.fins, boom: rec.boom }
}

/** Reads the ring out of the shipped design. Throws if the ring is no longer three panels and four joints. */
export function readShippedTail(): TailSpec {
  const rec = recording()
  SHIPPED_JET.build(withoutTail(null, rec))
  const stop = (what: string): never => { throw new Error(`Tail fold study: the shipped jet's tail ring changed (${what}). Update src/dev/vehicleLab/jetTail/rig.ts.`) }
  const panel = (p: Recorded['panels'][number]): Panel => ({ a: p.keys[0], b: p.keys[p.keys.length - 1], o: p.o })
  const centre = rec.panels.filter(p => p.keys.length === 2 && p.keys[1][0] === 0).map(panel).sort((p, q) => q.b[1] - p.b[1])
  const side = rec.panels.filter(p => p.keys.length === 2 && p.keys[1][0] !== 0).map(panel)
  if (rec.panels.length !== 3 || centre.length !== 2 || side.length !== 1) stop(`${rec.panels.length} panels`)
  const joint = (j: Recorded['joints'][number]): Joint => ({ keys: j.keys, o: j.o, x: j.o.x ?? 0, y: j.keys[0][4], z: (j.keys[0][0] + j.keys[j.keys.length - 1][0]) / 2 })
  const mid = rec.joints.filter(j => !j.o.x).map(joint).sort((p, q) => q.y - p.y)
  const corner = rec.joints.filter(j => j.o.x).map(joint).sort((p, q) => q.y - p.y)
  if (mid.length !== 2 || corner.length !== 2) stop(`${rec.joints.length} joints`)
  // The fins: fixed surfaces of two rows that end on the side column's corners.
  const flank = side[0], near = (row: number[], to: number[]) => Math.hypot(row[0] - to[0], row[1] - to[1]) < .06
  const fins = rec.fixed.filter(k => k.length === 2 && (near(k[1], flank.a) || near(k[1], flank.b)))
  if (fins.length !== 2 || fins[0][0][0] !== fins[1][0][0]) stop(`${fins.length} fins`)
  return { upper: centre[0], lower: centre[1], flank, top: mid[0], bottom: mid[1], upperCorner: corner[0], lowerCorner: corner[1], root: [fins[0][0][0], fins[0][0][1]] }
}

/** One half of a ring panel: its fixed part and its control surface, moved as one. */
interface Bar {
  group: THREE.Group
  /** Leading-edge ends as built: (ax, ay, az) to (bx, by, bz). */
  ax: number; ay: number; az: number; bz: number
  /** Length across the ring (in x and y), metres. */
  len: number
  /** As-built pose, inverted: takes a vertex to (share of length, across, along z). */
  inv: THREE.Matrix4
  flap?: { group: THREE.Group; axis: THREE.Vector3; normal: THREE.Vector3; side: number }
}
/** A chrome longeron, or one half of a split one. */
interface Node { group: THREE.Group; x0: number; y0: number; z0: number }
type Pair<T> = [right: T, left: T]

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
const lerp = (a: number, b: number, t: number) => a + (b - a) * t
/** How far through one stage a fold is: 0 before `a`, 1 after `b`, eased at both ends like a driven mechanism. */
const stage = (f: number, a: number, b: number) => { const t = clamp01((f - a) / (b - a)); return t * t * t * (t * (t * 6 - 15) + 10) }

/** A bar is drawn only outside this distance from the boom's axis: the boom's skin, more or less. */
const POD_RADIUS = .2
/** Gap between the centre lines of bars stacked flat on one another, a little over one bar's thickness. */
const STACK = .05
/** Schemes 2 and 3: once a node's carriage is this far along its fin the node is inside the boom, and is not drawn. */
const DOCKED = .86

export class TailRig {
  readonly object = new THREE.Group()
  private readonly ua1: Pair<Bar>; private readonly ua2: Pair<Bar>
  private readonly la1: Pair<Bar>; private readonly la2: Pair<Bar>
  private readonly fl1: Pair<Bar>; private readonly fl2: Pair<Bar>
  /** Top and bottom nodes, each as its right and left half. */
  private readonly nt: Pair<Node>; private readonly nb: Pair<Node>
  /** Upper and lower corner nodes, right and left. */
  private readonly nu: Pair<Node>; private readonly nl: Pair<Node>
  private readonly bars: Bar[] = []
  private readonly nodes: Node[] = []
  /** The ring's own measurements, right side, as the shipped design has them. */
  private readonly g: {
    t: number[]; b: number[]; ur: number[]; lr: number[]; r: number[]
    /** Direction and length of the upper arm (corner to top), the lower arm, and the side column's length. */
    aU: number; lU: number; aL: number; lL: number; lF: number
    /** How far the upper arm must swing (clockwise, so negative) to lie along its fin; and the lower (positive). */
    swingU: number; swingL: number
    /** Leading edge runs this much further aft at the top and bottom than at the corners. */
    sweep: number
    /** Height of the main nozzle's axis, which the iris closes around. */
    pod: number
    /** Where a docked node's middle sits along the boom, and along the hull. */
    zBoom: number; zHull: number
  }
  private readonly m = new THREE.Matrix4()
  private readonly ring = new Float64Array(12)
  private w0 = 0; private w1 = 1
  private posedScheme = -1; private posedFold = -1

  /**
   * @param materials the jet's own (NextJet.materials), so paint and shading match the body.
   * @param detail the Builder detail the body was built at, so the ring's facets match it.
   */
  constructor(spec: TailSpec, materials: Record<Mat, THREE.Material>, detail: number) {
    this.object.name = 'tail-fold'
    const hard = SHIPPED_JET.hard ?? false, smooth = SHIPPED_JET.smooth ?? false
    const mesh = (name: string, geometry: THREE.BufferGeometry, mat: Mat) => { const o = new THREE.Mesh(geometry, materials[mat]); o.name = name; o.castShadow = o.receiveShadow = true; return o }
    const still = (name: string) => { const group = new THREE.Group(); group.name = name; group.matrixAutoUpdate = false; this.object.add(group); return group }

    // Bars: each panel is built in two halves, by the Builder call the shipped jet makes for the whole.
    const halves = (name: string, p: Panel): [Pair<Bar>, Pair<Bar>] => {
      const midRow = p.a.map((v, i) => (v + p.b[i]) / 2)
      return [[p.a, midRow], [midRow, p.b]].map((rows, h) => {
        const b = new Builder(detail, hard, smooth); b.surf(rows, p.o)
        const fixed = b.pieces
        if (fixed.length !== 2 || (b.flaps.length !== 0 && b.flaps.length !== 2)) throw new Error('Tail fold study: a ring panel no longer builds as one mirrored piece.')
        return [1, -1].map((sx, i) => {
          const group = still(`tail-${name}${h + 1}-${i ? 'L' : 'R'}`)
          group.add(mesh(`${group.name}-panel`, fixed[i].geometry, fixed[i].mat))
          const [ax, ay, az] = [sx * rows[0][0], rows[0][1], rows[0][2]], [bx, by, bz] = [sx * rows[1][0], rows[1][1], rows[1][2]]
          const ang = Math.atan2(by - ay, bx - ax)
          const inv = new THREE.Matrix4().set(bx - ax, Math.sin(ang), 0, ax, by - ay, -Math.cos(ang), 0, ay, bz - az, 0, 1, az, 0, 0, 0, 1).invert()
          const bar: Bar = { group, ax, ay, az, bz, len: Math.hypot(bx - ax, by - ay), inv }
          const f = b.flaps[i]
          if (f) {
            // As NextJet hangs a control surface: a handle on the hinge line, the surface inside it.
            const a = new THREE.Vector3(...f.a), axis = new THREE.Vector3(...f.b).sub(a).normalize()
            const hinge = new THREE.Group(); hinge.position.copy(a); group.add(hinge)
            f.geometry.translate(-a.x, -a.y, -a.z)
            hinge.add(mesh(`${group.name}-flap`, f.geometry, f.mat))
            bar.flap = { group: hinge, axis, normal: new THREE.Vector3().crossVectors(axis, new THREE.Vector3(0, 0, 1)).normalize(), side: Math.sign((f.a[0] + f.b[0]) / 2) }
          }
          this.bars.push(bar)
          return bar
        }) as Pair<Bar>
      }) as [Pair<Bar>, Pair<Bar>]
    }
    ;[this.ua1, this.ua2] = halves('ua', spec.upper)
    ;[this.la1, this.la2] = halves('la', spec.lower)
    ;[this.fl1, this.fl2] = halves('fl', spec.flank)

    // Corner nodes: the shipped call, which makes the right one and its mirror image.
    const corner = (name: string, j: Joint): Pair<Node> => {
      const b = new Builder(detail, hard, smooth); b.body('chrome', j.keys, j.o)
      return b.pieces.map((piece, i) => {
        const group = still(`tail-${name}-${i ? 'L' : 'R'}`); group.add(mesh(`${group.name}-node`, piece.geometry, 'chrome'))
        const node: Node = { group, x0: i ? -j.x : j.x, y0: j.y, z0: j.z }
        this.nodes.push(node)
        return node
      }) as Pair<Node>
    }
    this.nu = corner('nu', spec.upperCorner); this.nl = corner('nl', spec.lowerCorner)

    // Top and bottom nodes: the shipped longeron cut in two down the jet's centre plane, so each
    // half can leave with its own side of the ring. The Builder's own sampling, so the two
    // halves together are the shipped node.
    const seg = Math.max(1, Math.round((spec.top.o.seg ?? 10) * detail)), around = Math.max(6, 2 * Math.round((spec.top.o.around ?? 28) * detail / 2))
    const split = (name: string, j: Joint): Pair<Node> => [1, -1].map((sx, i) => {
      const group = still(`tail-${name}-${i ? 'L' : 'R'}`); group.add(mesh(`${group.name}-node`, halfBody(bodyRings(j.keys, 0, seg, around), sx), 'chrome'))
      const node: Node = { group, x0: 0, y0: j.y, z0: j.z }
      this.nodes.push(node)
      return node
    }) as Pair<Node>
    this.nt = split('nt', spec.top); this.nb = split('nb', spec.bottom)

    const t = spec.upper.b, b = spec.lower.b, ur = spec.flank.b, lr = spec.flank.a, r = spec.root
    const aU = Math.atan2(t[1] - ur[1], t[0] - ur[0]), aL = Math.atan2(b[1] - lr[1], b[0] - lr[0])
    let swingU = Math.atan2(r[1] - ur[1], r[0] - ur[0]) - aU, swingL = Math.atan2(r[1] - lr[1], r[0] - lr[0]) - aL
    while (swingU > 0) swingU -= Math.PI * 2
    while (swingL < 0) swingL += Math.PI * 2
    this.g = {
      t, b, ur, lr, r, aU, aL, swingU, swingL,
      lU: Math.hypot(t[0] - ur[0], t[1] - ur[1]), lL: Math.hypot(b[0] - lr[0], b[1] - lr[1]), lF: ur[1] - lr[1],
      sweep: t[2] - ur[2], pod: MK2_FITTINGS.nozzles[0].y, zBoom: ur[2] + .25, zHull: ur[2] + .2,
    }
    this.rest()
  }

  /** How many of the ring's parts are drawn: 20 as built. Stowed, scheme 1 leaves its four corner nodes and the others nothing. */
  shown(): number { let n = 0; for (const b of this.bars) if (b.group.visible) n++; for (const o of this.nodes) if (o.group.visible) n++; return n }

  /** The names of the parts that are drawn (tail-nu-R is the upper right corner node, tail-ua1-L a left arm half, and so on). */
  shownNames(): string[] { return [...this.bars, ...this.nodes].filter(p => p.group.visible).map(p => p.group.name) }

  /** Every part's current pose, for checks: 16 numbers a part, bars then nodes. */
  matrices(): number[] { return [...this.bars, ...this.nodes].flatMap(p => p.group.matrix.elements) }

  /**
   * Deflect the ring's control surfaces, signed and scaled as NextJet.setControls. `gain` fades
   * them to centre: a fold begins by centring and locking them.
   */
  setControls(pitch: number, roll: number, yaw: number, travel: number, gain: number): void {
    for (const b of this.bars) {
      const f = b.flap; if (!f) continue
      const wanted = Math.min(1, Math.max(-1, f.normal.y * (pitch + roll * f.side) + f.normal.x * yaw))
      f.group.quaternion.setFromAxisAngle(f.axis, travel * wanted * gain)
    }
  }

  /** Pose the ring. `scheme` indexes TAIL_SCHEMES; `fold` is 0 (flight, as shipped) to 1 (stowed). */
  pose(scheme: number, fold: number): void {
    const f = clamp01(fold)
    if (scheme === this.posedScheme && f === this.posedFold) return
    this.posedScheme = scheme; this.posedFold = f
    if (scheme <= 0 || f <= 0) { this.rest(); return }
    for (const o of this.nodes) o.group.visible = true
    if (scheme === 1) this.slide(f)
    else if (scheme === 2) this.scissor(f)
    else if (scheme === 3) this.split(f)
    else this.iris(f)
  }

  /** As built: exactly the shipped ring. */
  private rest(): void {
    for (const p of this.bars) { p.group.matrix.identity(); p.group.matrixWorldNeedsUpdate = true; p.group.visible = true }
    for (const p of this.nodes) { p.group.matrix.identity(); p.group.matrixWorldNeedsUpdate = true; p.group.visible = true }
  }

  // ---------------------------------------------------------------------------------------
  // Posing one part
  // ---------------------------------------------------------------------------------------

  /**
   * A bar whose corner end would sit at (x, y) if it were fully out, pointing along `ang`, of
   * which only the share from `w0` to `w1` of its length is outside what it retracts into.
   * `off` moves it sideways (to its right, looking along it) and `dz` aft.
   */
  private bar(p: Bar, x: number, y: number, ang: number, w0: number, w1: number, off = 0, dz = 0): void {
    const w = w1 - w0
    p.group.visible = w > 1e-3
    if (!p.group.visible) return
    const c = Math.cos(ang), s = Math.sin(ang), sweep = p.bz - p.az
    this.m.set(
      c * p.len * w, s, 0, x + c * p.len * w0 + s * off,
      s * p.len * w, -c, 0, y + s * p.len * w0 - c * off,
      sweep * w, 0, 1, p.az + dz + sweep * w0,
      0, 0, 0, 1)
    p.group.matrix.multiplyMatrices(this.m, p.inv)
    p.group.matrixWorldNeedsUpdate = true
  }

  /** The same bar on both sides of the jet, given for the right side. */
  private bar2(p: Pair<Bar>, x: number, y: number, ang: number, w0: number, w1: number, off = 0, dz = 0): void {
    this.bar(p[0], x, y, ang, w0, w1, off, dz); this.bar(p[1], -x, y, Math.PI - ang, w0, w1, -off, dz)
  }

  /** A node with its axis at (x, y), rolled about that axis, moved `dz` aft, `zs` of its length and `rs` of its girth. */
  private node(p: Node, x: number, y: number, roll = 0, dz = 0, zs = 1, rs = 1): void {
    const c = Math.cos(roll) * rs, s = Math.sin(roll) * rs
    p.group.matrix.set(
      c, -s, 0, x - (c * p.x0 - s * p.y0),
      s, c, 0, y - (s * p.x0 + c * p.y0),
      0, 0, zs, p.z0 + dz - zs * p.z0,
      0, 0, 0, 1)
    p.group.matrixWorldNeedsUpdate = true
  }

  private node2(p: Pair<Node>, x: number, y: number, roll = 0, dz = 0, zs = 1, rs = 1): void {
    this.node(p[0], x, y, roll, dz, zs, rs); this.node(p[1], -x, y, -roll, dz, zs, rs)
  }

  private hide(p: Pair<Node>): void { p[0].group.visible = p[1].group.visible = false }

  /**
   * A node riding its carriage down a fin toward the boom, `s` of the way there. As it nears
   * the skin it draws its points in and slims, so it passes inside and seats ahead of the
   * boom's nozzle; from there it is not drawn.
   */
  private carriage(p: Pair<Node>, x: number, y: number, s: number, roll = 0): void {
    if (s > DOCKED) { this.hide(p); return }
    const k = stage(s, .5, .8)
    this.node(p[0], x, y, roll, (this.g.zBoom - p[0].z0) * k, 1 - .6 * k, 1 - .2 * k)
    this.node(p[1], -x, y, -roll, (this.g.zBoom - p[1].z0) * k, 1 - .6 * k, 1 - .2 * k)
  }

  /**
   * What share of a bar from (x, y) along `ang` is outside the boom, into w0 and w1. A bar
   * heading inboard shows from where it leaves the boom; one heading outboard, up to where it
   * enters. Nothing ever shows on the boom's far side.
   */
  private clip(x: number, y: number, ang: number, len: number): void {
    const c = Math.cos(ang), s = Math.sin(ang), qx = x - this.g.r[0], qy = y - this.g.r[1]
    const along = qx * c + qy * s, disc = along * along - (qx * qx + qy * qy - POD_RADIUS * POD_RADIUS)
    this.w0 = 0; this.w1 = 1
    if (disc <= 0) return
    if (c < 0) this.w0 = clamp01((-along + Math.sqrt(disc)) / len)
    else this.w1 = clamp01((-along - Math.sqrt(disc)) / len)
  }

  /** Both halves of a bar set between two points, each half drawn back toward its own end as the points close. */
  private span(a: Bar, b: Bar, px: number, py: number, qx: number, qy: number, keep = 1): void {
    const d = Math.hypot(qx - px, qy - py), ang = Math.atan2(qy - py, qx - px), k = Math.min(1, d / (a.len + b.len)) * keep
    this.bar(a, px, py, ang, 0, k)
    this.bar(b, qx - Math.cos(ang) * b.len, qy - Math.sin(ang) * b.len, ang, 1 - k, 1)
  }

  // ---------------------------------------------------------------------------------------
  // Scheme 1: counter-slide retract (the owner's concept)
  // ---------------------------------------------------------------------------------------

  private slide(f: number): void {
    const g = this.g, upper = stage(f, .03, .64), lower = stage(f, .09, .7), column = stage(f, .3, 1)
    // The four corner nodes never move: they stay on the fin tips, as built.
    this.node2(this.nu, g.ur[0], g.ur[1]); this.node2(this.nl, g.lr[0], g.lr[1])
    // Seen from behind, both whole nodes go counterclockwise: the top one down and to the left
    // along the upper left arm, the bottom one up and to the right along the lower right arm.
    // Each of those arms is drawn into its corner node behind its torpedo. The two arms facing
    // them draw into their own corner nodes at the same time, with bare ends.
    this.draw(1, this.ua1, this.ua2, this.nt, g.ur, g.aU, g.lU, upper); this.draw(0, this.ua1, this.ua2, null, g.ur, g.aU, g.lU, upper)
    this.draw(0, this.la1, this.la2, this.nb, g.lr, g.aL, g.lL, lower); this.draw(1, this.la1, this.la2, null, g.lr, g.aL, g.lL, lower)
    // The side columns go counterclockwise too, each whole: the right one slides up into the
    // upper right corner node, the left one down into the lower left.
    const h = g.lF / 2
    this.bar(this.fl1[0], g.lr[0], g.lr[1] + g.lF * column, Math.PI / 2, 0, clamp01((1 - column) / .5))
    this.bar(this.fl2[0], g.lr[0], g.lr[1] + h + g.lF * column, Math.PI / 2, 0, clamp01((.5 - column) / .5))
    this.bar(this.fl1[1], -g.lr[0], g.lr[1] - g.lF * column, Math.PI / 2, clamp01(column / .5), 1)
    this.bar(this.fl2[1], -g.lr[0], g.lr[1] + h - g.lF * column, Math.PI / 2, clamp01((column - .5) / .5), 1)
  }

  /**
   * One side's arm (0 right, 1 left; the corner and direction are given for the right) drawn
   * along its own line into its corner node, `a` of the way in. With `tip`, the whole top or
   * bottom node rides the arm's end, slims as it arrives and seats inside the corner node.
   */
  private draw(side: number, p1: Pair<Bar>, p2: Pair<Bar>, tip: Pair<Node> | null, corner: number[], angle: number, len: number, a: number): void {
    const x = side ? -corner[0] : corner[0], y = corner[1], ang = side ? Math.PI - angle : angle
    const c = Math.cos(ang), s = Math.sin(ang), dz = -this.g.sweep * a
    this.bar(p1[side], x - c * len * a, y - s * len * a, ang, clamp01(a / .5), 1, 0, dz)
    this.bar(p2[side], x + c * len * (.5 - a), y + s * len * (.5 - a), ang, clamp01((a - .5) / .5), 1, 0, dz)
    if (!tip) return
    if (a > .995) { this.hide(tip); return }
    const girth = 1 - .25 * stage(a, .75, 1)
    this.node(tip[0], x + c * len * (1 - a), y + s * len * (1 - a), 0, dz, 1, girth)
    this.node(tip[1], x + c * len * (1 - a), y + s * len * (1 - a), 0, dz, 1, girth)
  }

  // ---------------------------------------------------------------------------------------
  // Scheme 2: scissor accordion tuck
  // ---------------------------------------------------------------------------------------

  private scissor(f: number): void {
    const g = this.g, knife = stage(f, .03, .34), swing = stage(f, .3, .62), s = stage(f, .58, .92), tuck = stage(f, .86, 1)
    const ux = lerp(g.ur[0], g.r[0], s), uy = lerp(g.ur[1], g.r[1], s), lx = lerp(g.lr[0], g.r[0], s), ly = lerp(g.lr[1], g.r[1], s)
    this.pack(this.ua1, this.ua2, this.nt, ux, uy, g.aU, g.swingU, 1, g.lU, knife, swing, s)
    this.pack(this.la1, this.la2, this.nb, lx, ly, g.aL, g.swingL, -1, g.lL, knife, swing, s)
    // The side column buckles at its mid hinge as its carriages close, the elbow going inboard,
    // until its halves lie flat on one another between the fins. Then the pack is drawn into the boom.
    const h = g.lF / 2, gap = 1 - s, push = tuck * (h + .05), off = STACK / 2 * s * s
    const ex = ux - h * Math.sqrt(Math.max(0, 1 - gap * gap)) + push, ey = (uy + ly) / 2
    const a1 = Math.atan2(ey - ly, ex - lx - push), a2 = Math.atan2(uy - ey, ux + push - ex)
    this.clip(lx + push + Math.sin(a1) * off, ly - Math.cos(a1) * off, a1, h); this.bar2(this.fl1, lx + push, ly, a1, this.w0, this.w1, off)
    this.clip(ex + Math.sin(a2) * off, ey - Math.cos(a2) * off, a2, h); this.bar2(this.fl2, ex, ey, a2, this.w0, this.w1, off)
    this.carriage(this.nu, ux, uy, s); this.carriage(this.nl, lx, ly, s)
  }

  /**
   * One arm as a folding pack on the pin at (x, y). `knife` folds the outer half back over the
   * inner one, on the ring's outside (inboard it would meet the main nozzle). `swing` then turns
   * the pack about the pin until it lies along the fin, on the fin's outer face, with the outer
   * half between. `side` is 1 for the upper arm, which turns clockwise, and -1 for the lower.
   */
  private pack(p1: Pair<Bar>, p2: Pair<Bar>, tip: Pair<Node>, x: number, y: number, ang: number, turn: number, side: number, len: number, knife: number, swing: number, s: number): void {
    const half = len / 2
    const a1 = ang + turn * swing, c1 = Math.cos(a1), s1 = Math.sin(a1), off1 = -2 * STACK * side * swing
    this.clip(x + s1 * off1, y - c1 * off1, a1, half); this.bar2(p1, x, y, a1, this.w0, this.w1, off1)
    const a2 = a1 - side * Math.PI * knife, off2 = off1 + side * STACK * knife
    const ox = x + c1 * half + s1 * off2, oy = y + s1 * half - c1 * off2
    this.clip(ox, oy, a2, half); this.bar2(p2, ox, oy, a2, this.w0, this.w1)
    this.carriage(tip, ox + Math.cos(a2) * half, oy + Math.sin(a2) * half, s, a2 - ang)
  }

  // ---------------------------------------------------------------------------------------
  // Scheme 3: split-bar telescope and dock
  // ---------------------------------------------------------------------------------------

  private split(f: number): void {
    const g = this.g, drop = stage(f, .03, .38), part = stage(f, .36, .68), column = stage(f, .42, .72), s = stage(f, .72, .98)
    // Roof and floor come down to the corners' height, the arms telescoping as they level.
    // Then every side parts in the middle and draws into its corner node.
    this.roof(this.ua1, this.ua2, this.nt, g.ur, lerp(g.t[1], g.ur[1], drop), g.lU, part)
    this.roof(this.la1, this.la2, this.nb, g.lr, lerp(g.b[1], g.lr[1], drop), g.lL, part)
    this.bar2(this.fl1, g.lr[0], g.lr[1], Math.PI / 2, 0, 1 - column)
    this.bar2(this.fl2, g.ur[0], g.ur[1] - g.lF / 2, Math.PI / 2, column, 1)
    this.carriage(this.nu, lerp(g.ur[0], g.r[0], s), lerp(g.ur[1], g.r[1], s), s)
    this.carriage(this.nl, lerp(g.lr[0], g.r[0], s), lerp(g.lr[1], g.r[1], s), s)
  }

  /** An arm from its corner toward the centre plane at height `y`, then `part` of the way drawn back into the corner. */
  private roof(p1: Pair<Bar>, p2: Pair<Bar>, tip: Pair<Node>, corner: number[], y: number, len: number, part: number): void {
    const ang = Math.atan2(y - corner[1], -corner[0]), c = Math.cos(ang), s = Math.sin(ang)
    const reach = Math.hypot(corner[0], y - corner[1]) * (1 - part), k = reach / len, dz = -this.g.sweep * part
    this.bar2(p1, corner[0], corner[1], ang, 0, k)
    this.bar2(p2, corner[0] + c * (reach - len / 2), corner[1] + s * (reach - len / 2), ang, 1 - k, 1, 0, dz)
    if (part > .995) this.hide(tip)
    else this.node2(tip, corner[0] + c * reach, corner[1] + s * reach, 0, dz, 1, 1 - .2 * stage(part, .8, 1))
  }

  // ---------------------------------------------------------------------------------------
  // Scheme 4: radial iris collapse
  // ---------------------------------------------------------------------------------------

  private iris(f: number): void {
    const g = this.g, close = stage(f, .04, .6), draw = stage(f, .56, .8), seat = stage(f, .8, 1)
    // The six nodes turn about the main nozzle's axis and close on it together. A sixth of a turn
    // brings each to where its neighbour was, at .62 of the radius: a collar that just clears the hull.
    const rho = (1 - .38 * close) * (1 - .6 * seat), psi = -(Math.PI / 3 * close + Math.PI / 9 * draw + Math.PI / 4.5 * seat)
    const c = Math.cos(psi) * rho, s = Math.sin(psi) * rho, P = this.ring
    const at = (i: number, x: number, y: number) => { P[i * 2] = c * x - s * (y - g.pod); P[i * 2 + 1] = g.pod + s * x + c * (y - g.pod) }
    at(0, g.t[0], g.t[1]); at(1, g.ur[0], g.ur[1]); at(2, g.lr[0], g.lr[1]); at(3, g.b[0], g.b[1]); at(4, -g.lr[0], g.lr[1]); at(5, -g.ur[0], g.ur[1])
    // The blades shorten as the ring closes, then draw right into their nodes.
    const keep = 1 - draw
    this.span(this.ua1[0], this.ua2[0], P[2], P[3], P[0], P[1], keep); this.span(this.ua1[1], this.ua2[1], P[10], P[11], P[0], P[1], keep)
    this.span(this.fl1[0], this.fl2[0], P[4], P[5], P[2], P[3], keep); this.span(this.fl1[1], this.fl2[1], P[8], P[9], P[10], P[11], keep)
    this.span(this.la1[0], this.la2[0], P[4], P[5], P[6], P[7], keep); this.span(this.la1[1], this.la2[1], P[8], P[9], P[6], P[7], keep)
    // The bare nodes spiral on in, drawing their points in, and seat inside the hull ahead of the nozzle.
    if (seat > .9) { this.hide(this.nt); this.hide(this.nb); this.hide(this.nu); this.hide(this.nl); return }
    const set = (p: Node, i: number) => this.node(p, P[i * 2], P[i * 2 + 1], psi, (g.zHull - p.z0) * seat, 1 - .6 * seat, 1 - .2 * seat)
    set(this.nt[0], 0); set(this.nt[1], 0); set(this.nu[0], 1); set(this.nl[0], 2); set(this.nb[0], 3); set(this.nb[1], 3); set(this.nl[1], 4); set(this.nu[1], 5)
  }
}

/**
 * One half of a lofted body that sits on the centre plane: the rings cut at x = 0 and closed
 * with a flat face there. `side` 1 keeps +x. The curved skin's normals on the cut are set upright,
 * as the whole body's are there, so the two halves side by side shade as the one body.
 */
function halfBody(rings: THREE.Vector3[][], side: number): THREE.BufferGeometry {
  const eps = 1e-7
  const cut = rings.map(ring => {
    const n = ring.length, on = (i: number) => side * ring[(i + n) % n].x > eps
    // First point on our side whose predecessor is not; walk round from there.
    let start = 0; while (!(on(start) && !on(start - 1))) start++
    const cross = (inside: THREE.Vector3, outside: THREE.Vector3) => {
      const p = Math.abs(outside.x) <= eps ? outside.clone() : inside.clone().lerp(outside, inside.x / (inside.x - outside.x))
      p.x = 0
      return p
    }
    const kept: THREE.Vector3[] = []
    let i = start; for (; on(i); i++) kept.push(ring[i % n])
    const first = cross(kept[0], ring[(start - 1 + n) % n]), last = cross(kept[kept.length - 1], ring[i % n])
    // Each crossing twice: one copy for the flat face, one for the skin, so the edge stays crisp.
    return [first, first.clone(), ...kept, last, last.clone()]
  })
  const g = loft(cut), normal = g.getAttribute('normal'), n = cut[0].length, v = new THREE.Vector3()
  for (let j = 0; j < cut.length; j++) for (const i of [1, n - 2]) {
    const k = j * (n + 1) + i
    v.fromBufferAttribute(normal, k); v.x = 0
    if (v.lengthSq() > 1e-12) { v.normalize(); normal.setXYZ(k, v.x, v.y, v.z) }
  }
  return g
}
