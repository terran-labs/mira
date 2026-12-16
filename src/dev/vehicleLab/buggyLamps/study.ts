/**
 * Buggy headlights study (issue #407). Vehicle lab only: nothing under src/vehicles is edited.
 *
 * The owner on the live buggy's lamps: "They're hideous. Why are they jet black? Why isn't the
 * body perfectly lofted into them? You also have a second set of headlights on the buggy up
 * near where the spring shackles connect."
 *
 * So the study takes the game's own buggy and changes three things on its copy of it:
 *
 *  - The second pair goes. The lens and bezel beside each front shock (buggygen/parts/sockets.ts
 *    LAMP) are cut out of the copy's meshes, leaving the body under them.
 *  - The nose lamp is no longer a puck standing on the body. Each housing here is one sheet
 *    laid on the body's own surface: every point of it is a point of the body, raised by a
 *    height that is zero with zero slope at the housing's edge, so the paint runs up into the
 *    lamp without a step. The lamp's opening is a well pressed into that same sheet.
 *  - The optics are never black. A faceted silver reflector and a glass lens each return a
 *    share of the sky whatever the scene's light, by their own shading, and glow when lit.
 *
 * The lab keeps the previous housings alongside the new round (HOUSINGS). The optics' shading lives here and not in the
 * game's src/vehicles/effects/headlampOptics.ts, which is left as it is until one is approved.
 */
import * as THREE from 'three/webgpu'
import { abs, dot, float, mix, normalView, positionViewDirection, uniform, uv, vec3 } from 'three/tsl'
import { DUCT_LAMP, LAMP } from '../../../vehicles/buggygen/parts/sockets'
import { mergedSurfaces } from '../../../vehicles/skins/mergeStatic'
import { roleOf } from '../../../vehicles/skins/showroom'

type N = any // TSL node
const V = THREE.Vector3

/** The lamp pair beside the front shocks, which the study removes, and the nose pair it keeps: right side, the left mirrors. */
export const SHACKLE_LAMP = { centre: new V(...LAMP.centre), reach: Math.max(LAMP.rx, LAMP.rz) * 1.22 + .03 }
export const NOSE_LAMP = { centre: new V(...DUCT_LAMP.centre), axis: new V(...DUCT_LAMP.axis).normalize(), major: new V(...DUCT_LAMP.major).normalize(), reach: DUCT_LAMP.a + .03 }
const mirrored = (v: THREE.Vector3, side: number) => new V(v.x * side, v.y, v.z)

/** An opening in a housing: its centre along the housing's long axis, and its half sizes, metres. */
export interface Well { at: number; a: number; b: number }
export interface Housing {
  id: string
  short: string
  name: string
  notes: string
  /** Half sizes of the sheet on the body, along the nose and across it. */
  a: number
  b: number
  /** How far its crown stands off the body, and how deep the wells are pressed into it. */
  height: number
  depth: number
  wells: Well[]
  /** Where the glass sits in a well: 0 on its floor, 1 flush with the housing's skin. */
  glass: number
  /** Degrees the housing's long axis is turned from the game lamp's own. */
  turn: number
  /** Shift the sheet toward the fender while keeping the opening on the original lamp seat. */
  fairingOffset?: number
}

export const HOUSINGS: readonly Housing[] = [
  {
    id: 'nacelle', short: '1 Nacelle', name: 'Recessed sculpted nacelles',
    notes: 'One deep oval lamp set back inside a nacelle that swells out of each nose cheek. The glass sits well under the lip, so the lip shades it.',
    a: .2, b: .168, height: .052, depth: .04, wells: [{ at: 0, a: .104, b: .09 }], glass: .45, turn: 0,
  },
  {
    id: 'slit', short: '2 Aero slit', name: 'Flush wraparound aero slits',
    notes: 'A long narrow lamp that follows the nose round its corner, its glass flush with the skin. Three projectors sit behind it.',
    a: .3, b: .165, height: .044, depth: .022, wells: [{ at: 0, a: .2, b: .036 }], glass: 1, turn: -8,
  },
  {
    id: 'twin', short: '3 Twin pods', name: 'Hood-integrated twin projector pods',
    notes: 'Two round projectors side by side in one low pod faired into each cheek, each in its own recess.',
    a: .23, b: .165, height: .05, depth: .03, wells: [{ at: -.08, a: .047, b: .047 }, { at: .08, a: .047, b: .047 }], glass: .6, turn: 0,
  },
  {
    id: 'nacelle-2', short: '4 Faired nacelle', name: 'Fender-faired nacelles',
    notes: 'The painted shoulder extends rearward into the fender. A shallow oval lens follows the nose and keeps both lamps visible from the front.',
    a: .265, b: .193, height: .046, depth: .024, wells: [{ at: -.041, a: .105, b: .083 }],
    glass: .79, turn: -6, fairingOffset: .041,
  },
]

