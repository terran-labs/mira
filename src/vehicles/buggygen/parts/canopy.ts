import type * as THREE from 'three/webgpu'
import { Mesh } from './kit'
import type { Surface } from './surface'

/**
 * The cockpit canopy: a teardrop blister standing on the deck, widest a little ahead of the
 * driver, its base following the deck as it rises toward the tail. One mesh with outward
 * normals, tagged `canopy`, so the shared force field draws it. Like the shipped canopy it is
 * open along its foot, where it stands on the deck: a floor would lie across the cockpit tub's
 * opening, right under the driver's view.
 *
 * The shape is a loft of dome sections through stations along the body, Catmull-Rom between
 * them; the reference was the owner's sculpted cockpit, so the stations are measured from it.
 * Frame: the game's (+X right, +Y up, -Z forward).
 */
/**
 * Stations [z, half width, base height, crown height, p, q]; the first and last are the tips.
 * Each section is y = base + (crown - base) (1 - |x / half width|^p)^q: p near 3 gives the
 * flat crown and straight sloping sides of the middle, lower p and q the rounder ends.
 * Fitted per station by tools/buggy-fit/parts/fit-canopy.ts.
 */
export const CANOPY_STATIONS: number[][] = [
  [-.832, 0, .666, .672, 1.7, .83],
  [-.8, .201, .666, .696, 1.2, .88],
  [-.76, .289, .666, .731, 1.2, .58],
  [-.72, .349, .667, .763, 1.7, .83],
  [-.64, .415, .668, .82, 2.15, .93],
  [-.52, .463, .675, .889, 2.4, .98],
  [-.32, .515, .69, .97, 2.8, 1.08],
  [-.02, .487, .749, 1.043, 3.1, .95],
  [.08, .473, .771, 1.052, 2.75, .85],
  [.28, .441, .805, 1.035, 2.25, .75],
  [.58, .39, .805, .983, 1.65, .78],
  [.7, .344, .813, .956, 1.6, .9],
  [.78, .271, .833, .93, 1.25, .75],
  [.82, .214, .849, .913, 1.2, .73],
  [.86, .143, .864, .896, 1.25, .75],
  [.88, .071, .872, .887, 1.25, .75],
  [.9, 0, .872, .878, 1.25, .75],
]

const DOWN_RAY: [number, number, number] = [0, -1, 0]

function crInto(keys: number[][], u: number, out: Float64Array): Float64Array {
  const K = keys.length - 1
  const clamped = u < 0 ? 0 : u > 1 ? 1 : u
  const x = clamped * K
  const fl = Math.floor(x)
  const i = fl < K - 1 ? fl : K - 1
  const f = x - i, f2 = f * f, f3 = f2 * f
  const a = keys[i > 0 ? i - 1 : 0], b = keys[i], c = keys[i + 1], d = keys[i + 2 < K ? i + 2 : K]
  for (let k = 0; k < 6; k++) {
    const ak = a[k], bk = b[k], ck = c[k], dk = d[k]
    out[k] = .5 * (2 * bk + (-ak + ck) * f + (2 * ak - 5 * bk + 4 * ck - dk) * f2 + (-ak + 3 * bk - 3 * ck + dk) * f3)
  }
  return out
}

/**
 * How far back the canopy's tail reaches, and where the stretch begins. The stations end at
 * z 0.9, as the shipped canopy does; the cage body's cockpit rim runs on to about z 1.0 behind
 * the cockpit, in a V that showed through the force field, so the tail is stretched back over it.
 */
export const CANOPY_TAIL = { from: .7, reach: .98 }

/** With a body, the canopy's foot is sunk this far under its deck wherever it would stand proud. */
export const CANOPY_SINK = .008

/**
 * `body`, if given, is the body's surface: wherever the stored foot would stand above the deck
 * (and show a dark gap under the force field) the foot is lowered to just under it. The crown
 * stays where it is; the foot is never raised.
 */
const tailZ = (z: number) => {
  const t = CANOPY_TAIL, end = CANOPY_STATIONS[CANOPY_STATIONS.length - 1][0]
  return z <= t.from ? z : t.from + (z - t.from) * (t.reach - t.from) / (end - t.from)
}

