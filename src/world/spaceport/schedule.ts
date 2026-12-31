import { CATCH, portPose, STAND } from './flight'

/** Seconds on the synchronized room clock. Watch two exchanges the towers.
 * A ship stays for five minutes. The approach starts above the draw range. */
export const PERIOD = 1200
const catches = [0, 180, 390, 600, 780, 990] as const
const mod = (t: number) => ((t % PERIOD) + PERIOD) % PERIOD
export type Tower = 0 | 1

export function portTime(roomSeconds: number, seed: number) {
  // Reduce before applying the seed offset. Never scale the epoch by a changing rate.
  return mod(mod(roomSeconds) + (seed >>> 0) % PERIOD)
}

export function sinceCatch(clock: number, tower: Tower) {
  let age = PERIOD
  for (let i = tower; i < catches.length; i += 2) {
    age = Math.min(age, mod(clock - catches[i] + 60) - 60)
  }
  return age
}

export function flightAt(clock: number, tower: Tower, site?: FlightSite) {
  const age = sinceCatch(clock, tower)
  const phase = age < 0 ? .46 * Math.max(0, 1 + age / 40)
    : age < 30 ? .46 + age / 100
    : age < 294 ? .76
    : age < 300 ? .76 + .04 * ((age - 294) / 6)
    : .8 + .2 * Math.min(1, (age - 300) / 16)
  const p = portPose(phase)
  // Continue the endpoint velocities. Both ends are out of sight when the
  // next flight takes the slot. Only the high, open carriage remains.
  if (age < -40) {
    const u = -40 - age
    p.y += (2 * 206 / 40) * u + .43 * u ** 3
  } else if (age > 316) {
    const u = Math.min(14, age - 316)
    p.y += (2 * 260 / 16) * u + 1.1 * u ** 3
  }
  const present = age < 330
  if (age > 320) p.thrust *= smooth((330 - age) / 10)
  const h = restHeight(age)
  const rest = h === CATCH ? 'caught' : h === STAND ? 'standing' : null
  let x=0, yaw=0
  if (site?.entry && age < -13) {
    const gate=site.entry, mount=site.mounts[tower]
    // Drift across the pad's skyline before turning down into the catch.
    // A cubic join leaves both position and velocity continuous at the turn.
    const u=Math.max(0,(age+36)/23)
    const weight=1-smooth(u)
    const progress=age < -36 ? 1-(age+43)*.008 : .944*weight-.184*u*(1-u)**2
    const dx=gate.x-mount.x, dz=gate.z-mount.z
    yaw=Math.atan2(dx,dz)*(1-smooth((age+30)/17))
    x=dx*progress
    p.z=dz*progress+p.z*(1-weight)
    const high=gate.y-(age+43)*3+3.3*Math.max(0,-49-age)**3
    p.y+=weight*(high-p.y)
  }
  p.y+=(site?.approachLift??0)*liftWeight(age)
  return { ...p, x, yaw, age, phase, present, rest }
}

export interface SitePoint { x: number; y: number; z: number }
export interface FlightSite {
  /** Unwrapped local coordinates, metres from the graded centre. */
  mounts: readonly [SitePoint, SitePoint]
  pads: readonly [SitePoint, SitePoint]
  town: SitePoint
  /** Clear of the tallest ground along both hopper legs. */
  cruiseY: number
  crossing?: { town: SitePoint; gate: SitePoint; tangent: SitePoint }
  entry?: SitePoint
  approachLift?: number
}

const smooth = (u: number) => {
  const v = Math.min(1, Math.max(0, u))
  return v * v * (3 - 2 * v)
}

// Cross the ridge at altitude, then descend vertically over the apron.
export const liftWeight=(age:number)=>smooth((age+37)/9)*smooth((-age-8)/7)

/** First rise vertically, then cross at altitude, then set down feet first.
 * On the second leg use the next tower, so the watch boundary is a hold. */
export function hopperLeg(clock: number, site: FlightSite) {
  let age = PERIOD, tower: Tower = 0
  for (let i = 0; i < catches.length; i++) {
    const d = mod(clock - catches[i])
    if (d < age) { age = d; tower = (i % 2) as Tower }
  }
  const outbound = age < 124
  const a = outbound ? site.pads[tower] : site.town
  const b = outbound ? site.town : site.pads[1 - tower]
  const t = age - (outbound ? 42 : 124)
  return { a, b, t }
}

export function parkedPad(clock: number, site: FlightSite) {
  const { a, b, t } = hopperLeg(clock, site)
  return t < 0 ? a : t >= 28 ? b : null
}

/** Two Hermite arcs share a sideways velocity at the canyon. The town
 * image for the return can differ from the direct route across the seam. */
export function crossingPoint(site: FlightSite, pad: SitePoint, u: number) {
  const {town,gate,tangent}=site.crossing!
  const first=u<.5, v=first?2*u:2*u-1
  const a=first?town:gate, b=first?gate:pad
  const f=smooth(v), g=first?v*v*(v-1):v*(1-v)*(1-v)
  return {x:a.x+(b.x-a.x)*f+tangent.x*g,z:a.z+(b.z-a.z)*f+tangent.z*g}
}

export function hopperAt(clock: number, site: FlightSite) {
  const { a, b, t } = hopperLeg(clock, site)
  // Exact pad coordinates while parked, including at the instant of
  // touchdown. The return arc may use another image of the same town.
  if (t<=0 || t>=28) return {...(t<=0?a:b), thrust:0, parked:t<0 || t>=28}
  const lift = smooth(t / 6), across = smooth((t - 5) / 18), land = smooth((t - 22) / 6)
  const crossing = a===site.town && site.crossing
  const point = crossing ? crossingPoint(site,b,Math.max(0,Math.min(1,(t-5)/18))) :
    {x: a.x + (b.x - a.x) * across, z: a.z + (b.z - a.z) * across}
  const height = crossing ? crossing.gate.y : site.cruiseY
  return {
    ...point,
    y: a.y + (height - a.y) * lift + (b.y - height) * land,
    thrust: smooth(t / 2) * smooth((28 - t) / 2) * (1 - .65 * smooth((t - 3) / 5) * smooth((25 - t) / 5)),
    parked: false,
  }
}

/** No dynamic pose is needed to tell physics that a stationary hull has left. */
export function parkedHeight(clock: number, tower: Tower) {
  return restHeight(sinceCatch(clock, tower))
}

function restHeight(t: number) {
  return t >= 0 && t < 5 ? CATCH : t >= 17 && t < 300 ? STAND : null
}