/** The least a well's floor stands over the body, metres: the sheet never dips into the bodywork. */
export const WELL_FLOOR = .004

/** A housing's height over the body at a point of its sheet, metres. `x` runs along it and `y` across, from its centre. */
export function housingHeight(h: Housing, x: number, y: number): number {
  const r2 = (x / h.a) ** 2 + (y / h.b) ** 2
  if (r2 >= 1 - 1e-9) return 0
  // Zero, with zero slope, at the edge: the body's own surface carries on into it. Broad on top,
  // so a well pressed into it still has its floor above the body.
  const crown = h.height * (1 - r2 * r2) ** 2
  const share = wellShare(h, x, y)
  return share > 0 ? Math.max(crown - h.depth * share, Math.min(crown, WELL_FLOOR)) : crown
}
/** How far into a well a point is: 1 on its floor, 0 outside its lip. */
export function wellShare(h: Housing, x: number, y: number): number {
  let share = 0
  for (const w of h.wells) {
    const q = Math.hypot((x - w.at) / w.a, y / w.b)
    const t = Math.min(1, Math.max(0, (1.18 - q) / .36))
    share = Math.max(share, t * t * (3 - 2 * t))
  }
  return share
}

/** The body, for laying a sheet on it: where a ray from `origin` along `direction` first meets it within `reach`. */
export interface BodySurface { cast(origin: THREE.Vector3, direction: THREE.Vector3, reach: number): THREE.Vector3 | null }

/** A lamp's own frame on one side: centre, the way it faces, and the two directions across it. */
export function lampFrame(side: number, turn = 0) {
  const n = mirrored(NOSE_LAMP.axis, side), major = mirrored(NOSE_LAMP.major, side)
  const u = major.clone().addScaledVector(n, -major.dot(n)).normalize()
  const w = new V().crossVectors(n, u)
  if (turn) { const t = turn * Math.PI / 180 * side, c = Math.cos(t), s = Math.sin(t), u0 = u.clone(); u.multiplyScalar(c).addScaledVector(w, s); w.multiplyScalar(c).addScaledVector(u0, -s) }
  return { centre: mirrored(NOSE_LAMP.centre, side), n, u, w }
}

export interface HousingBuild {
  /** The sheet, in the body's paint. */
  skin: THREE.BufferGeometry
  /** Per well: the faceted reflector, the glass over it and the small emitter at its heart. */
  reflector: THREE.BufferGeometry
  glass: THREE.BufferGeometry
  core: THREE.BufferGeometry
  /** Where each well's light comes from, and the way the lamp faces. */
  origins: THREE.Vector3[]
  aim: THREE.Vector3
  /** The furthest any edge point of the sheet stands off the body, metres: zero when it is lofted. */
  edgeStep: number
}

const AROUND = 112, RINGS = 44

/**
 * One housing on one side of the nose. Every point of its sheet is found on the body by a ray
 * cast back along the lamp's axis, then raised by `housingHeight`; where no body is found (past
 * the nose's edge) the point takes the last one found on its spoke, so the sheet never hangs.
 */
