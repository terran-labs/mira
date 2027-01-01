/**
 * The tongue of broken shelf ice a moored slab is reached over (issue #1019): what is drawn of it, and what carries a
 * vehicle.
 *
 * It broke off the shelf in four plates. They lie in one plane, give or take 3 cm, and move as one: the cracks between
 * them are open to the eye and closed to a wheel, as the crack to the slab is, and too narrow for a tyre to be seen
 * hanging over one. The first stands two metres out, where the raised edge of the firm ice does not hide it from a
 * driver. Where a crack comes out at the side the ice has broken back and lies there as rubble, so the outline is
 * ragged, for the eye and for the tyre alike.
 *
 * TONGUE's outline (shape.ts) goes round all of it and stays the tongue for whoever only asks where it is: the load,
 * the map, the phone's water. Metres in the tongue's own frame, +x out to sea.
 */
import { rng } from '../noise'
import { FLOE_FREEBOARD } from './plan'
import { MOUTH, TONGUE, TONGUE_RADIUS, TONGUE_SHAPE, floeOutline } from './shape'

type Point = readonly [x: number, z: number]
/** The cracks, from the hinge out, each from the right side (-z) to the left: its ends are the notches in the sides. */
const CRACKS: readonly (readonly Point[])[] = [
  [[-11, -5], [-11.7, -3], [-11.3, -1], [-12.2, 1], [-11.9, 3], [-12.4, 5]],
  [[-4.9, -5.2], [-3.7, -3], [-4.5, -0.6], [-2.9, 1.7], [-3.6, 3.6], [-3, 5.4]],
  [[2.2, -4.6], [3.6, -2.8], [3.4, -0.8], [5.6, 1.1], [6, 3], [7.4, 4.4]],
]
/** How wide a crack stands open from notch to notch, metres along the tongue: tyres cross it anywhere between them. */
const OPEN = 0.13
/**
 * How far the rubble's tops lie under the tongue's at each crack, metres: the solid's, and what is drawn either way from
 * it. Near the shore the tongue itself is only a few centimetres out of the water, and the rubble has to show.
 */
const RUBBLE = [0.05, 0.11, 0.16], UNEVEN = 0.06
/** The three shards in a notch: where along its mouth and how deep in it each lies, as shares of it, and its length in metres. */
const SHARDS = [[0.12, 0.4, 1.35], [-0.95, 0.08, 0.7], [0.9, -0.12, 0.58]] as const
/**
 * How the plates tilt off the plane they are driven on, metres per metre along and across: under 3 cm at a corner. Each
 * dips to seaward, so the lip of the next stands up behind the crack and a driver on the shore sees it.
 */
const TILTS: readonly Point[] = [[-0.011, 0.001], [-0.0048, -0.0009], [-0.0042, 0.0012], [-0.0035, -0.0014]]
/** Each plate's right side and left side, from the hinge out, between the notches. */
const RIGHT: readonly (readonly Point[])[] = [
  [[-13.3, -6.05], [-11.9, -6]], [[-9.6, -6.3], [-7.2, -6.45], [-5.6, -6.1]], [[-3.5, -5.9], [0.2, -6.15], [1.6, -5.7]], [[3.6, -5.5], [7.6, -5.75], [12.2, -5.24]],
]
const LEFT: readonly (readonly Point[])[] = [
  [[-13.5, 5.6], [-12.9, 5.7]], [[-11.4, 5.9], [-8.8, 6.7], [-4.6, 6.75]], [[-1.4, 6], [2.6, 6.1], [6.4, 5.6]], [[8.6, 5.86], [11.6, 5.4]],
]
/** Right and left corner of the tongue at the hinge, under the firm ice behind it, and out to sea. */
const AT_HINGE: readonly Point[] = [[TONGUE.hinge, -5.4], [TONGUE.hinge, 4.9]], BEHIND: readonly Point[] = [[-14.75, -4.8], [-14.75, 4.5]]
const AT_SEA = (x: number): readonly Point[] => [[x, MOUTH.right], [x, MOUTH.left]]
const PLATES = RIGHT.length, LIP_END = TONGUE.joint + 1

/** One lip of a crack: `way` 1 for its seaward side, -1 for its landward one. */
const lipOf = (crack: number, way: number): Point[] => CRACKS[crack].map(([x, z]): Point => [x + way * OPEN / 2, z])

