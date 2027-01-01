import { wrapDistance } from '../../../shared/wrap'
import type { TerrainData } from '../terrain/generate'

/** Dry radius around a landing, apart from the sea (checked by height).
 * Bound every river segment, including the length between samples. */
export function inlandClearance(data: Pick<TerrainData,'size'|'lava'|'caves'|'caverns'>, at: {x:number;z:number}) {
  const {size,lava} = data
  let distance = size/2
  function include(p: {x:number;z:number}, radius:number) {
    distance = Math.min(distance,wrapDistance(p.x,p.z,at.x,at.z,size)-radius)
  }
  if(lava.lake)include(lava.lake,lava.lake.radius)
  for(const pool of lava.pools)include(pool,pool.radius)
  for(const river of lava.rivers) {
    if(river.source)include(river.source,river.source.radius)
    include(river.pool,river.pool.radius)
    let previous = river.points[0]
    for(const point of river.points) {
      include(point,river.width+Math.hypot(point.x-previous.x,point.z-previous.z))
      previous = point
    }
  }
  for(const cave of data.caves ?? [])if(cave.poolRadius>0)include({x:cave.poolX,z:cave.poolZ},cave.poolRadius)
  for(const cave of data.caverns ?? []) {
    const pool = cave.magmaPool ?? cave.mineralPool
    if(pool)include(pool,2*pool.radius) // Includes the fan spreading out of a spring.
  }
  return distance
}

/** Fraction of a vertical body interval below the liquid surface. */
export function submergedFraction(bottom:number,top:number,surface:number):number {
  if(!Number.isFinite(bottom)||!Number.isFinite(top)||!Number.isFinite(surface)||top<=bottom)return 0
  if(surface<=bottom)return 0
  if(surface>=top)return 1
  return (surface-bottom)/(top-bottom)
}
/** Beer-Lambert transmittance at depth or along a viewing ray, in metres. */
export function waterTransmission(distance:number,extinction=.085):number {
  if(distance<=0||extinction<=0)return 1
  return Math.exp(-extinction*distance)
}
/**
 * Least light reaching any depth a vehicle can be at, as a fraction of the light just under the
 * surface. Real water goes dark; this is a game, and the bed must stay drivable, so the falloff
 * is physical near the top and levels out here.
 */
export const UNDERWATER_LIGHT_FLOOR = .5

export interface UnderwaterSettings {
  /** water.underBrightness: scales the light in the water (1 ships). */
  brightness: number
  /** water.underVisibility: metres at which a tenth of an object's own colour survives. */
  visibility: number
  /** 1 at noon, lower at night: the light that falls on the surface. */
  daylight: number
  /** The planet's shallow and deep water colours, linear. */
  shallow: readonly [number, number, number]
  deep: readonly [number, number, number]
  /** The depth zones' scattered light (water.depthZones), linear; TROPICAL_SCATTER when absent. */
  scatter?: UnderwaterScatter
}
export const UNDERWATER_DEFAULTS: UnderwaterSettings = { brightness: 1, visibility: 38, daylight: 1, shallow: [.028, .55, .51], deep: [.003, .035, .12] }

/** Scattered light in the sunlit shallows, the twilight band and the abyss, linear, before the light's gain. */
export interface UnderwaterScatter {
  shallow: readonly [number, number, number]
  middle: readonly [number, number, number]
  abyss: readonly [number, number, number]
}
/** A tropical sea's: bright green-cyan in the sunlit shallows. */
export const TROPICAL_SCATTER: UnderwaterScatter = { shallow: [.045, .76, .66], middle: [.016, .18, .66], abyss: [.025, .031, .17] }
/** Mire's green shallows deepen through jade into dark teal (#1816). */
export const MIRE_SCATTER: UnderwaterScatter = { shallow: [.105, .57, .34], middle: [.026, .255, .18], abyss: [.009, .073, .065] }
/**
 * A cold freshwater lake's (#762, #1328): clear sunlit glacial emerald-teal to slate-teal,
 * distinctly cooler and more mineral than tropical reef cyan while staying brightly readable at
 * high noon under Alpine's lower scene exposure.
 */
export const GLACIAL_SCATTER: UnderwaterScatter = { shallow: [.14, .58, .54], middle: [.055, .24, .30], abyss: [.02, .10, .16] }
/** A cold freshwater lake's own water colours, linear (UnderwaterSettings shallow and deep). */
export const GLACIAL_WATER: { shallow: readonly [number, number, number]; deep: readonly [number, number, number] } = {
  shallow: [.10, .42, .39], deep: [.016, .085, .13],
}