export function buildHousing(h: Housing, side: number, body: BodySurface): HousingBuild {
  const f = lampFrame(side, h.turn), back = f.n.clone().negate(), START = .3
  const onBody = (x: number, y: number, fallback: number): number => {
    const origin = f.centre.clone().addScaledVector(f.u, x).addScaledVector(f.w, y).addScaledVector(f.n, START)
    const hit = body.cast(origin, back, START + .22)
    return hit ? hit.clone().sub(f.centre).dot(f.n) : fallback
  }
  f.centre.addScaledVector(f.u, h.fairingOffset ?? 0)
  const centreDepth = onBody(0, 0, 0)
  // The body under a lamp is not smooth: the nose has a duct there, and the old lamp stood in it.
  // So inside its edge the sheet is laid on a membrane stretched across the edge (the lowest
  // harmonics of the body's depth round the edge, which is what a soap film would do), and only
  // at the edge itself on the body. It never goes under the body: where the body is higher, the
  // body wins.
  const rim: number[] = []
  for (let i = 0, last = centreDepth; i < AROUND; i++) { const a = i / AROUND * Math.PI * 2; last = onBody(h.a * Math.cos(a), h.b * Math.sin(a), last); rim.push(last) }
  const HARMONICS = 3, cosine: number[] = [], sine: number[] = []
  for (let k = 0; k <= HARMONICS; k++) {
    let c = 0, s = 0
    for (let i = 0; i < AROUND; i++) { const a = i / AROUND * Math.PI * 2; c += rim[i] * Math.cos(k * a); s += rim[i] * Math.sin(k * a) }
    cosine.push(c * (k ? 2 : 1) / AROUND); sine.push(s * 2 / AROUND)
  }
  const membrane = (r: number, a: number) => { let d = cosine[0]; for (let k = 1; k <= HARMONICS; k++) d += r ** k * (cosine[k] * Math.cos(k * a) + sine[k] * Math.sin(k * a)); return d }
  // What the sheet stands on, point by point: the body, lifted to the membrane where the membrane
  // is higher (fully in the middle, not at all at the edge). Whatever of the body stands over the
  // membrane (the duct's lip and its dark liner) is draped, never cut and never let through: a
  // cut behind the overhanging lip, or the liner coming through, shows as a black gash.
  const at = (i: number, j: number) => j === 0 ? 0 : 1 + (i + AROUND) % AROUND * RINGS + (j - 1)
  const under = new Float64Array(1 + AROUND * RINGS)
  under[0] = Math.max(centreDepth, membrane(0, 0))
  for (let i = 0; i < AROUND; i++) {
    const a = i / AROUND * Math.PI * 2
    let last = centreDepth
    for (let j = 1; j <= RINGS; j++) {
      const r = j / RINGS, d = onBody(h.a * r * Math.cos(a), h.b * r * Math.sin(a), last)
      const t = Math.min(1, Math.max(0, (1 - r) / .3)), cover = t * t * (3 - 2 * t)
      under[at(i, j)] = d + Math.max(membrane(r, a) - d, 0) * cover
      last = d
    }
  }
  // Draped cloth has no creases: each point is raised to the mean of its neighbours until none
  // is in a pit. It only ever raises, and the edge ring stays on the body.
  for (let pass = 0; pass < 40; pass++) {
    let centre = 0
    for (let i = 0; i < AROUND; i++) centre += under[at(i, 1)] / AROUND
    under[0] = Math.max(under[0], centre)
    for (let j = 1; j < RINGS; j++) for (let i = 0; i < AROUND; i++) {
      const mean = (under[at(i - 1, j)] + under[at(i + 1, j)] + under[at(i, j - 1)] + under[at(i, j + 1)]) / 4
      if (mean > under[at(i, j)]) under[at(i, j)] = mean
    }
  }
  const sheetDepth = (x: number, y: number) => {
    const r = Math.min(1, Math.hypot(x / h.a, y / h.b)), a = Math.atan2(y / h.b, x / h.a)
    return under[at(Math.round((a < 0 ? a + Math.PI * 2 : a) / (Math.PI * 2) * AROUND) % AROUND, Math.round(r * RINGS))]
  }

  // The sheet: spokes from the centre to the edge.
  const positions: number[] = [], index: number[] = []
  let edgeStep = 0
  const point3 = (x: number, y: number, depth: number) => f.centre.clone().addScaledVector(f.u, x).addScaledVector(f.w, y).addScaledVector(f.n, depth)
  positions.push(...point3(0, 0, under[0] + housingHeight(h, 0, 0)).toArray())
  for (let i = 0; i < AROUND; i++) {
    const a = i / AROUND * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a)
    for (let j = 1; j <= RINGS; j++) {
      const r = j / RINGS, x = h.a * r * ca, y = h.b * r * sa, lift = housingHeight(h, x, y)
      // The outermost ring is sunk a millimetre so the sheet's edge is under the paint, never over it.
      if (j === RINGS) edgeStep = Math.max(edgeStep, Math.abs(lift))
      positions.push(...point3(x, y, under[at(i, j)] + lift - (j === RINGS ? .001 : 0)).toArray())
    }
  }
  const ring = (i: number, j: number) => 1 + (i % AROUND) * RINGS + (j - 1)
  for (let i = 0; i < AROUND; i++) {
    // The frame is rebuilt on each side: u × w points toward the lamp normal on both.
    index.push(0, ring(i, 1), ring(i + 1, 1))
    for (let j = 1; j < RINGS; j++) {
      const a = ring(i, j), b = ring(i + 1, j), c = ring(i, j + 1), d = ring(i + 1, j + 1)
      index.push(a, c, b, b, c, d)
    }
  }
  const skin = new THREE.BufferGeometry()
  skin.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  skin.setIndex(index)
  skin.computeVertexNormals()

  // The optics in each well.
  const reflectors: THREE.BufferGeometry[] = [], glasses: THREE.BufferGeometry[] = [], cores: THREE.BufferGeometry[] = [], origins: THREE.Vector3[] = []
  for (const well of h.wells) {
    // The optics follow what the sheet stands on along the well's length, so a long lamp that
    // wraps the nose keeps its glass and projectors at one depth under the skin all the way.
    const floor = housingHeight(h, well.at, 0), SPAN = 8
    const bases = Array.from({ length: SPAN + 1 }, (_, k) => sheetDepth(well.at + (k / SPAN * 2 - 1) * well.a, 0))
    const baseAt = (x: number) => { const t = Math.min(SPAN - 1e-9, Math.max(0, (x / well.a + 1) / 2 * SPAN)), k = Math.floor(t); return bases[k] + (bases[k + 1] - bases[k]) * (t - k) }
    const point = (x: number, y: number, lift: number) => f.centre.clone().addScaledVector(f.u, well.at + x).addScaledVector(f.w, y).addScaledVector(f.n, baseAt(x) + lift)
    // Projectors behind a long lamp: one per 2.2 widths of its length.
    const count = Math.max(1, Math.round(well.a / (well.b * 2.2)))
    for (let k = 0; k < count; k++) {
      const cx = count === 1 ? 0 : (k / (count - 1) * 2 - 1) * (well.a - well.b * 1.1), ra = count === 1 ? well.a * .86 : well.b * .95, rb = well.b * .86
      // A fluted bowl: flat facets in rings and sectors, deepest at its heart.
      const SECT = 18, STEPS = 4, rp: number[] = [], ri: number[] = []
      const bowl = (r: number) => floor + .003 + h.depth * .28 * r * r
      rp.push(...point(cx, 0, bowl(0)).toArray())
      for (let s = 1; s <= STEPS; s++) for (let q = 0; q < SECT; q++) {
        const t = q / SECT * Math.PI * 2, r = s / STEPS
        rp.push(...point(cx + ra * r * Math.cos(t), rb * r * Math.sin(t), bowl(r)).toArray())
      }
      const at = (s: number, q: number) => 1 + (s - 1) * SECT + (q % SECT)
      for (let q = 0; q < SECT; q++) {
        ri.push(0, at(1, q), at(1, q + 1))
        for (let s = 1; s < STEPS; s++) ri.push(at(s, q), at(s + 1, q), at(s, q + 1), at(s, q + 1), at(s + 1, q), at(s + 1, q + 1))
      }
      const reflector = new THREE.BufferGeometry()
      reflector.setAttribute('position', new THREE.Float32BufferAttribute(rp, 3))
      reflector.setIndex(ri)
      // Facets, as a real reflector has: every triangle its own flat face.
      const faceted = reflector.toNonIndexed()
      faceted.computeVertexNormals()
      reflector.dispose()
      reflectors.push(faceted)
      // The emitter: a small smooth dome at the bowl's heart.
      const emitter = new THREE.SphereGeometry(Math.min(ra, rb) * .26, 14, 8, 0, Math.PI * 2, 0, Math.PI / 2)
      const q = new THREE.Quaternion().setFromUnitVectors(new V(0, 1, 0), f.n)
      emitter.applyQuaternion(q).translate(...point(cx, 0, bowl(0) + .001).toArray())
      cores.push(emitter)
      origins.push(point(cx, 0, floor + h.depth * .5))
    }
    // The glass: one smooth lens over the whole well, a little domed, its uv 0 at the heart and 1 at the rim.
    const gp: number[] = [], guv: number[] = [], gi: number[] = [], GA = 48, GR = 8
    const lensLift = floor + h.depth * (.25 + .75 * h.glass) - .0015
    gp.push(...point(0, 0, lensLift + .006).toArray()); guv.push(0, 0)
    for (let s = 1; s <= GR; s++) for (let q = 0; q < GA; q++) {
      const t = q / GA * Math.PI * 2, r = s / GR, x = well.a * .97 * r * Math.cos(t), y = well.b * .97 * r * Math.sin(t)
      gp.push(...point(x, y, lensLift + .006 * (1 - r * r)).toArray()); guv.push(r, q / GA)
    }
    const ga = (s: number, q: number) => 1 + (s - 1) * GA + (q % GA)
    for (let q = 0; q < GA; q++) {
      gi.push(0, ga(1, q), ga(1, q + 1))
      for (let s = 1; s < GR; s++) gi.push(ga(s, q), ga(s + 1, q), ga(s, q + 1), ga(s, q + 1), ga(s + 1, q), ga(s + 1, q + 1))
    }
    const glass = new THREE.BufferGeometry()
    glass.setAttribute('position', new THREE.Float32BufferAttribute(gp, 3))
    glass.setAttribute('uv', new THREE.Float32BufferAttribute(guv, 2))
    glass.setIndex(gi)
    glass.computeVertexNormals()
    glasses.push(glass)
  }
  const merge = (list: THREE.BufferGeometry[]) => {
    if (list.length === 1) return list[0]
    const out = new THREE.BufferGeometry(), names = Object.keys(list[0].attributes)
    for (const name of names) {
      const size = list[0].getAttribute(name).itemSize, data: number[] = []
      for (const g of list) data.push(...(g.getAttribute(name).array as Float32Array))
      out.setAttribute(name, new THREE.Float32BufferAttribute(data, size))
    }
    if (list[0].getIndex()) {
      const ix: number[] = []
      let base = 0
      for (const g of list) { for (const v of g.getIndex()!.array) ix.push(v + base); base += g.getAttribute('position').count }
      out.setIndex(ix)
    }
    for (const g of list) g.dispose()
    return out
  }
  return { skin, reflector: merge(reflectors), glass: merge(glasses), core: merge(cores), origins, aim: f.n.clone(), edgeStep }
}

