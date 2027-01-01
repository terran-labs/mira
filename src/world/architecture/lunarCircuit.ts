/** Coordinates in the station frame, in metres. The approach heads along negative Z. */
export type Point = [number, number, number]
export interface Section {
  centre: Point
  right: Point
  up: Point
  half: number
  /** Height above the flat central lane at either edge. */
  shoulder?: number
  rim?: Section[]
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
  { x: -44, degrees: 8, radius: 60, start: 102 },
  { x: -76, degrees: 16, radius: 60, start: 120 },
  { x: -108, degrees: 26, radius: 90, start: 146 },
] as const
const lane = 11
export const flatFraction = .8
// Spread the descending lane into a runoff. Leave a clear slot between
// the two feet even at full width.
const runoff = 17
const end = 208
const northRadius = 120
const bankHalf = 16
export const landingEnd = -532
const lip = 76
const ramp = 46, radius = 50
export const loopLength = TAU*radius + ramp
const steps = 640

export function offset({ centre: p, right: r, up: u, shoulder, half }: Section, side: number, lift = 0): Point {
  if (shoulder) lift += shoulder * Math.max(0, (Math.abs(side)/half - flatFraction)/(1-flatFraction))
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
      shoulder: .8 * Math.min(1, i/24, (steps-i)/24),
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
    // Roll in before the apex and release the camber over a longer
    // distance on the faster departure.
    const arc = Math.PI * radius
    const roll = RAD * 54 * smooth(Math.min(1, t*arc/78, (1-t)*arc/185))
    const a = Math.cos(roll), b = Math.sin(roll)
    return {
      centre: [x - radius*c, 0, z - radius*s], half: bankHalf + (dir > 0 ? 8*smooth(Math.min(1, 4*t)) : 0),
      right: [a*c, -b, a*s], up: [b*c, a, b*s],
    }
  })
}

/** Fast traffic climbs the outer lane. Sweep a rising lip continuously
 * across the apex and spread it onto the return straight. Profile stations
 * run from the white seam to the outside fascia. */
function outerLane(bend: Section[], straight: Section[]) {
  const last = bend.length - 1
  const rows = [...bend, ...straight.slice(1, 45)]
  rows.forEach((r, i) => {
    const angle = Math.PI * Math.min(1, i/last)
    const c = Math.cos(angle), s = Math.sin(angle)
    const extra = 42*RAD * Math.min(1, i/30, Math.max(0, (last-i)/65))
    const width = 32 * Math.min(1, i/16, (rows.length-1-i)/44)
    const roll = Math.asin(-r.right[1])
    let centre = offset(r, -r.half)
    r.rim = [{ centre, right: r.right, up: r.up, half: 0 }]
    for (let j = 1; j <= 8; j++) {
      const a = roll + extra * Math.min(1, (j-.5)/4)
      const h = Math.cos(a), v = Math.sin(a)
      const right: Point = [h*c, -v, h*s]
      centre = [centre[0]-right[0]*width/8, centre[1]+v*width/8, centre[2]-right[2]*width/8]
      r.rim.push({ centre, right, up: [v*c, h, v*s], half: 0 })
    }
  })
}

/** The lip ends tangent to the last eight metres. Short shots land on the
 * apron below, with no vertical face to strike on the far side of a gap. */
function takeoff(x: number, angle: number, radius: number): Section[] {
  const toe = lip + radius*Math.sin(angle) + 8*Math.cos(angle)
  const rows = sample(16, t => row(x, 0, 188 + (toe-188)*t, 14))
  for (let i = 1; i <= 48; i++) {
    const p = angle * i/48
    rows.push(row(x, radius*(1-Math.cos(p)), toe-radius*Math.sin(p), 14, p))
  }
  rows.push(row(x, radius*(1-Math.cos(angle)) + 8*Math.sin(angle), lip, 14, angle))
  return rows
}

export type Ground = (x: number, z: number) => number
// The entrance sweeps around the outside of the southern banking. Keep
// the first straight long enough to line up on dust before the bend.
export const entrance = { x: 296, z: 484, half: 18 }
const apronX = -76, turnRadius = 130
const lead = entrance.x - apronX - turnRadius
const arc = turnRadius * Math.PI / 2
const length = lead + arc + entrance.z - turnRadius - end

export function entrancePath(t: number) {
  const d = length*t
  const angle = Math.max(0, Math.min(Math.PI/2, (d-lead)/turnRadius))
  const c = Math.cos(angle), s = Math.sin(angle)
  const x = entrance.x - Math.min(d, lead) - turnRadius*s
  const z = entrance.z - turnRadius*(1-c) - Math.max(0, d-lead-arc)
  return { x, z, c, s }
}