/**
 * Reference daytime tone-mapping exposure (Tropic noon ~0.21). Worlds with lower daytime
 * `sky.exposure` (e.g. Alpine `0.2`, dropping to ~0.14 at noon under auto-exposure) lift
 * underwater scatter and underside radiance so high-noon water never crushes to black, while
 * Tropic (~0.21) and night (>0.21) remain unchanged at 1.
 */
export const UNDERWATER_REF_EXPOSURE = 0.21
export function underwaterExposureScale(exposure: number | undefined): number {
  if (typeof exposure !== 'number' || !Number.isFinite(exposure) || exposure <= 0) return 1
  return Math.min(2.5, Math.max(1, UNDERWATER_REF_EXPOSURE / exposure))
}

/**
 * What the water looks like at a depth below its surface. `transmission` is the share of the
 * sun and sky reaching that depth (scales the lights), `extinction` the fog's per-metre loss
 * along a sight line, and red, green and blue the colour the water itself glows with: the
 * planet's shallow colour near the top, leaning to its deep colour lower down, lit by however
 * much light gets there.
 */
const INV_3 = 1 / 3
const INV_30 = 1 / 30
const INV_TWILIGHT_SPAN = 1 / 12
const INV_ABYSS_SPAN = 1 / 14
const INV_UNDERWATER_RAMP = 1 / .45
const INV_AMBIENT_SPAN = 1 / 0.45
const INV_DIRECT_SPAN = 1 / 0.12

export function depthRamp(depth: number, start: number, end: number): number {
  if (!Number.isFinite(depth) || depth <= start) return 0
  if (depth >= end) return 1
  const t = (depth - start) / (end - start)
  return t * t * (3 - 2 * t)
}

export function underwaterLook(
  depth: number,
  s: UnderwaterSettings = UNDERWATER_DEFAULTS,
  out: { transmission: number; extinction: number; red: number; green: number; blue: number } = { transmission: 0, extinction: 0, red: 0, green: 0, blue: 0 },
  zones = 0,
) {
  const d = depth > 0 ? depth : 0
  // Light comes down roughly along the vertical: lose it at a third of the sight-line rate.
  const extinction = 2.3 / (s.visibility > 1 ? s.visibility : 1)
  const transmission = d > 0 ? UNDERWATER_LIGHT_FLOOR + (1 - UNDERWATER_LIGHT_FLOOR) * Math.exp(-extinction * d * INV_3) : 1
  const deepness = d > 0 ? 1 - Math.exp(-d * INV_30) : 0
  // Scattered light is a fraction of what arrives: 0.6 of it reads as bright, clear water.
  const brightness = s.brightness > 0 ? s.brightness : 0
  const daylight = s.daylight > 0 ? s.daylight : 0
  const gain = .6 * brightness * daylight * transmission
  const halfDeep = deepness * .5
  out.transmission = transmission
  out.extinction = extinction
  const s0 = s.shallow[0], s1 = s.shallow[1], s2 = s.shallow[2]
  out.red = (s0 + (s.deep[0] * 3 - s0) * halfDeep) * gain
  out.green = (s1 + (s.deep[1] * 3 - s1) * halfDeep) * gain
  out.blue = (s2 + (s.deep[2] * 3 - s2) * halfDeep) * gain
  if (zones > 0) {
    let twilight: number
    if (d <= 5) twilight = 0
    else if (d >= 17) twilight = 1
    else { const tt = (d - 5) * INV_TWILIGHT_SPAN; twilight = tt * tt * (3 - 2 * tt) }
    let abyss: number
    if (d <= 18) abyss = 0
    else if (d >= 32) abyss = 1
    else { const ta = (d - 18) * INV_ABYSS_SPAN; abyss = ta * ta * (3 - 2 * ta) }
    const shallow = 1 - twilight, middle = twilight - abyss
    out.transmission *= 1 - zones * (.42 * twilight + .34 * abyss)
    // Linear scattered light. Keep some of the planet's own hue at every depth.
    const mix = 0.88 * zones
    const sc = s.scatter ?? TROPICAL_SCATTER
    out.red += mix * (gain * (sc.shallow[0] * shallow + sc.middle[0] * middle + sc.abyss[0] * abyss) - out.red)
    out.green += mix * (gain * (sc.shallow[1] * shallow + sc.middle[1] * middle + sc.abyss[1] * abyss) - out.green)
    out.blue += mix * (gain * (sc.shallow[2] * shallow + sc.middle[2] * middle + sc.abyss[2] * abyss) - out.blue)
    out.extinction *= 1 + zones * (-.18 * shallow + .14 * middle + .3 * abyss)
  }
  return out
}