/** The surface most of a packed mesh wears: its body paint. */
export function bodySurface(geometry: THREE.BufferGeometry): number {
  const surface = geometry.getAttribute('surfaceId'), counts = new Map<number, number>()
  for (let i = 0; i < surface.count; i++) { const id = Math.round(surface.getX(i)); counts.set(id, (counts.get(id) ?? 0) + 1) }
  let best = 0, most = -1
  for (const [id, n] of counts) if (n > most) { most = n; best = id }
  return best
}

/**
 * Makes sheets part of a body: their points and faces are added to the body mesh's own geometry,
 * wearing its paint surface, so they are drawn by the body's own material in the body's own draw.
 * `sheets[k]` are the sheets of choice k, given in `frame`'s coordinates. Returns how to show one
 * choice (or none, with -1). The body's geometry is replaced by a larger copy of itself.
 */
export function graftSheets(body: THREE.Mesh, frame: THREE.Object3D, sheets: THREE.BufferGeometry[][]): (choice: number) => void {
  frame.updateMatrixWorld(true)
  const old = body.geometry as THREE.BufferGeometry, toBody = new THREE.Matrix4().copy(body.matrixWorld).invert().multiply(frame.matrixWorld)
  const turn = new THREE.Matrix3().getNormalMatrix(toBody), base = old.getAttribute('position').count
  const added = sheets.flat().reduce((n, g) => n + g.getAttribute('position').count, 0)
  const paint = old.getAttribute('surfaceId') ? bodySurface(old) : 0
  const next = new THREE.BufferGeometry(), p = new V()
  for (const name of Object.keys(old.attributes)) {
    const from = old.getAttribute(name) as THREE.BufferAttribute, size = from.itemSize
    const array = new (from.array.constructor as Float32ArrayConstructor)(( base + added) * size)
    array.set(from.array as Float32Array)
    let at = base
    for (const g of sheets.flat()) {
      const mine = g.getAttribute(name === 'position' || name === 'normal' ? name : 'position')
      for (let i = 0; i < mine.count; i++, at++) {
        if (name === 'position') { p.fromBufferAttribute(mine, i).applyMatrix4(toBody); array[at * 3] = p.x; array[at * 3 + 1] = p.y; array[at * 3 + 2] = p.z }
        else if (name === 'normal') { p.fromBufferAttribute(g.getAttribute('normal'), i).applyMatrix3(turn).normalize(); array[at * 3] = p.x; array[at * 3 + 1] = p.y; array[at * 3 + 2] = p.z }
        else if (name === 'surfaceId') array[at] = paint
        // Anything else the body carries (a marking, a second coordinate) is left at zero.
      }
    }
    next.setAttribute(name, new THREE.BufferAttribute(array, size, from.normalized))
  }
  const own: number[] = old.getIndex() ? Array.from(old.getIndex()!.array) : Array.from({ length: base }, (_, i) => i)
  const choices: Uint32Array[] = []
  let offset = base
  for (const set of sheets) {
    const index = own.slice()
    for (const g of set) {
      const ix = g.getIndex()!
      for (let k = 0; k < ix.count; k++) index.push(ix.getX(k) + offset)
      offset += g.getAttribute('position').count
    }
    choices.push(Uint32Array.from(index))
  }
  const plain = Uint32Array.from(own)
  next.setIndex(new THREE.BufferAttribute(plain, 1))
  next.boundingBox = null; next.boundingSphere = null
  body.geometry = next
  old.dispose()
  return choice => { next.setIndex(new THREE.BufferAttribute(choices[choice] ?? plain, 1)) }
}

