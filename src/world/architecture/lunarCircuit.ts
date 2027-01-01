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
  { x: -370, degrees: 7, start: 12, lip: -38, gap: 6, direction: -1 },
  { x: -210, degrees: 9, start: 0, lip: 50, gap: 8, direction: 1 },
] as const
const lane = 11
export const flatFraction = .55
export const bowl = [-1, -.85, -.7, -flatFraction, -.18, .18, flatFraction, .7, .85, 1]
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
export const bridge = { start: 56, length: 22, count: 2, half: 8.5, travel: 11 }
export const sweeper = { z: -78, radius: 18, hub: 2.7 }
const ramp = 46, radius = 50
export const loopLength = TAU*radius + ramp
const steps = 640

export function offset({ centre: p, right: r, up: u, shoulder, half }: Section, side: number, lift = 0): Point {
  if (shoulder) lift += shoulder * Math.max(0, (Math.abs(side)/half - flatFraction)/(1-flatFraction))**2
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
    const c = Math.cos(Math.PI*t), s = Math.sin(Math.PI*t)
    // Equal run-in and release for racing either way.
    const arc = Math.PI * radius
    const roll = RAD * 61 * smooth(Math.min(1, t*arc/126, (1-t)*arc/126))
    const a = Math.cos(roll), b = Math.sin(roll)
    return {
      centre: [x - radius*c, 0, z - dir*radius*s], half: bankHalf + (dir > 0 ? 8*smooth(Math.min(1, 4*t)) : 0),
      right: [dir*a*c, -dir*b, a*s], up: [b*c, a, dir*b*s],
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

// Each end of the flight is the other direction's launch ramp. Keep the
// last eight metres tangent to the arc so both axles leave at the same pitch.
function flight({ x, degrees, gap, lip, direction }: typeof jumps[number], from: number, to: number): Ribbon[] {
  const angle = degrees*RAD, radius = 75
  const width = radius*Math.sin(angle) + 8*Math.cos(angle)
  return [1, -1].map(sign => {
    const edge = sign > 0 ? lip : lip + direction*gap
    const toe = edge - sign*direction*width
    const start = sign > 0 ? from : to
    const rows = sample(48, t => row(x, 0, start+(toe-start)*t, bankHalf))
    for (let i = 1; i <= 32; i++) {
      const p = angle*i/32
      rows.push(row(x, radius*(1-Math.cos(p)), toe+sign*direction*radius*Math.sin(p), bankHalf, sign*p))
    }
    rows.push(row(x, radius*(1-Math.cos(angle))+8*Math.sin(angle), edge, bankHalf, sign*angle))
    if (direction > 0) for (const r of rows) {
      r.right = [-1,0,0]
      r.up = [0,r.up[1],-r.up[2]]
    }
    if (sign < 0) rows.reverse()
    return { id: (sign > 0 ? 'jump' : 'land') + degrees, rows, pier: 16 }
  })
}

const west = -370
const south = 416
const turn = 124
const crossingEnd = bridge.start + bridge.count*bridge.length
export const entrance = { x: raceLanes().crossing, z: 348 }
export const recovery = { x: west, z: 348 }
export const gateHalfLength = 32
export const gateHeight = .065

/** A flat, open-sided stretch at the bottom of each dip. The ramps meet
 * the regolith and the high road with zero pitch. Pitch and bank rotate
 * about independent axes so the tyres see the same normal as the deck. */
function basin(ground: Ground): Ribbon[] {
  const back = entrance.x
  const arc = turn*Math.PI/2
  const span = back-west-2*turn
  const start = south-entrance.z
  const between = 2*(start+arc)+span
  const gates = [entrance,recovery].map(p => ground(p.x+20,p.z)+gateHeight)
  const decks: Ribbon[] = []
  // Distance is measured from the east gate. The two gates are level
  // with their own patch of dust even across a sloping crater floor.
  function section(id: string, first: number, last: number, count: number) {
    decks.push({ id, pier: 16, rows: sample(count, t => {
      const d = first+(last-first)*t
      const east = d <= between/2
      const local = east ? d : between-d
      const a = Math.max(0, Math.min(Math.PI/2, (local-start)/turn))
      const corner = Math.min(local, start)
      const c = Math.cos(a), s = Math.sin(a)
      const x = (east ? back : west) + (east ? -1 : 1) *
        (turn*(1-c)+Math.max(0,local-start-arc))
      let z = entrance.z+corner+turn*s
      // A level runout lets the rear axle clear the moving joint
      // before gravity has to pull the car into the descending ramp.
      const run = entrance.z-crossingEnd-gateHalfLength-16
      const f = Math.max(0, Math.min(1, (Math.abs(local)-gateHalfLength)/run))
      const low = gates[east ? 0 : 1]
      const pitch = Math.atan(-low*6*f*(1-f)/run*Math.sign(local)*(east ? 1 : -1))
      let roll = 38*RAD*Math.sin(2*a)**2
      let nx = east ? -c : c, nz = -s
      // Carry a broad S through the southern straight. The fourth
      // power gives zero slope and curvature at each end.
      if (local > start+arc) {
        const phase = Math.PI*(d-start-arc)/span
        const sin = Math.sin(phase), cos = Math.cos(phase)
        z -= 40*sin**4
        const dz = -160*Math.PI/span*sin**3*cos
        nz = -1/Math.hypot(1,dz)
        nx = nz*dz
        roll = 14*RAD*sin**2*(3*cos**2-sin**2)
      }
      const b = Math.cos(roll), h = Math.sin(roll)
      const px = -nz*Math.sin(pitch), pz = nx*Math.sin(pitch), py = Math.cos(pitch)
      return {
        centre: [x, low*(1-smooth(f)), z], half: bankHalf,
        right: [b*nx-h*px, -h*py, b*nz-h*pz], up: [h*nx+b*px,b*py,h*nz+b*pz],
        shoulder: 3*smooth(Math.min(1, f*3)),
      }
    }) })
  }
  const length = entrance.z-crossingEnd
  section('access', -length, start, 128)
  section('south', start, between-start, 272)
  section('recovery', between-start, between+length, 128)
  return decks
}

export function lunarCircuit(ground: Ground): Ribbon[] {
  const loop = loopRows()
  const [out, , exitZ] = loop[steps].centre
  const { back } = raceLanes(loop)
  const north = bend((back+out)/2, -end, 1, northRadius)
  const returning = sample(64, t => ({
    ...row(back, 0, -end+(end-52)*t, bankHalf + 8*smooth(Math.max(0,1-t*1.6))),
    right: [-1,0,0] as Point,
  }))
  const western = bend(west+105, -end, 1, 105)
  for (const r of western) r.half = bankHalf
  const roads: Ribbon[] = [
    { id: 'approach', rows: sample(64, t => row(0, 0, end-t*(end+exitZ),
      lane+(bankHalf-lane)*smooth(1-t))), pier: 12 },
    { id: 'loop', rows: loop, pier: 0 },
    { id: 'exit', rows: sample(64, t => row(out, 0, exitZ-t*(end+exitZ),
      runoff-(runoff-bankHalf)*smooth(t))), pier: 12 },
    { id: 'north', rows: north, pier: 32 },
    { id: 'return', rows: returning, pier: 12 },
    { id: 'weave-in', rows: chicane(back, -weave, -52, bridge.start+36, bankHalf), pier: 12 },
    { id: 'bridge-in', rows: sample(8,t => ({
      ...row(entrance.x,0,bridge.start-16+16*t,bankHalf), right: [-1,0,0] as Point,
    })), pier: 8 },
    ...basin(ground),
    ...flight(jumps[0], crossingEnd, -end),
    { id: 'west', rows: western, pier: 24 },
    { id: 'weave-west', rows: chicane(west+210,-50,-end,120,bankHalf), pier: 12 },
    ...flight(jumps[1], 120-end, end),
    { id: 'hook', rows: bend(-105,end,-1,105), pier: 24 },
  ]
  for (const { id, rows } of roads) rows.forEach((r,i) => {
    const t = i/(rows.length-1)
    if (id === 'loop') return
    let height = 3
    if (id === 'approach') height *= 1-smooth(t)
    if (id === 'exit') height *= smooth(t)
    // Give the rotor tips clearance and flatten the two bridge seams.
    if (id === 'return') height *= smooth(Math.min(1, Math.max(0,1.6-2*t)))
    if (id === 'bridge-in') height = 0
    if (id === 'weave-in') height *= Math.sin(Math.PI*t)**2
    if (id === 'access') r.shoulder = (r.shoulder ?? 0)*smooth(Math.min(1,t*6))
    r.shoulder ??= height
  })
  outerLane(north,returning)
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
  for (const { rows } of roads) {
    const sides = bowl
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
