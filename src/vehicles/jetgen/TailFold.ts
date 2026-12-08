/**
 * The Mk2's tail ring as moving parts that stow for hover (issue #287): the counter-slide
 * retract the owner approved in the vehicle lab on 5 December 2026 (scheme 1, third revision).
 *
 * Only a jet built with the fold wears this (NextJet's `tail` option, behind the `jet.tailFold`
 * preview setting). The design is not edited: its own build function runs against a stand-in for
 * the Builder that holds back the ring's six panels and its top and bottom longerons, and the
 * ring is rebuilt here from those recorded numbers with the Builder calls the design makes. So
 * unfolded the tail is the shipped tail, and a change to the design moves this with it, or stops
 * it with a clear error if the ring no longer has the shape the fold expects.
 *
 * Seen from behind, on the right side of the jet (the left is the mirror image):
 *
 *            T            T, B        top and bottom nodes (chrome longerons)
 *          /   \          UR, LR      corner nodes, on the tips of the two fins: they never move
 *        ua     .         ua, la      upper and lower arms, each in two halves (1 at the corner)
 *        /       UR---    fl          the upright side column, in two halves (1 at the bottom)
 *       |        |    \   R           where the two fins meet the boom
 *       fl       |     R
 *       |        |    /
 *        \       LR---
 *        la     .
 *          \   /
 *            B
 *
 * The fold, 0 (flight, as shipped) to 1 (stowed). The four corner torpedoes stay on the fin tips.
 * Everything else goes counterclockwise seen from behind: the top torpedo slides whole down and
 * to the left into the upper left corner, the bottom one up and to the right into the lower
 * right, all four arms draw into their corners, the right side column slides whole up into the
 * upper right corner and the left one whole down into the lower left. Stowed, only the four
 * corner torpedoes are left on show.
 *
 * A bar is posed by where it starts, which way it points and what share of its length shows (the
 * rest is inside the corner it is retracting into, so it is not drawn). The pose is a pure
 * function of the fold, so a fold can stop or turn back at any point without a jump.
 *
 * The fins that carry the ring are also built clean here: the shipped fin starts on the boom's
 * axis, which leaves a dark V inside the boom thruster's open throat; with the fold each fin
 * starts on the boom's outer skin, tucked 15 mm under it, and the nozzle stays hollow.
 */
import * as THREE from 'three/webgpu'
import { Builder, cr, type Mat } from './shapes'
import type { JetDesign } from './shipped'

type SurfOptions = NonNullable<Parameters<Builder['surf']>[1]>
type BodyOptions = NonNullable<Parameters<Builder['body']>[2]>
interface Boom { keys: number[][]; x: number }

/** What the stand-in Builder holds back from a design's build, for TailFold to rebuild. */
export interface HeldTail {
  panels: { keys: number[][]; o: SurfOptions }[]
  /** The ring's top and bottom longerons. The corner ones are built as the design has them. */
  joints: { keys: number[][]; o: BodyOptions }[]
  /** The boom the fins grow from: its section rows and how far off the centre line it sits. */
  boom?: Boom
  /** Each fin's rows as built: root on the boom's skin, then the design's tip. Right side. */
  fins: number[][][]
}
export const holdTail = (): HeldTail => ({ panels: [], joints: [], fins: [] })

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
export function boomSkin(boom: Boom, x: number, y: number, z: number): number {
  const [w, t, b, cy, e] = sectionAt(boom.keys, z), n = Math.max(e, 1.2), dy = y - cy
  return (Math.abs(x - boom.x) / w) ** n + (Math.abs(dy) / (dy >= 0 ? t : b)) ** n
}

/**
 * A fin as the design gives it, root row first, with its root moved out along the fin's own
 * line to the boom's skin. The boom narrows aft, so the root is placed by the skin at the fin's
 * trailing edge: it is on or under the skin along its whole chord and never reaches the
 * nozzle's inner wall. The rest of the fin is the design's surface, untouched.
 */
function trimFin(keys: number[][], boom: Boom): number[][] {
  const [root, tip] = keys, at = (u: number) => root.map((v, i) => v + (tip[i] - v) * u)
  const inside = (u: number) => { const r = at(u); return boomSkin(boom, r[0], r[1], r[2] + r[3]) < 1 }
  let lo = 0, hi = 1
  for (let i = 0; i < 40; i++) { const mid = (lo + hi) / 2; if (inside(mid)) lo = mid; else hi = mid }
  return [at(Math.max(0, hi - ROOT_TUCK / Math.hypot(tip[0] - root[0], tip[1] - root[1]))), tip]
}