/** What `stripLamps` did to a buggy's meshes: faces cut beside the shocks, and faces of the old nose lamps cut. */
export interface StripResult { removed: number; nose: number }

/**
 * Removes the lamp pair beside the front shocks from a buggy's meshes, and the game's nose lamps
 * so a housing can be laid where they stood. `frame` is the vehicle's own object: the lamps'
 * places are in its coordinates. It edits the geometry it is given, so hand it the study's copy.
 *
 *  - Beside the shocks: every triangle of a lamp or chrome surface inside the lamp's reach goes.
 *  - On the nose: every triangle of a lamp surface inside the lamp's reach goes. A housing's
 *    sheet is wider than that reach, so what is left is under it.
 */
export function stripLamps(frame: THREE.Object3D): StripResult {
  frame.updateMatrixWorld(true)
  const inverse = new THREE.Matrix4().copy(frame.matrixWorld).invert(), local = new THREE.Matrix4(), p = new V()
  const result: StripResult = { removed: 0, nose: 0 }
  const shackles = [1, -1].map(side => mirrored(SHACKLE_LAMP.centre, side)), noses = [1, -1].map(side => mirrored(NOSE_LAMP.centre, side))
  const near = (list: THREE.Vector3[], reach: number) => list.some(c => c.distanceToSquared(p) < reach * reach)
  frame.traverse(o => {
    if (!(o instanceof THREE.Mesh) || o instanceof THREE.InstancedMesh) return
    const geometry = o.geometry as THREE.BufferGeometry, position = geometry.getAttribute('position')
    if (!position) return
    local.multiplyMatrices(inverse, o.matrixWorld)
    const packed = mergedSurfaces.get(o.material as THREE.Material)
    const surface = geometry.getAttribute('surfaceId') ?? null
    let roleAt: (i: number) => string, paint: number
    if (surface && !packed) {
      // The game's shading has taken the packed material's place and keeps its surfaces to itself.
      // The body's paint is then the surface most of the mesh wears, and a fitting is anything else.
      paint = bodySurface(geometry)
      roleAt = i => Math.round(surface.getX(i)) === paint ? 'paint' : 'lamp'
    } else {
      const roles = packed ? packed.map(m => roleOf(m, o.name)) : [roleOf(o.material as THREE.Material, o.name)]
      if (!roles.some(r => r === 'lamp' || r === 'chrome')) return
      roleAt = i => roles[surface ? Math.round(surface.getX(i)) : 0]
      paint = roles.indexOf('paint')
    }
    const inShackle = new Uint8Array(position.count), inNose = new Uint8Array(position.count)
    for (let i = 0; i < position.count; i++) {
      p.fromBufferAttribute(position, i).applyMatrix4(local)
      const role = roleAt(i)
      if ((role === 'lamp' || role === 'chrome') && near(shackles, SHACKLE_LAMP.reach)) inShackle[i] = 1
      else if (role === 'lamp' && near(noses, NOSE_LAMP.reach)) inNose[i] = 1
    }
    void paint
    // Drop the triangles that lie wholly in a lamp.
    const index = geometry.getIndex()
    if (!inShackle.some(Boolean) && !inNose.some(Boolean)) return
    if (index) {
      const kept: number[] = []
      for (let k = 0; k < index.count; k += 3) {
        const a = index.getX(k), b = index.getX(k + 1), c = index.getX(k + 2)
        if (inShackle[a] && inShackle[b] && inShackle[c]) result.removed++
        else if (inNose[a] && inNose[b] && inNose[c]) result.nose++
        else kept.push(a, b, c)
      }
      geometry.setIndex(kept)
    } else {
      // Unindexed: collapse each such triangle to a point, which draws nothing.
      for (let k = 0; k + 2 < position.count; k += 3) {
        const shackle = inShackle[k] && inShackle[k + 1] && inShackle[k + 2], nose = inNose[k] && inNose[k + 1] && inNose[k + 2]
        if (!shackle && !nose) continue
        position.setXYZ(k + 1, position.getX(k), position.getY(k), position.getZ(k))
        position.setXYZ(k + 2, position.getX(k), position.getY(k), position.getZ(k))
        if (shackle) result.removed++; else result.nose++
      }
      position.needsUpdate = true
    }
  })
  return result
}

