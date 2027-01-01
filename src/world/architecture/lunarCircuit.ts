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
  { x: -76, degrees: 8, radius: 60, start: 125, lip: 76, gap: 7, direction: -1 },
  { x: -288, degrees: 16, radius: 60, start: -168, lip: -104, gap: 14, direction: 1 },
  { x: -394, degrees: 26, radius: 90, start: 161, lip: 76, gap: 17, direction: -1 },
] as const
const lane = 11
export const flatFraction = .8
// Spread the descending lane into a runoff. Leave a clear slot between
// the two feet even at full width.
const runoff = 17
const end = 208
const northRadius = 120
const weave = 54
export function raceLanes(loop = loopRows()) {
  const back = loop[steps].centre[0]+2*northRadius
  return { back, crossing: back-weave }
}
const bankHalf = 16
export const landingEnd = -410
export const bridge = { start: 56, length: 22, count: 2, half: 7, travel: 11 }
export const sweeper = { z: -78, radius: 18, hub: 2.7 }
export const recovery = { x: -350, z: 44, half: 14, radius: 86, turn: 332 }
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

/** The last eight metres are tangent to the launch arc. The gap starts
 * at the lip itself. No triangles, piers or guard rails span it. */
function takeoff({ x, degrees, radius, lip, direction }: typeof jumps[number]): Section[] {
  const angle = degrees*RAD
  const toe = lip - direction*(radius*Math.sin(angle) + 8*Math.cos(angle))
  const from = direction < 0 ? 188 : -208
  const rows = sample(16, t => row(x, 0, from + (toe-from)*t, 14))
  for (let i = 1; i <= 48; i++) {
    const p = angle * i/48
    rows.push(row(x, radius*(1-Math.cos(p)), toe+direction*radius*Math.sin(p), 14, p))
  }
  rows.push(row(x, radius*(1-Math.cos(angle)) + 8*Math.sin(angle), lip, 14, angle))
  if (direction > 0) for (const r of rows) {
    r.right = [-1,0,0]
    r.up = [0, r.up[1], -r.up[2]]
  }
  return rows
}

/** A pair of opposite turns. Both curvature and bank vanish at the
 * joins, so the bridge abutments and the landing zones are level. */
function chicane(x: number, shift: number, z: number, run: number, half: number) {
  return sample(72, t => {
    const phase = TAU*t
    const dx = shift*(1-Math.cos(phase))
    const length = Math.hypot(dx, run)
    const c = -run/length, s = dx/length
    const roll = 17*RAD*Math.sign(c*shift)*Math.sin(phase)
    const a = Math.cos(roll), b = Math.sin(roll)
    return {
      centre: [x + shift*(t-Math.sin(phase)/TAU), 0, z+run*t], half,
      right: [a*c, -b, a*s], up: [b*c, a, b*s],
    }
  })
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

/** From between the jumps, pass under the apron, turn back and
 * roll off the grade before joining the shared launch apron. */
function returnRamp(ground: Ground): Ribbon {
  const { x, z, half } = recovery
  let toe = Infinity
  for (let i = -half; i <= half; i++) toe = Math.min(toe, ground(x+i,z)-.6)
  const { turn, radius } = recovery
  const lead = turn-z, arc = Math.PI*radius
  const run = lead+arc+turn-end
  return { id: 'recovery', pier: 16, rows: sample(160, t => {
    const d = run*t
    const angle = Math.max(0, Math.min(Math.PI, (d-lead)/radius))
    const c = Math.cos(angle), s = Math.sin(angle)
    const grade = -toe/(run*.9)
    const remaining = run-d, crest = .2*run
    const y = remaining < crest ? -grade*remaining**2/(2*crest) : toe+grade*d
    const pitch = Math.atan(grade*Math.min(1, remaining/crest))
    const h = Math.sin(pitch)
    return {
      centre: [x+radius*(1-c), y, z+Math.min(lead,d)+radius*s-Math.max(0,d-lead-arc)],
      half, right: [-c,0,s], up: [-s*h, Math.cos(pitch), -c*h],
    }
  }) }
}

export function lunarCircuit(ground: Ground): Ribbon[] {
  const loop = loopRows()
  const [out, , exitZ] = loop[steps].centre
  const { back, crossing } = raceLanes(loop)
  const straight = (x: number, from: number, to: number, count: number, half = lane) =>
    sample(count, t => row(x, 0, from + (to-from)*t, half))
  const roads: Ribbon[] = [
    { id: 'approach', rows: straight(0, end, -exitZ, 48).map((r, i) =>
      ({ ...r, half: lane + (bankHalf-lane)*smooth(Math.max(0, Math.min(1, (22-i)/16))) })), pier: 12 },
    { id: 'loop', rows: loop, pier: 0 },
    { id: 'exit', rows: sample(48, t => row(out, 0, exitZ - t*(end+exitZ),
      runoff - (runoff-bankHalf)*smooth(Math.max(0, (t-.3)/.7)))), pier: 12 },
    { id: 'north', rows: bend((back+out)/2, -end, 1, (back-out)/2), pier: 32 },
    { id: 'return', rows: straight(back, -end, -52, 64, bankHalf).map((r, i) =>
      ({ ...r, half: bankHalf + 8*smooth(Math.max(0, 1-i/40)), right: [-1,0,0] })), pier: 12 },
    { id: 'weave-in', rows: chicane(back, -weave, -52, bridge.start+52, bankHalf), pier: 12 },
    { id: 'weave-out', rows: chicane(crossing, weave, bridge.start+bridge.count*bridge.length, end-bridge.start-bridge.count*bridge.length, bankHalf), pier: 12 },
    { id: 'south', rows: bend(back/2, end, -1, back/2), pier: 24 },
  ]
  outerLane(roads.find(r => r.id === 'north')!.rows, roads.find(r => r.id === 'return')!.rows)
  for (const jump of jumps) {
    const { x, degrees, lip, direction, gap } = jump
    roads.push({ id: 'jump' + degrees, rows: takeoff(jump), pier: 16 })
    const to = degrees === 8 ? -52 : degrees === 16 ? 188 : landingEnd
    const rows = straight(x, lip+direction*gap, to, degrees === 26 ? 128 : 80, 14)
    if (direction > 0) for (const r of rows) r.right = [-1,0,0]
    roads.push({ id: 'land' + degrees, rows, pier: 16 })
  }
  // The short flight leads into a second lap. Turn west to come back
  // along the middle jump in the opposite direction. The high jump has
  // its own long clear landing for low gravity.
  roads.push({ id: 'weave-west', rows: chicane(-76, -46, -52, -156, 14), pier: 12 })
  const west = bend(-205, -208, 1, 83)
  for (const r of west) {
    r.centre[0] = -410-r.centre[0]
    r.right = [r.right[0], -r.right[1], -r.right[2]]
    r.up[0] *= -1
    r.half = 14
  }
  roads.push({ id: 'west', rows: west, pier: 24 })
  roads.push({ id: 'apron', rows: straight(-212, end, 188, 8, 196), pier: 6 })
  roads.push(driveUp(ground), returnRamp(ground))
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
      : id.startsWith('weave') || ['north', 'south', 'west', 'return', 'approach', 'exit'].includes(id) ? bank : [-1, 1]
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