/**
 * Stands in for the Builder while a design builds. The ring's panels are the only surfaces with
 * control surfaces, and its longerons the only eight-sided chrome bodies of three segments: the
 * panels and the two longerons on the centre line are held back in `held`; the corner longerons
 * never move, so they are built as designed. The fins are built with clean roots. Everything
 * else goes to `b` unchanged.
 */
export function withoutTail(b: Builder, held: HeldTail): Builder {
  const stand: Pick<Builder, 'fuselage' | 'cockpit' | 'port' | 'leg' | 'body' | 'surf'> = {
    fuselage: (...a) => { b.fuselage(...a) },
    cockpit: (...a) => { b.cockpit(...a) },
    port: (...a) => { b.port(...a) },
    leg: (...a) => { b.leg(...a) },
    body: (mat, keys, o = {}) => {
      if (mat === 'chrome' && o.seg === 3 && o.around === 8 && !o.x) { held.joints.push({ keys, o }); return }
      // The booms: the mirrored bodies that end in a thruster.
      if (o.exhaust && o.mirror && o.x) held.boom = { keys, x: o.x }
      b.body(mat, keys, o)
    },
    surf: (keys, o = {}) => {
      if (o.flap) { held.panels.push({ keys, o }); return }
      // A fin: two rows, from the boom's axis to a corner of the side column (built before it).
      const column = held.panels.find(p => p.keys[p.keys.length - 1][0] !== 0), boom = held.boom
      const fin = keys.length === 2 && boom && keys[0][0] === boom.x && column?.keys.some(row => Math.hypot(row[0] - keys[1][0], row[1] - keys[1][1]) < .06)
      if (fin) { const trimmed = trimFin(keys, boom); held.fins.push(trimmed); b.surf(trimmed, o) } else b.surf(keys, o)
    },
  }
  return stand as unknown as Builder
}

/** The fins as the fold builds them (root row, tip row; right side) and the boom they meet, for checks. */
export function readFins(design: JetDesign): { fins: number[][][]; boom: Boom } {
  const held = holdTail(), b = new Builder(.1, design.hard ?? false, design.smooth ?? false)
  design.build(withoutTail(b, held))
  b.pieces.forEach(p => p.geometry.dispose())
  if (!held.boom || held.fins.length !== 2) throw new Error('Jet tail fold: the design no longer has two fins on a boom.')
  return { fins: held.fins, boom: held.boom }
}

interface Panel { a: number[]; b: number[]; o: SurfOptions }
interface Joint { keys: number[][]; o: BodyOptions; y: number; z: number }

/** One half of a ring panel: its fixed part and its control surface, moved as one. */
interface Bar {
  group: THREE.Group
  /** Leading-edge ends as built: (ax, ay, az) to (bx, by, bz). */
  ax: number; ay: number; az: number; sweep: number
  /** Length across the ring (in x and y), metres. */
  len: number
  /** As-built pose, inverted: takes a vertex to (share of length, across, along z). */
  inv: THREE.Matrix4
}
/** A chrome longeron. */
interface Node { group: THREE.Group; y0: number; z0: number }
type Pair<T> = [right: T, left: T]
/** A control surface as NextJet turns it: a handle on the hinge line, the hinge axis, which way the trailing edge moves. */
export interface TailFlap { group: THREE.Group; axis: THREE.Vector3; normal: THREE.Vector3; side: number; tail: true }

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
/** How far through one stage a fold is: 0 before `a`, 1 after `b`, eased at both ends like a driven mechanism. */
const stageInv = (f: number, a: number, invSpan: number) => { const t = clamp01((f - a) * invSpan); return t * t * t * (t * (t * 6 - 15) + 10) }
const INV_UPPER_STAGE = 1 / (.64 - .03)
const INV_LOWER_STAGE = 1 / (.7 - .09)
const INV_COL_STAGE = 1 / (1 - .3)
const INV_TIP_STAGE = 1 / (1 - .75)
/** The ring's control surfaces centre and lock over this first share of a fold. */
const LOCK = .04
const INV_LOCK = 1 / LOCK