/** Triangles of a lamp surface still drawn within reach of a place, in the vehicle's frame. For tests and the study's own check. */
export function lampTrianglesNear(frame: THREE.Object3D, centre: THREE.Vector3, reach: number): number {
  frame.updateMatrixWorld(true)
  const inverse = new THREE.Matrix4().copy(frame.matrixWorld).invert(), local = new THREE.Matrix4(), p = new V()
  let count = 0
  frame.traverse(o => {
    if (!(o instanceof THREE.Mesh) || o instanceof THREE.InstancedMesh) return
    for (let q: THREE.Object3D | null = o; q && q !== frame.parent; q = q.parent) if (!q.visible) return
    const geometry = o.geometry as THREE.BufferGeometry, position = geometry.getAttribute('position')
    if (!position) return
    const packed = mergedSurfaces.get(o.material as THREE.Material)
    const surface = geometry.getAttribute('surfaceId') ?? null
    let isLamp: (i: number) => boolean
    if (surface && !packed) { const paint = bodySurface(geometry); isLamp = i => Math.round(surface.getX(i)) !== paint }
    else {
      const roles = packed ? packed.map(m => roleOf(m, o.name)) : [roleOf(o.material as THREE.Material, o.name)]
      if (!roles.includes('lamp')) return
      isLamp = i => roles[surface ? Math.round(surface.getX(i)) : 0] === 'lamp'
    }
    local.multiplyMatrices(inverse, o.matrixWorld)
    const lit = (i: number) => isLamp(i) && p.fromBufferAttribute(position, i).applyMatrix4(local).distanceToSquared(centre) < reach * reach
    const index = geometry.getIndex(), n = index ? index.count : position.count
    for (let k = 0; k + 2 < n; k += 3) {
      const a = index ? index.getX(k) : k, b = index ? index.getX(k + 1) : k + 1, c = index ? index.getX(k + 2) : k + 2
      if (lit(a) && lit(b) && lit(c) && !(position.getX(a) === position.getX(b) && position.getY(a) === position.getY(b) && position.getX(a) === position.getX(c) && position.getY(a) === position.getY(c))) count++
    }
  })
  return count
}