/** One piece as it is drawn. */
export interface TonguePiece {
  /** Its middle, metres, and its outline round that in units of TONGUE_RADIUS, counter-clockwise, seen whole from the middle. */
  x: number; z: number; outline: Float32Array
  /** For each side of the outline: whether it is the lip of a crack, sheer and dark. */
  crack: boolean[]
  /** Its top's distance under the tongue's and its two slopes; how tall it is, as a share of a plate. */
  lower: number; tiltX: number; tiltZ: number; tall: number
  seed: number
}
/** A tongue as it is drawn, the plates first and then the rubble in the notches between them. */
export function tonguePieces(): TonguePiece[] {
  const piece = (p: readonly Point[], x: number, z: number, more: Omit<TonguePiece, 'x' | 'z' | 'outline'>): TonguePiece =>
    ({ x, z, outline: Float32Array.from(p.flatMap(([px, pz]) => [(px - x) / TONGUE_RADIUS, (pz - z) / TONGUE_RADIUS])), ...more })
  const plates = RIGHT.map((right, k) => {
    // Short of the slab: the crack to it.
    const seaward = k < PLATES - 1 ? lipOf(k, -1) : AT_SEA(TONGUE.end), landward = k > 0 ? lipOf(k - 1, 1) : AT_HINGE
    const p = [...right, ...seaward, ...LEFT[k].slice().reverse(), ...landward.slice().reverse()], back = right.length + seaward.length + LEFT[k].length
    const crack = p.map((_, i) => (i >= right.length && i < right.length + seaward.length - 1) || (i >= back && i < p.length - 1))
    let area = 0, x = 0, z = 0
    p.forEach(([ax, az], i) => { const [bx, bz] = p[(i + 1) % p.length], c = ax * bz - bx * az; area += c; x += (ax + bx) * c; z += (az + bz) * c })
    return piece(p, x / area / 3, z / area / 3, { crack, lower: 0, tiltX: TILTS[k][0], tiltZ: TILTS[k][1], tall: 1, seed: 16 * (k + 1) })
  })
  const random = rng(0x1019b0b), some = (most: number): number => (random() * 2 - 1) * most
  // Shards, never cobbles: uneven corners, longer than wide, lying along the side they broke from, one of the three far the largest.
  const rubble = notches().flatMap(([from, inner, to], n) => {
    const side = n % 4 < 2 ? 1 : -1, half: Point = [(to[0] - from[0]) / 2, (to[1] - from[1]) / 2], mouth: Point = [from[0] + half[0], from[1] + half[1]], lie = Math.atan2(half[1], half[0])
    return SHARDS.map(([along, deep, length], i) => {
      const x = mouth[0] + half[0] * along * side + (inner[0] - mouth[0]) * deep, z = mouth[1] + half[1] * along * side + (inner[1] - mouth[1]) * deep
      const steps = Array.from({ length: 5 + Math.floor(random() * 3) }, () => 0.45 + random()), round = steps.reduce((sum, step) => sum + step, 0)
      let turn = random() * Math.PI
      const p = steps.map((step): [number, number] => { turn += step / round * 2 * Math.PI; const d = 0.75 + random() * 0.4; return [Math.cos(turn) * d, Math.sin(turn) * d] })
      const span = (axis: 0 | 1): number => Math.max(...p.map(c => c[axis])) - Math.min(...p.map(c => c[axis]))
      const long = length * (1 + some(0.12)), kx = long / span(0), kz = long / (1.35 + random() * 0.45) / span(1), way = lie + some(0.35), c = Math.cos(way), q = Math.sin(way)
      return piece(p.map(([px, pz]): Point => [x + px * kx * c - pz * kz * q, z + px * kx * q + pz * kz * c]), x, z,
        { crack: p.map(() => false), lower: RUBBLE[n >> 1] + some(UNEVEN), tiltX: some(0.09), tiltZ: some(0.09), tall: 0.36, seed: 128 + 3 * n + i })
    })
  })
  return [...plates, ...rubble]
}

/** Where the cracks come out at the sides, two to a crack: the corner before, the notch and the corner after, from the hinge out. */
function notches(): [Point, Point, Point][] {
  return CRACKS.flatMap((c, k) => [[RIGHT[k][RIGHT[k].length - 1], c[0], RIGHT[k + 1][0]], [LEFT[k][LEFT[k].length - 1], c[c.length - 1], LEFT[k + 1][0]]] as [Point, Point, Point][])
}