export class TailFold {
  readonly object = new THREE.Group()
  /** The bars' fixed parts and the two moving longerons, for the jet's moving batches. */
  readonly panels: THREE.Mesh[] = []
  readonly nodes: THREE.Mesh[] = []
  /** The ring's control surfaces, for NextJet.setControls. */
  readonly flaps: TailFlap[] = []
  private readonly ua1: Pair<Bar>; private readonly ua2: Pair<Bar>
  private readonly la1: Pair<Bar>; private readonly la2: Pair<Bar>
  private readonly fl1: Pair<Bar>; private readonly fl2: Pair<Bar>
  private readonly nt: Node; private readonly nb: Node
  private readonly bars: Bar[] = []
  /** The ring's own measurements, right side, as the design has them. */
  private readonly g: {
    ur: number[]; lr: number[]
    /** Direction (cos/sin) and length of the upper arm (corner to top), the lower arm, and the side column's length. */
    cU: number; sU: number; lU: number; cL: number; sL: number; lL: number; lF: number
    /** Leading edge runs this much further aft at the top and bottom than at the corners. */
    sweep: number
  }
  private readonly m = new THREE.Matrix4()
  private posed = -1

  /**
   * @param materials the jet's own (NextJet.materials), so paint and shading match the body.
   * @param nodeMaterial what the two moving longerons wear: the petals' chrome, so they share its draw.
   * @param detail the Builder detail the body was built at, so the ring's facets match it.
   * @param o.flaps build the control surfaces as moving parts below detail 0.4, as the Builder's flag.
   */
  constructor(held: HeldTail, materials: Record<Mat, THREE.Material>, nodeMaterial: THREE.Material, detail: number, o: { hard: boolean; smooth: boolean; flaps: boolean }) {
    this.object.name = 'jet-tail-fold'
    const spec = readSpec(held)
    // No shadows from the moving ring, like the gear, petals and control surfaces: stowed there
    // is nothing to cast one, and in flight the body's shadow carries the shape.
    // The meshes carry no name, like the jet's other control surfaces: the shared vehicle shading
    // keys a material by its mesh's name, and a name here would give each part one of its own.
    // Like the hull it folds from, the ring takes shadows (glow and glass do not); it casts none.
    const mesh = (geometry: THREE.BufferGeometry, material: THREE.Material) => { const m = new THREE.Mesh(geometry, material); m.castShadow = false; m.receiveShadow = material !== materials.glow && material !== materials.glass; return m }
    const still = (name: string) => { const group = new THREE.Group(); group.name = name; group.matrixAutoUpdate = false; this.object.add(group); return group }

    // Bars: each panel is built in two halves, by the Builder call the design makes for the whole.
    const halves = (name: string, p: Panel): [Pair<Bar>, Pair<Bar>] => {
      const midRow = p.a.map((v, i) => (v + p.b[i]) / 2)
      return [[p.a, midRow], [midRow, p.b]].map((rows, h) => {
        const b = new Builder(detail, o.hard, o.smooth, o.flaps); b.surf(rows, p.o)
        const fixed = b.pieces
        if (fixed.length !== 2 || (b.flaps.length !== 0 && b.flaps.length !== 2)) throw new Error('Jet tail fold: a ring panel no longer builds as one mirrored piece.')
        return [1, -1].map((sx, i) => {
          const group = still(`tail-${name}${h + 1}-${i ? 'L' : 'R'}`)
          const panel = mesh(fixed[i].geometry, materials[fixed[i].mat]); group.add(panel); this.panels.push(panel)
          const [ax, ay, az] = [sx * rows[0][0], rows[0][1], rows[0][2]], [bx, by, bz] = [sx * rows[1][0], rows[1][1], rows[1][2]]
          const ang = Math.atan2(by - ay, bx - ax)
          const inv = new THREE.Matrix4().set(bx - ax, Math.sin(ang), 0, ax, by - ay, -Math.cos(ang), 0, ay, bz - az, 0, 1, az, 0, 0, 0, 1).invert()
          const bar: Bar = { group, ax, ay, az, sweep: bz - az, len: Math.hypot(bx - ax, by - ay), inv }
          const f = b.flaps[i]
          if (f) {
            // As NextJet hangs a control surface: a handle on the hinge line, the surface inside it.
            const a = new THREE.Vector3(...f.a), axis = new THREE.Vector3(...f.b).sub(a).normalize()
            const hinge = new THREE.Group(); hinge.name = `${group.name}-flap`; hinge.position.copy(a); group.add(hinge)
            f.geometry.translate(-a.x, -a.y, -a.z)
            hinge.add(mesh(f.geometry, materials[f.mat]))
            this.flaps.push({ group: hinge, axis, normal: new THREE.Vector3().crossVectors(axis, new THREE.Vector3(0, 0, 1)).normalize(), side: Math.sign((f.a[0] + f.b[0]) / 2), tail: true })
          }
          this.bars.push(bar)
          return bar
        }) as Pair<Bar>
      }) as [Pair<Bar>, Pair<Bar>]
    }
    ;[this.ua1, this.ua2] = halves('ua', spec.upper)
    ;[this.la1, this.la2] = halves('la', spec.lower)
    ;[this.fl1, this.fl2] = halves('fl', spec.flank)

    // Top and bottom nodes: the design's own call. Each travels whole.
    const node = (name: string, j: Joint): Node => {
      const b = new Builder(detail, o.hard, o.smooth); b.body('chrome', j.keys, j.o)
      const group = still(`tail-${name}`), part = mesh(b.pieces[0].geometry, nodeMaterial)
      group.add(part); this.nodes.push(part)
      return { group, y0: j.y, z0: j.z }
    }
    this.nt = node('nt', spec.top); this.nb = node('nb', spec.bottom)

    const t = spec.upper.b, b = spec.lower.b, ur = spec.flank.b, lr = spec.flank.a
    const aU = Math.atan2(t[1] - ur[1], t[0] - ur[0]), aL = Math.atan2(b[1] - lr[1], b[0] - lr[0])
    this.g = {
      ur, lr,
      cU: Math.cos(aU), sU: Math.sin(aU), lU: Math.hypot(t[0] - ur[0], t[1] - ur[1]),
      cL: Math.cos(aL), sL: Math.sin(aL), lL: Math.hypot(b[0] - lr[0], b[1] - lr[1]), lF: ur[1] - lr[1],
      sweep: t[2] - ur[2],
    }
    this.pose(0)
  }