/** Relative luminance of a linear colour. */
export const luminance = (r: number, g: number, b: number) => .2126 * r + .7152 * g + .0722 * b

/** Vertical half extent of an oriented box. Quaternion is a unit world rotation. */
export function verticalHalfExtent(h:{x:number;y:number;z:number},q:{x:number;y:number;z:number;w:number}):number {
  return Math.abs(2*(q.x*q.y+q.w*q.z))*h.x+Math.abs(1-2*(q.x*q.x+q.z*q.z))*h.y+Math.abs(2*(q.y*q.z-q.w*q.x))*h.z
}
/** Underwater look against lens depth: eased over the first 0.45 m so it arrives with the camera. */
export function underwaterRamp(depth:number):number {
  if(!(depth>0))return 0
  if(depth>=.45)return 1
  const t=depth*INV_UNDERWATER_RAMP
  return t*t*(3-2*t)
}

/**
 * How much of its wake a vehicle makes, 0 to 1, from where its top is against the surface. The
 * owner, on v26.11.2204: "The wake should, of course, only be generated when my vehicle is at
 * the surface." A vehicle breaking the surface (top above it) makes its whole wake; one whose
 * top has gone under fades it out over half its own height, so a buggy (about 0.7 m of hull)
 * is wakeless by a third of a metre under, a tall hull a little deeper. The fade band is
 * bounded so a sliver of a collider never cuts it and a tower never drags it out.
 */
export function wakePresence(top: number, height: number, surface: number): number {
  if (!Number.isFinite(top) || !Number.isFinite(height) || !Number.isFinite(surface)) return 0
  const fade = Math.max(WAKE_FADE_MIN, Math.min(WAKE_FADE_MAX, height * .5))
  return Math.max(0, Math.min(1, 1 - (surface - top) / fade))
}
/** Bounds of the depth (m) over which a going-under wake fades. */
export const WAKE_FADE_MIN = .2, WAKE_FADE_MAX = 1
/**
 * Seconds over which a vehicle's shown wake follows wakePresence: a buggy bobbing with its top
 * at the surface, or a swell washing over it, eases its wake instead of flickering it.
 */
export const WAKE_EASE_SECONDS = .25
const INV_WAKE_EASE_SECONDS = 1 / WAKE_EASE_SECONDS
let lastWakeDt = -1, lastWakeK = 0
/** One step of that easing, frame-rate independent. */
export function easeWake(shown: number, target: number, dt: number): number {
  const s = Number.isFinite(shown) ? shown : 0
  const t = Number.isFinite(target) ? target : 0
  let next: number
  if (s === t || !Number.isFinite(dt) || dt <= 0) {
    next = s
  } else {
    if (dt !== lastWakeDt) {
      lastWakeDt = dt
      lastWakeK = 1 - Math.exp(-dt * INV_WAKE_EASE_SECONDS)
    }
    next = s + (t - s) * lastWakeK
  }
  // Settle at the ends: a sunk vehicle's wake is exactly none, not a vanishing trace of one.
  return next < .01 ? 0 : next > .99 ? 1 : next
}

/** Scattered skylight persists through twilight. Direct beams need the sun above the horizon. */
export function underwaterLighting(
  sunY: number,
  nightFloor: number,
  out: { ambient: number; direct: number } = { ambient: 0, direct: 0 },
) {
  const sy = Number.isFinite(sunY) ? sunY : 1
  const nf = Number.isFinite(nightFloor) ? nightFloor : 0
  let ambFactor: number
  if (sy <= -0.1) ambFactor = 0
  else if (sy >= 0.35) ambFactor = 1
  else { const xa = (sy + 0.1) * INV_AMBIENT_SPAN; ambFactor = xa * xa * (3 - 2 * xa) }
  let dirFactor: number
  if (sy <= 0) dirFactor = 0
  else if (sy >= 0.12) dirFactor = 1
  else { const xd = sy * INV_DIRECT_SPAN; dirFactor = xd * xd * (3 - 2 * xd) }
  out.ambient = nf + (1 - nf) * ambFactor
  out.direct = dirFactor
  return out
}