// ---- The optics' shading ---------------------------------------------------------------------

/** The least light a lamp's silver returns with the lamps off, as a share of white: never black. */
export const SILVER_FLOOR = .16
export const BEAM_TINT = { warm: new THREE.Color(1, .86, .62), cool: new THREE.Color(.82, .92, 1) }

export function lampMaterials() {
  /** 0 off to 1 lit, and the beam's colour. */
  const lit = uniform(0), tint = uniform(BEAM_TINT.cool.clone())
  const facing: N = abs(dot(normalView, positionViewDirection))
  // The reflector: polished silver. A mirror shows only what is round it, and a studio at dusk or
  // deep water has little to show, so it carries a floor of its own light, brightest where a facet
  // faces the eye. That floor is what keeps it from ever reading as a black hole.
  const reflector = new THREE.MeshStandardNodeMaterial({ color: 0xdfe6ee, metalness: 1, roughness: .16, flatShading: true })
  reflector.name = 'Lamp reflector'
  reflector.emissiveNode = vec3(.78, .84, .92).mul(float(SILVER_FLOOR).add(facing.pow(3).mul(.22))).add((tint as N).mul(lit).mul(facing.mul(1.6).add(.6)))
  // The glass: nearly clear face on, a bright sheen of sky at its edge, and light of its own when lit.
  const glass = new THREE.MeshStandardNodeMaterial({ color: 0xe8f2ff, metalness: 0, roughness: .04, transparent: true, depthWrite: false })
  glass.name = 'Lamp glass'
  const rim: N = float(1).sub(facing).pow(2.2)
  const edge: N = (uv().x as N).pow(6)
  glass.opacityNode = float(.07).add(rim.mul(.5)).add(edge.mul(.3)).add((lit as N).mul(.25)).clamp(0, .92)
  glass.emissiveNode = vec3(.62, .72, .84).mul(rim.mul(.55).add(.05)).add((tint as N).mul(lit).mul(mix(float(2.6), float(.7), uv().x as N)))
  // The emitter at the heart: pale glass when dark, far above white when lit.
  const core = new THREE.MeshBasicNodeMaterial()
  core.name = 'Lamp emitter'
  core.colorNode = mix(vec3(.5, .56, .62), (tint as N).mul(7), lit)
  // The beam in the air: a soft cone of added light, strongest at the lamp.
  const beam = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })
  beam.name = 'Lamp beam'
  beam.fog = false
  beam.colorNode = (tint as N).mul(lit).mul(float(1).sub(uv().y as N).pow(2.2)).mul(facing.pow(1.5)).mul(.16)
  return {
    reflector, glass, core, beam, lit, tint: tint.value as THREE.Color,
    dispose() { for (const m of [reflector, glass, core, beam]) m.dispose() },
  }
}
export type LampMaterials = ReturnType<typeof lampMaterials>