export function buildCanopy(detail: 0 | 1 | 2, body?: Surface): { part: 'canopy'; role: string; geometry: THREE.BufferGeometry }[] {
  const dome = detail === 0 ? 14 : detail === 1 ? 8 : 6, rings = detail === 0 ? 15 : detail === 1 ? 9 : 5
  const m = new Mesh()
  const rayOrigin: [number, number, number] = [0, 0, 0]
  // Pre-filter the body surface once to the canopy's deck footprint (with generous Catmull-Rom
  // overshoot margin), so all downward seating rays skip ~85% of the body triangles cleanly.
  let seatBody = body
  if (body) {
    let maxW = 0, minBase = Infinity, maxBase = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < CANOPY_STATIONS.length; i++) {
      const s = CANOPY_STATIONS[i]
      const z = tailZ(s[0])
      if (s[1] > maxW) maxW = s[1]
      if (s[2] < minBase) minBase = s[2]
      if (s[2] > maxBase) maxBase = s[2]
      if (z < minZ) minZ = z
      if (z > maxZ) maxZ = z
    }
    seatBody = body.nearBox(-maxW - .1, minBase - .3, minZ - .05, maxW + .1, maxBase + .5, maxZ + .05)
  }
  const seat = (x: number, z: number, base: number) => {
    if (!seatBody) return base
    rayOrigin[0] = x; rayOrigin[1] = base + .4; rayOrigin[2] = z
    const deck = seatBody.ray(rayOrigin, DOWN_RAY, .6)?.point[1]
    return deck === undefined ? base : Math.min(base, deck - CANOPY_SINK)
  }
  const cosTable = new Float64Array(dome + 1)
  const absCosTable = new Float64Array(dome + 1)
  const domeStep = Math.PI / dome
  for (let k = 0; k <= dome; k++) {
    const c = Math.cos(domeStep * k)
    cosTable[k] = c
    absCosTable[k] = c < 0 ? -c : c
  }
  const st = new Float64Array(6)
  // Rings between the tips, spaced more closely toward the ends where the plan turns fastest.
  const list = new Array<number[]>(rings)
  const ringStep = Math.PI / (rings + 1)
  for (let r = 0; r < rings; r++) {
    crInto(CANOPY_STATIONS, (1 - Math.cos(ringStep * (r + 1))) * 0.5, st)
    const w = st[1], stored = st[2], top = st[3], p = st[4], q = st[5], z = tailZ(st[0])
    // The deck under both feet (the body is symmetric, but an edited one need not be).
    const base = Math.min(seat(w * .97, z, stored), seat(-w * .97, z, stored))
    const rise = top - base
    const pts = new Array<number>(dome + 1)
    // Dome from the right foot over the crown to the left foot.
    for (let k = 0; k <= dome; k++) {
      const inner = 1 - Math.pow(absCosTable[k], p)
      pts[k] = m.vert(w * cosTable[k], base + rise * (inner > 0 ? Math.pow(inner, q) : 0), z)
    }
    list[r] = pts
  }
  const first = CANOPY_STATIONS[0], last = CANOPY_STATIONS[CANOPY_STATIONS.length - 1]
  m.begin()
  const nose = m.vert(0, seat(0, first[0], first[2]), first[0])
  const lastZ = tailZ(last[0])
  const tail = m.vert(0, seat(0, lastZ, last[2]), lastZ)
  const n = list[0].length
  for (let k = 0; k + 1 < n; k++) m.tri(nose, list[0][k + 1], list[0][k])
  for (let j = 0; j + 1 < list.length; j++) m.skin(list[j], list[j + 1], false)
  for (let k = 0; k + 1 < n; k++) m.tri(tail, list[list.length - 1][k], list[list.length - 1][k + 1])
  m.orientAway([0, .7, 0])
  return [{ part: 'canopy', role: 'canopy', geometry: m.geometry() }]
}

export const CANOPY_NUMBERS = CANOPY_STATIONS.length * 6 + 3