  /** The fold as posed, 0 (flight) to 1 (stowed). */
  get fold(): number { return this.posed }

  /** How much of their travel the ring's control surfaces have: all in flight, none once a fold has begun. */
  get controlGain(): number { return 1 - clamp01(this.posed * INV_LOCK) }

  /** The names of the ring's moving parts that are drawn (tail-nt is the top node, tail-ua1-L a left arm half, and so on). */
  shownNames(): string[] { return [...this.bars.map(b => b.group), this.nt.group, this.nb.group].filter(g => g.visible).map(g => g.name) }

  /** Every moving part's current pose, for checks: 16 numbers a part, bars then nodes. */
  matrices(): number[] { return [...this.bars.map(b => b.group), this.nt.group, this.nb.group].flatMap(g => g.matrix.elements) }

  /** Pose the ring: 0 is flight, exactly as the design builds it, and 1 is stowed. True when anything moved. */
  pose(fold: number): boolean {
    const f = Number.isFinite(fold) ? clamp01(fold) : 0
    if (f === this.posed) return false
    this.posed = f
    if (f <= 0) this.rest(); else this.slide(f)
    return true
  }

  /** As built: exactly the design's ring. */
  private rest(): void {
    for (let i = 0; i < this.bars.length; i++) {
      const g = this.bars[i].group
      g.matrix.identity(); g.matrixWorldNeedsUpdate = true; g.visible = true
    }
    this.nt.group.matrix.identity(); this.nt.group.matrixWorldNeedsUpdate = true; this.nt.group.visible = true
    this.nb.group.matrix.identity(); this.nb.group.matrixWorldNeedsUpdate = true; this.nb.group.visible = true
  }

  /**
   * A bar whose corner end would sit at (x, y) if it were fully out, pointing along `ang`, of
   * which only the share from `w0` to `w1` of its length is outside what it retracts into.
   * `dz` moves it aft.
   */
  private bar(p: Bar, x: number, y: number, c: number, s: number, w0: number, w1: number, dz = 0): void {
    const w = w1 - w0
    const vis = w > 1e-3
    p.group.visible = vis
    if (!vis) return
    const sweep = p.sweep, cLen = c * p.len, sLen = s * p.len
    this.m.set(
      cLen * w, s, 0, x + cLen * w0,
      sLen * w, -c, 0, y + sLen * w0,
      sweep * w, 0, 1, p.az + dz + sweep * w0,
      0, 0, 0, 1)
    p.group.matrix.multiplyMatrices(this.m, p.inv)
    p.group.matrixWorldNeedsUpdate = true
  }

  /** A node with its axis at (x, y), moved `dz` aft, at `rs` of its girth. */
  private node(p: Node, x: number, y: number, dz: number, rs: number): void {
    p.group.visible = true
    p.group.matrix.set(
      rs, 0, 0, x,
      0, rs, 0, y - rs * p.y0,
      0, 0, 1, dz,
      0, 0, 0, 1)
    p.group.matrixWorldNeedsUpdate = true
  }