/**
 * Caustics are focused sunlight, and the focus is lost with depth: the network begins to thin
 * CAUSTIC_FADE_FROM metres under the surface and is gone, exactly, by CAUSTIC_FADE_TO (issue 391:
 * the old falloff alone left 3 per cent of it on a floor 60 m down, a faint net on dark ground).
 */
export const CAUSTIC_FADE_FROM = 12, CAUSTIC_FADE_TO = 30
/** Share of the caustic network's light left at a depth below the surface, 0 to 1. */
export function causticDepthFade(below: number): number {
  if (!(below > 0) || below >= CAUSTIC_FADE_TO) return 0
  const t = Math.min(1, Math.max(0, (below - CAUSTIC_FADE_FROM) / (CAUSTIC_FADE_TO - CAUSTIC_FADE_FROM)))
  return Math.exp(below * -0.07) * (1 - t * t * (3 - 2 * t))
}

/** Depth at which the caustic network reaches full strength from each side of the surface. */
export function causticDepthRange(beachDepth: number) {
  return { above: Math.max(0.6, beachDepth), submerged: 0.6 }
}

/**
 * Which faces the caustic network lands on (#1085). It is sunlight coming down through the surface,
 * so it lights what faces up and nothing that faces down: not the underside of ice or of anything
 * afloat, not the ceiling of a cave, an overhang or an arch. `normalY` is the height of the unit
 * normal of the face as it is seen (the side toward the lens). Every upward lean the bed had light
 * on before keeps exactly that light, whichever way it leans; walls steeper than CAUSTIC_FACE_FROM
 * and all that faces below the horizontal take none, with no step between.
 */
export const CAUSTIC_FACE_FROM = 0.12, CAUSTIC_FACE_TO = 0.55

/**
 * How far into a cave the network reaches (#1085), from the cave's sky access (caves/skyAccess.ts:
 * 1 in open water, falling with the distance walked in from the nearest opening). All of it at the
 * mouth, fading smoothly, and none once the access is down to CAUSTIC_SKY_FROM: about 7 m in at the
 * default cave darkness, roughly as far as a slanting sun gets under a 7 m roof.
 */
export const CAUSTIC_SKY_FROM = 0.55, CAUSTIC_SKY_TO = 0.92
export function causticSkyReach(access: number): number {
  if (!(access > CAUSTIC_SKY_FROM)) return 0
  const t = Math.min(1, (access - CAUSTIC_SKY_FROM) / (CAUSTIC_SKY_TO - CAUSTIC_SKY_FROM))
  return t * t * (3 - 2 * t)
}

/** Max local elevated river capsule segments packed into shared renderGroup uniforms (#1315). */
export const CAUSTIC_RIVER_SLOTS = 4
/** River drop slope (|dy| / horizontal length) above which a segment is a plunging waterfall and casts no caustics (#1315). */
export const CAUSTIC_WATERFALL_MAX_SLOPE = 0.55
/** Sentinel water height when no water surface covers a point. */
export const CAUSTIC_NO_LEVEL = -1e9

export interface CausticDiscMask {
  cx: number
  cz: number
  radiusSq: number
  surface: number
}

export interface CausticRiverSegmentMask {
  ax: number
  ay: number
  az: number
  hwSq: number
  dx: number
  dy: number
  dz: number
  invLenSq: number
}

/**
 * Water surface elevation directly above world (px, pz) for underwater bed caustics (#1315),
 * mirroring the shader's sea level + elevated inland disc + local river capsule checks.
 * Returns CAUSTIC_NO_LEVEL when no water body covers (px, pz).
 */
export function causticBedLevelAt(
  px: number,
  pz: number,
  seaLevel: number,
  disc: Readonly<CausticDiscMask> | null = null,
  riverSegs: readonly Readonly<CausticRiverSegmentMask>[] = [],
): number {
  let level = seaLevel
  if (disc && disc.radiusSq > 0) {
    const dx = px - disc.cx
    const dz = pz - disc.cz
    if (dx * dx + dz * dz < disc.radiusSq && disc.surface > level) level = disc.surface
  }
  for (let i = 0; i < riverSegs.length; i++) {
    const s = riverSegs[i]
    if (!(s.hwSq > 0)) continue
    const rx = px - s.ax
    const rz = pz - s.az
    const rawT = (rx * s.dx + rz * s.dz) * s.invLenSq
    const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT
    const cx = rx - s.dx * t
    const cz = rz - s.dz * t
    if (cx * cx + cz * cz < s.hwSq) {
      const sy = s.ay + s.dy * t
      if (sy > level) level = sy
    }
  }
  return level
}
