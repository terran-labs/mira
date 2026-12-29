/** Coordinates in the station frame, in metres. The approach heads along negative Z. */
export type Point = [number, number, number]
export interface Section {
  centre: Point
  right: Point
  up: Point
  half: number
}
export interface Ribbon {
  id: string
  rows: Section[]
  /** Pier spacing in rows. The upper half of the loop spans between its own feet. */
  pier: number
}

const TAU = 2 * Math.PI
const RAD = Math.PI / 180
const smooth = (t: number) => t * t * (3 - 2 * t)
const Y: Point = [0, 1, 0], X: Point = [1, 0, 0]
export const jumps = [
  { x: -44, degrees: 8 }, { x: -76, degrees: 16 }, { x: -108, degrees: 26 },
] as const
const lane = 12
// Spread the descending lane into a runoff. Leave a clear slot between
// the two feet even at full width (36.73 m between centrelines).
const runoff = 22
const end = 208
const back = 208
const lip = 76
export const loopLength = 440
const steps = 640

export function offset({ centre: p, right: r, up: u }: Section, side: number, lift = 0): Point {
  return [p[0] + side*r[0] + lift*u[0], p[1] + side*r[1] + lift*u[1], p[2] + side*r[2] + lift*u[2]]
}

function row(x: number, y: number, z: number, half: number, pitch = 0): Section {
  return { centre: [x, y, z], half, right: X, up: pitch ? [0, Math.cos(pitch), Math.sin(pitch)] : Y }
}

function sample(count: number, make: (fraction: number) => Section): Section[] {
  return Array.from({ length: count + 1 }, (_, i) => make(i / count))
}

/**
 * Euler spirals at both feet. Curvature grows linearly from zero, holds through
 * the crown, then unwinds. Add a constant axial velocity to the planar path
 * so the crossing clears itself. Rotate back so both tangents face straight
 * down the runway. The tyre normal is perpendicular to both tangent and axle.
 */
export function loopRows(): Section[] {
  const ramp = 56, radius = (loopLength - ramp) / TAU
  const k = 0.096, n = Math.hypot(1, k), ds = loopLength / steps
  const angle = (s: number) => {
    const d = Math.min(s, loopLength - s)
    const a = (d < ramp ? d*d / (2*ramp) : d - ramp/2) / radius
    return s <= loopLength/2 ? a : TAU - a
  }
  let run = 0, rise = 0
  const rows: Section[] = []
  for (let i = 0; i <= steps; i++) {
    const s = i * ds
    if (i) {
      const mid = angle(s - ds/2)
      run += ds * Math.cos(mid)
      rise += ds * Math.sin(mid)
    }
    const c = Math.cos(angle(s)), h = Math.sin(angle(s))
    rows.push({
      centre: [k * (s-run)/n, rise, -(run + k*k*s)/n],
      right: [(1+k*k*c)/(n*n), -k*h/n, k*(c-1)/(n*n)],
      up: [k*h/n, c, h/n],
      half: lane + (runoff-lane)*smooth(Math.min(1, Math.max(0, (i/steps-.52)/.34))),
    })
  }
  const middle = rows[steps].centre[2] / 2
  for (const r of rows) r.centre[2] -= middle
  rows[steps] = row(rows[steps].centre[0], 0, middle, runoff)
  return rows
}

function bend(x: number, z: number, dir: number, radius: number): Section[] {
  return sample(192, t => {
    const c = Math.cos(Math.PI*t) * dir, s = Math.sin(Math.PI*t) * dir
    const roll = RAD * 54 * smooth(Math.min(1, t*4, (1-t)*4))
    const a = Math.cos(roll), b = Math.sin(roll)
    return {
      centre: [x - radius*c, 0, z - radius*s], half: lane,
      right: [a*c, -b, a*s], up: [b*c, a, b*s],
    }
  })
}

/** The lip ends tangent to the last eight metres. Short shots land on the
 * apron below, with no vertical face to strike on the far side of a gap. */
function takeoff(x: number, angle: number): Section[] {
  const radius = 90, toe = lip + radius*Math.sin(angle) + 8*Math.cos(angle)
  const rows = sample(16, t => row(x, 0, 188 + (toe-188)*t, 14))
  for (let i = 1; i <= 48; i++) {
    const p = angle * i/48
    rows.push(row(x, radius*(1-Math.cos(p)), toe-radius*Math.sin(p), 14, p))
  }
  rows.push(row(x, radius*(1-Math.cos(angle)) + 8*Math.sin(angle), lip, 14, angle))
  return rows
}

export type Ground = (x: number, z: number) => number
export function lunarCircuit(ground: Ground): Ribbon[] {
  const loop = loopRows()
  const [out, , exitZ] = loop[steps].centre
  const straight = (x: number, from: number, to: number, count: number, half = lane) =>
    sample(count, t => row(x, 0, from + (to-from)*t, half))
  const roads: Ribbon[] = [
    { id: 'approach', rows: straight(0, end, -exitZ, 48), pier: 12 },
    { id: 'loop', rows: loop, pier: 0 },
    { id: 'exit', rows: sample(48, t => row(out, 0, exitZ - t*(end+exitZ),
      runoff - (runoff-lane)*smooth(Math.max(0, (t-.3)/.7)))), pier: 12 },
    { id: 'north', rows: bend((back+out)/2, -end, 1, (back-out)/2), pier: 32 },
    { id: 'return', rows: straight(back, -end, end, 96).map(r => ({ ...r, right: [-1,0,0] })), pier: 12 },
    { id: 'south', rows: bend(back/2, end, -1, back/2), pier: 24 },
  ]
  for (const { x, degrees } of jumps) {
    roads.push({ id: 'jump' + degrees, rows: takeoff(x, degrees*RAD), pier: 16 })
    roads.push({ id: 'land' + degrees, rows: straight(x, lip + 1, -308, 96, 14), pier: 12 })
  }
  // A level junction against the inside edge of the straight lets a driver
  // turn off the common launch apron and line up with the amber stripe.
  roads.push({ id: 'apron', rows: straight(-67, 234, 188, 12, 55), pier: 6 })
  const toe = Math.min(ground(-94, 388), ground(-58, 388), ground(-76, 388)) - 1
  roads.push({ id: 'access', pier: 8, rows: sample(48, t => {
    const u = 1-t
    return row(-76, toe*u*u, 388-154*t, 18, Math.atan(-2*toe*u/154))
  }) })
  return roads
}

/** Shared indices along and across the track let Rapier discard internal
 * edge contacts. Keep the loop separate from vertical fascias and piers. */
export function roadMesh(roads: readonly Ribbon[]) {
  const vertices: number[] = [], indices: number[] = []
  const corners = new Map<string, number>()
  function vertex(p: Point) {
    const key = p.map(v => Math.round(v * 1e4)).join(',')
    const old = corners.get(key)
    if (old !== undefined) return old
    const id = vertices.length / 3
    vertices.push(...p)
    corners.set(key, id)
    return id
  }
  for (const { rows } of roads) {
    let a = -1, b = -1
    for (const r of rows) {
      const left = vertex(offset(r, -r.half)), right = vertex(offset(r, r.half))
      if (a >= 0) indices.push(a, b, right, a, right, left)
      a = left
      b = right
    }
  }
  return { vertices: new Float32Array(vertices), indices: new Uint32Array(indices) }
}