  private slide(f: number): void {
    const g = this.g, upper = stageInv(f, .03, INV_UPPER_STAGE), lower = stageInv(f, .09, INV_LOWER_STAGE), column = stageInv(f, .3, INV_COL_STAGE)
    // Seen from behind, both whole nodes go counterclockwise: the top one down and to the left
    // along the upper left arm, the bottom one up and to the right along the lower right arm.
    // Each of those arms is drawn into its corner node behind its torpedo. The two arms facing
    // them draw into their own corner nodes at the same time, with bare ends.
    this.draw(1, this.ua1, this.ua2, this.nt, g.ur, g.cU, g.sU, g.lU, upper); this.draw(0, this.ua1, this.ua2, null, g.ur, g.cU, g.sU, g.lU, upper)
    this.draw(0, this.la1, this.la2, this.nb, g.lr, g.cL, g.sL, g.lL, lower); this.draw(1, this.la1, this.la2, null, g.lr, g.cL, g.sL, g.lL, lower)
    // The side columns go counterclockwise too, each whole: the right one slides up into the
    // upper right corner node, the left one down into the lower left.
    const h = g.lF * 0.5, colShift = g.lF * column, lrx = g.lr[0], lry = g.lr[1]
    this.bar(this.fl1[0], lrx, lry + colShift, 0, 1, 0, clamp01((1 - column) * 2))
    this.bar(this.fl2[0], lrx, lry + h + colShift, 0, 1, 0, clamp01((.5 - column) * 2))
    this.bar(this.fl1[1], -lrx, lry - colShift, 0, 1, clamp01(column * 2), 1)
    this.bar(this.fl2[1], -lrx, lry + h - colShift, 0, 1, clamp01((column - .5) * 2), 1)
  }

  /**
   * One side's arm (0 right, 1 left; the corner and direction are given for the right) drawn
   * along its own line into its corner node, `a` of the way in. With `tip`, the whole top or
   * bottom node rides the arm's end, slims as it arrives and seats inside the corner node.
   */
  private draw(side: number, p1: Pair<Bar>, p2: Pair<Bar>, tip: Node | null, corner: number[], cosR: number, sinR: number, len: number, a: number): void {
    const x = side ? -corner[0] : corner[0], y = corner[1]
    const c = side ? -cosR : cosR, s = sinR, dz = -this.g.sweep * a
    const cLen = c * len, sLen = s * len
    this.bar(p1[side], x - cLen * a, y - sLen * a, c, s, clamp01(a * 2), 1, dz)
    const mid = .5 - a
    this.bar(p2[side], x + cLen * mid, y + sLen * mid, c, s, clamp01((a - .5) * 2), 1, dz)
    if (!tip) return
    if (a > .995) { tip.group.visible = false; return }
    const rem = 1 - a
    this.node(tip, x + cLen * rem, y + sLen * rem, dz, 1 - .25 * stageInv(a, .75, INV_TIP_STAGE))
  }
}

/** The ring as the design builds it: three mirrored panels and the two longerons on the centre line. */
function readSpec(held: HeldTail): { upper: Panel; lower: Panel; flank: Panel; top: Joint; bottom: Joint } {
  const stop = (what: string): never => { throw new Error(`Jet tail fold: the design's tail ring changed (${what}). Update src/vehicles/jetgen/TailFold.ts.`) }
  const panel = (p: HeldTail['panels'][number]): Panel => ({ a: p.keys[0], b: p.keys[p.keys.length - 1], o: p.o })
  const centre = held.panels.filter(p => p.keys.length === 2 && p.keys[1][0] === 0).map(panel).sort((p, q) => q.b[1] - p.b[1])
  const side = held.panels.filter(p => p.keys.length === 2 && p.keys[1][0] !== 0).map(panel)
  if (held.panels.length !== 3 || centre.length !== 2 || side.length !== 1) stop(`${held.panels.length} panels`)
  const joint = (j: HeldTail['joints'][number]): Joint => ({ keys: j.keys, o: j.o, y: j.keys[0][4], z: (j.keys[0][0] + j.keys[j.keys.length - 1][0]) / 2 })
  const mid = held.joints.map(joint).sort((p, q) => q.y - p.y)
  if (mid.length !== 2) stop(`${held.joints.length} centre joints`)
  if (held.fins.length !== 2) stop(`${held.fins.length} fins`)
  return { upper: centre[0], lower: centre[1], flank: side[0], top: mid[0], bottom: mid[1] }
}