function driveUp(ground: Ground): Ribbon {
  const { x, z, half } = entrance
  let toe = Infinity
  // Sink the full leading edge, including the two corners of the fascia.
  for (let i = -10; i <= 10; i++) toe = Math.min(toe, ground(x, z + i*half/10) - .55)
  // A short climb needs an earlier rise to clear nearby crater lips.
  // Limit the starting slope on bigger climbs and ease into a flat crest.
  const power = Math.min(5, Math.max(2, .18*length / -toe))
  // For steeper sites reduce the entry grade, spreading the rise into
  // the middle of the climb. Both profiles have zero slope on the apron.
  const ease = Math.max(0, 2 - .18*length / -toe)
  return { id: 'access', pier: 16, rows: sample(128, t => {
    const { x, z, c, s } = entrancePath(t)
    const y = toe * (1-t)**power * (1+ease*t)
    const grade = -toe * (1-t)**(power-1) * (power*(1+ease*t) - ease*(1-t)) / length
    const pitch = Math.atan(grade)
    const h = Math.sin(pitch)
    return { centre: [x, y, z], right: [s, 0, -c], up: [h*c, Math.cos(pitch), h*s], half }
  }) }
}

export function lunarCircuit(ground: Ground): Ribbon[] {
  const loop = loopRows()
  const [out, , exitZ] = loop[steps].centre
  const back = out + 2*northRadius
  const straight = (x: number, from: number, to: number, count: number, half = lane) =>
    sample(count, t => row(x, 0, from + (to-from)*t, half))
  const roads: Ribbon[] = [
    { id: 'approach', rows: straight(0, end, -exitZ, 48).map((r, i) =>
      ({ ...r, half: lane + (bankHalf-lane)*smooth(Math.max(0, Math.min(1, (22-i)/16))) })), pier: 12 },
    { id: 'loop', rows: loop, pier: 0 },
    { id: 'exit', rows: sample(48, t => row(out, 0, exitZ - t*(end+exitZ),
      runoff - (runoff-bankHalf)*smooth(Math.max(0, (t-.3)/.7)))), pier: 12 },
    { id: 'north', rows: bend((back+out)/2, -end, 1, (back-out)/2), pier: 32 },
    { id: 'return', rows: straight(back, -end, end, 96, bankHalf).map((r, i) =>
      ({ ...r, half: bankHalf + 8*smooth(Math.max(0, 1-i/40)), right: [-1,0,0] })), pier: 12 },
    { id: 'south', rows: bend(back/2, end, -1, back/2), pier: 24 },
  ]
  outerLane(roads.find(r => r.id === 'north')!.rows, roads.find(r => r.id === 'return')!.rows)
  for (const { x, degrees, radius } of jumps) {
    roads.push({ id: 'jump' + degrees, rows: takeoff(x, degrees*RAD, radius), pier: 16 })
    const apron = straight(x, lip + 1, landingEnd, 152, 14)
    // Meet each flight on a downslope, easing back to level before
    // the long rollout. The highest flight needs an elevated knuckle.
    for (const r of apron) {
      const distance = lip - r.centre[2]
      const high = degrees === 26, low = degrees === 8
      const span = high ? 125 : low ? 44 : 90
      const amplitude = high ? 14 : low ? 2.5 : 5
      const t = (distance - (high ? 303 : low ? 20 : 120)) / span
      if (high && Math.abs(t) >= 1) continue
      const phase = Math.PI * (high ? t : Math.min(1, Math.max(0, t)))
      r.centre[1] = amplitude * (Math.cos(phase) + (high ? 1 : -1))
      const pitch = Math.atan(-amplitude*Math.PI*Math.sin(phase)/span)
      r.up = [0, Math.cos(pitch), Math.sin(pitch)]
    }
    roads.push({ id: 'land' + degrees, rows: apron, pier: 12 })
  }
  // A level junction against the inside edge of the straight lets a driver
  // turn off the common launch apron and line up with the amber stripe.
  roads.push({ id: 'apron', rows: straight(-69, 208, 188, 8, 53), pier: 6 })
  roads.push(driveUp(ground))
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
  // Short facets across a twisting bank keep its triangle normals close
  // to the design roll, including on the flared departure.
  const bank = Array.from({ length: 10 }, (_, j) => 2*j/9-1)
  for (const { rows, id } of roads) {
    // The centre is a single panel so a tyre following the stripe never
    // tracks along a lengthwise seam. The two wings carry the shoulders.
    const sides = id === 'loop' ? [-1, -flatFraction, flatFraction, 1]
      : ['north', 'south', 'return', 'approach', 'exit'].includes(id) ? bank : [-1, 1]
    let prev: number[] = [], outer: number[] = []
    for (const r of rows) {
      const curr: number[] = []
      for (let j = 0; j < sides.length; j++) {
        curr.push(vertex(offset(r, r.half * sides[j])))
        if (prev.length && j > 0) indices.push(prev[j-1], prev[j], curr[j], prev[j-1], curr[j], curr[j-1])
      }
      if (r.rim) {
        const next = r.rim.map(p => vertex(p.centre))
        for (let j = 1; outer.length && j < next.length; j++) {
          // One triangle at the tapered ends, two everywhere else.
          if (outer[j] !== outer[j-1]) indices.push(outer[j], outer[j-1], next[j-1])
          if (next[j] !== next[j-1]) indices.push(outer[j], next[j-1], next[j])
        }
        outer = next
      }
      prev = curr
    }
  }
  return { vertices: new Float32Array(vertices), indices: new Uint32Array(indices) }
}