/**
 * How far a tongue's ice goes down `x` metres along it, metres under its top. It stands on the shelf, however far its
 * slab lifts its outer end: with water under it a vehicle on the shelf could be there when it came down.
 */
export const tongueFoot = (x: number): number => 3 + 10 * (x / TONGUE_RADIUS + 1) / 2

// The last plate bends into the slab. A sharp turn down at the rim gave the returning
// capsule and nose tyre a face to push against even with the two tops level.
const BEND = 1.5, RUNOUT = 3, STRIPS = 24

/** In tongue coordinates the slab crosses at joint * sec(angle). Change slope
 * uniformly across the joint, then tuck the end gently below the slab. */
export function bendTongue(top: Float32Array, tongue: number, slab: number): void {
  const joint = TONGUE.joint * Math.hypot(1, tongue)
  const slope = (slab - tongue) / (1 + slab * tongue)
  for (let i = top.length - 6 * STRIPS; i < top.length; i += 6) {
    const dx = top[i] - joint
    const y = dx < BEND ? slope * Math.max(0, dx + BEND) ** 2 / (4 * BEND)
      : slope * dx - 0.06 * ((dx - BEND) / RUNOUT) ** 2
    top[i + 1] = top[i + 4] = y
  }
}

/** One continuous top over plates and cracks, a block under each plate and notch, and a keel down to the shelf. */
export function tongueSolid(under: number, inset: number): { top: Float32Array; topIndices: Uint32Array; slab: Float32Array[]; keel: Float32Array } {
  const { joint, lip } = TONGUE, face = joint + inset, narrow = 1 - inset / 6
  const side = (chains: readonly (readonly Point[])[], end: 0 | 1): Point[] => [BEHIND[end], AT_HINGE[end],
    ...chains.flatMap((chain, k) => k < PLATES - 1 ? [...chain, CRACKS[k][end ? CRACKS[k].length - 1 : 0]] : chain), AT_SEA(joint - BEND)[end]]
  const right = side(RIGHT, 0), left = side(LEFT, 1), n = right.length, idx: number[] = []
  // Both sides run out to sea: lace the one to the other, the nearer next corner first. Facing up, as the drawn top is.
  for (let i = 0, j = 0; i < n - 1 || j < left.length - 1;) {
    if (j === left.length - 1 || (i < n - 1 && right[i + 1][0] <= left[j + 1][0])) { idx.push(i, n + j, i + 1); i++ } else { idx.push(i, n + j, n + j + 1); j++ }
  }
  const top = [...right, ...left].flatMap(([x, z]) => [x, 0, z * narrow])
  let a = n - 1, b = n + left.length - 1
  for (let k = 1; k <= STRIPS; k++) {
    const end = top.length / 3
    for (const [x, z] of AT_SEA(joint - BEND + (2 * BEND + RUNOUT) * k / STRIPS)) top.push(x, 0, z * narrow)
    idx.push(a, b, end, end, b, end + 1)
    a = end; b = end + 1
  }
  const stand = (points: readonly Point[], down: number): number[] => points.flatMap(([x, z]) => [x, -down, z, x, -(FLOE_FREEBOARD + 0.45), z])
  const slab = RIGHT.map((_, k) => Float32Array.from([
    ...stand([...RIGHT[k], ...LEFT[k], ...(k > 0 ? CRACKS[k - 1] : [...AT_HINGE, ...BEHIND]), ...(k < PLATES - 1 ? CRACKS[k] : AT_SEA(face))], under),
    ...(k < PLATES - 1 ? [] : stand(AT_SEA(LIP_END), under + lip)),
  ]))
  notches().forEach((notch, n) => slab.push(Float32Array.from(stand(notch, RUBBLE[n >> 1]))))
  const o = floeOutline(TONGUE_SHAPE), keel: number[] = []
  for (let i = 0; i < o.length; i += 2) {
    const x = o[i] * TONGUE_RADIUS, z = o[i + 1] * TONGUE_RADIUS * 0.99
    keel.push(x, -(FLOE_FREEBOARD + 0.4), z, x, -tongueFoot(x), z)
  }
  return { top: Float32Array.from(top), topIndices: Uint32Array.from(idx), slab, keel: Float32Array.from(keel) }
}
