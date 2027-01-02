import type { BufferGeometry } from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, TIMBER_GROUPS, WALKER_ONLY_GROUPS, groups } from '../../core/physics'
import { BUMPER, HardParts, type HardShape, type HardStrut } from './hardParts'

/**
 * Drivable flared root-skirt ramp colliders (#2092): solid to vehicle hulls and drivable by
 * swept wheels (`GROUP_WHEEL` included) so vehicles ride smoothly up flared buttress roots and
 * pop into the air instead of hitting a sheer vertical wall, while `TIMBER_GROUPS` remains on
 * upright upper trunks and hanging prop roots.
 */
export const ROOT_SKIRT_GROUPS = groups(GROUP_TERRAIN, GROUP_ALL)
/** Tangent of the root-skirt launch slope (`atan(0.84) = 40.0 deg`, `cos = 0.766`, `sin = 0.643`). */
export const ROOT_SKIRT_SLOPE_TAN = 0.84
/** Steepest launch slope allowed on sweeping flared prop-root ramps (`atan(0.9) = 42.0 deg`, `cos = 0.743`). */
export const ROOT_RAMP_MAX_TAN = 0.9
/** Depth (m) the skirt cone extends below ground `y` so slopes never expose an undercut lip. */
export const ROOT_SKIRT_SINK = 0.35
/** Low skirt surface friction so chassis skid plates slide smoothly while tires keep full grip. */
export const ROOT_SKIRT_FRICTION = 0.04

export interface RootSkirtCone {
  x: number
  y: number
  z: number
  half: number
  radius: number
  groundRadius: number
  topY: number
}

/**
 * Compute an upright analytical Rapier cone whose surface crosses ground `y` at `groundRadius`,
 * extends `sink` metres underground for zero lip on slopes, and rises at slope `slopeTan`.
 */
export function rootSkirtCone(
  x: number,
  y: number,
  z: number,
  groundRadius: number,
  slopeTan = ROOT_SKIRT_SLOPE_TAN,
  sink = ROOT_SKIRT_SINK,
): RootSkirtCone {
  const radius = groundRadius + sink / slopeTan
  const height = radius * slopeTan
  const half = height * 0.5
  return {
    x,
    y: y - sink + half,
    z,
    half,
    radius,
    groundRadius,
    topY: y + groundRadius * slopeTan,
  }
}

type Grow<K, G> = (kind: K, tier: 0, seed: number, measure?: HardParts) => G
const measured = new WeakMap<object, Map<string, HardShape>>()

/** Record the wood while growing the close model. Camera distance never changes contact. */
export function growTimber<K extends string | number, G extends BufferGeometry>(grow: Grow<K, G>, kind: K, seed = 802): G {
  let shapes = measured.get(grow)
  if (!shapes) measured.set(grow, shapes = new Map())
  const key = kind + ':' + seed
  if (shapes.has(key)) return grow(kind, 0, seed)
  const sample = new HardParts()
  const geometry = grow(kind, 0, seed, sample)
  const shape = sample.shape()
  if (shape.struts.some(s => s.role === 'trunk')) {
    if (!geometry.boundingBox) geometry.computeBoundingBox()
    shape.crownTop = geometry.boundingBox!.max.y
  }
  shapes.set(key, shape)
  return geometry
}

export function timberOf<K extends string | number>(grow: Grow<K, BufferGeometry>, kind: K, seed = 802): HardShape {
  const key = kind + ':' + seed
  // A physics-only world may not have drawn the plant yet.
  if (!measured.get(grow)?.has(key)) growTimber(grow, kind, seed).dispose()
  return measured.get(grow)!.get(key)!
}

export interface Timber {
  core?: number
  shape: HardShape
  yaw: number
  girth: number
  scale: number
  foot?: { x: number; y: number; z: number; ground: { heightAt(x: number, z: number): number } }
}

const ROOF = 4

/** Measure the reach once for the obstacle grid. Build the actual contacts only on waking. */
export function timberSite(p: { x: number; y: number; z: number; yaw: number }, shape: HardShape, girth: number,
  scale = girth, ground?: { heightAt(x: number, z: number): number }) {
  const timber: Timber = { shape, girth, scale, yaw: p.yaw, foot: ground && { x: p.x, y: p.y, z: p.z, ground } }
  let radius = 0
  eachSpan(timber, (x, z, x1, z1, r) => {
    radius = Math.max(radius, Math.hypot(x, z) + r, Math.hypot(x1, z1) + r)
  })
  const skirt = rootSkirtOf(timber)
  if (skirt) radius = Math.max(radius, Math.hypot(skirt.x, skirt.z) + skirt.groundRadius)
  return { x: p.x, y: p.y, z: p.z, radius, height: shape.height * scale, crownTop: shape.crownTop && shape.crownTop * scale, timber }
}

// Clip each piece of wood to the part a vehicle can hit. Bark diving beneath a slope
// and branches above the roof must not close a passage between two prop roots.
function eachSpan({ shape, girth, scale }: Timber,
  visit: (x: number, z: number, x1: number, z1: number, radius: number, root: boolean) => void,
  minY = BUMPER,
) {
  for (const { points: p, role } of shape.struts) {
    for (let a = 0, b = 4; b < p.length; a = b, b += 4) {
      const y = p[a + 1] * scale, end = p[b + 1] * scale
      if (Math.max(y, end) < minY || Math.min(y, end) > ROOF) continue
      const t0 = end === y ? 0 : Math.max(0, ((end > y ? minY : ROOF) - y) / (end - y))
      const t1 = end === y ? 1 : Math.min(1, ((end > y ? ROOF : minY) - y) / (end - y))
      const at = (k: number, t: number) => (p[a + k] + (p[b + k] - p[a + k]) * t) * girth
      const radius = Math.max(at(3, t0), at(3, t1))
      if (radius > 0) visit(at(0, t0), at(2, t0), at(0, t1), at(2, t1), radius, role === 'root')
    }
  }
}

export interface TrunkSkirt {
  /** Horizontal offset of the flared root base in world-aligned tree space (after yaw). */
  x: number
  z: number
  /** Ground-level flared skirt radius (m). */
  groundRadius: number
  /** Height (m above site.y) where the skirt cone meets the solid upper trunk shaft. */
  joinH: number
  /** Solid upper trunk shaft radius above the root flare (m). */
  shaftRadius: number
  /** Optional walker-only bark radius between `joinH` and `1.85 * scale` so bipedal walkers stay flush with flared bark. */
  walkerRadius: number
  /** Horizontal offset of the mid-trunk bark for the walker-only collar. */
  walkerX: number
  walkerZ: number
}

/** Interpolate `[x, z, r]` along a `HardStrut` at mesh-space height `targetY` (root-first points). */
function sampleStrutAtY(strut: HardStrut, targetY: number): { x: number; z: number; r: number } {
  const p = strut.points
  if (p.length < 4) return { x: 0, z: 0, r: 0 }
  if (targetY <= p[1]) return { x: p[0], z: p[2], r: p[3] }
  for (let i = 4; i < p.length; i += 4) {
    const y0 = p[i - 3], y1 = p[i + 1]
    if (targetY <= y1 || i + 4 >= p.length) {
      const span = y1 - y0
      const t = span > 1e-6 ? Math.max(0, Math.min(1, (targetY - y0) / span)) : 0
      return {
        x: p[i - 4] + (p[i] - p[i - 4]) * t,
        z: p[i - 2] + (p[i + 2] - p[i - 2]) * t,
        r: p[i - 1] + (p[i + 3] - p[i - 1]) * t,
      }
    }
  }
  const last = p.length - 4
  return { x: p[last], z: p[last + 2], r: p[last + 3] }
}

const skirts = new WeakMap<Timber, TrunkSkirt | null>()

/**
 * Derive a smooth flared root-skirt ramp profile for tall rigid giant trees whose trunk flares
 * significantly into buttress roots (Cathedral Fig, Sunvault, Mire Spire, Fire Araucaria,
 * Glacial Bristlecone), returning null for slim stems, springy stems, and low shrubs (#2092).
 */
export function rootSkirtOf(wood: Timber): TrunkSkirt | null {
  if (wood.core) return null
  const cached = skirts.get(wood)
  if (cached !== undefined) return cached
  const { shape, girth, scale, yaw } = wood
  if (shape.height < 5) {
    skirts.set(wood, null)
    return null
  }
  const trunk = shape.struts.find(s => s.role === 'trunk')
  if (!trunk || trunk.points.length < 8) {
    skirts.set(wood, null)
    return null
  }
  const p = trunk.points
  // Base flare radius: max trunk radius near/at ground (y <= 0.25 m in unit space).
  let rBaseUnit = p[3]
  for (let i = 4; i < p.length; i += 4) {
    if (p[i + 1] <= 0.25 && p[i + 3] > rBaseUnit) rBaseUnit = p[i + 3]
  }
  const shaftSampleY = Math.min(2.2, shape.height * 0.35)
  const shaftSample = sampleStrutAtY(trunk, shaftSampleY)
  const rShaftUnit = shaftSample.r
  // Require a genuine root flare (not a straight or base-narrowed stem).
  if (!(rBaseUnit >= rShaftUnit * 1.35 && rBaseUnit - rShaftUnit >= 0.3)) {
    skirts.set(wood, null)
    return null
  }
  const baseSample = sampleStrutAtY(trunk, 0)
  // Include low ground-hugging buttress roots (e.g. Sunvault props, Mire Spire ribs, Fire Araucaria
  // surface roots) in the flared skirt reach while ignoring tall aerial hanging prop roots (Fig).
  let buttressUnit = rBaseUnit
  for (const s of shape.struts) {
    if (s.role !== 'root' || s.points.length < 8) continue
    const rp = s.points
    const topY = rp[rp.length - 3]
    if (topY > 3.5) continue
    for (let i = 0; i < rp.length; i += 4) {
      if (rp[i + 1] <= 0.45 && rp[i + 1] >= -0.6) {
        const reach = Math.hypot(rp[i] - baseSample.x, rp[i + 2] - baseSample.z) + rp[i + 3]
        if (reach > buttressUnit) buttressUnit = reach
      }
    }
  }
  const maxUnit = Math.max(rBaseUnit * 1.45, rShaftUnit + 1.35)
  const groundRadius = Math.min(buttressUnit, maxUnit) * girth
  const shaftRadius = Math.max(0.18 * girth, rShaftUnit * girth)
  // Keep the upright TIMBER_GROUPS upper trunk above bumper height (`>= 1.15 * scale`) so a
  // vehicle's front overhang climbs the smooth flared skirt without `timberImpact` pre-braking it.
  const joinH = Math.max(1.15 * scale, (groundRadius - shaftRadius) * ROOT_SKIRT_SLOPE_TAN)

  // Check if visual flared bark at mid-height (around y = 1.05 m) extends past the ramp/shaft
  // envelope by > 0.15 m so bipedal walkers (Rey) stay flush with the drawn bark without
  // creating any vertical wall for vehicles or wheels.
  const midY = Math.min(1.1 * scale, joinH)
  const midSample = sampleStrutAtY(trunk, midY / scale)
  const midRadius = midSample.r * girth
  const coneAtMid = groundRadius - midY / ROOT_SKIRT_SLOPE_TAN
  const walkerRadius = midRadius > coneAtMid + 0.15 ? midRadius : 0

  const c = Math.cos(yaw), s = Math.sin(yaw)
  const bx = baseSample.x * girth, bz = baseSample.z * girth
  const wx = midSample.x * girth, wz = midSample.z * girth
  const skirt: TrunkSkirt = {
    x: bx * c + bz * s,
    z: bz * c - bx * s,
    groundRadius,
    joinH,
    shaftRadius,
    walkerRadius,
    walkerX: wx * c + wz * s,
    walkerZ: wz * c - wx * s,
  }
  skirts.set(wood, skirt)
  return skirt
}

// A sloping face converts forward thrust into lift. Upright non-flared stems and steep hanging
// roots project onto vertical faces; flared giant trunks use a smooth conical root-skirt ramp
// below `skirt.joinH` and sloped, buried low-friction ramps along sweeping buttress roots (#2092).
const HOOD = 1.55
interface Piece {
  x: number; z: number; dx: number; dz: number; r: number; bottom: number; top: number
  /** Sloped drivable root-skirt ramp oriented from `(x, bottom, z)` up to `(x + dx, top, z + dz)`. */
  ramp?: boolean
}
const pieces = new WeakMap<Timber, Piece[]>()

function woodPieces(wood: Timber) {
  const known = pieces.get(wood)
  if (known) return known
  const result: Piece[] = []
  const { shape, scale, girth, yaw, foot } = wood
  const skirt = rootSkirtOf(wood)
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const add = (x: number, z: number, ex: number, ez: number, r: number, bottom: number, top: number, ramp = false) => {
    const length = Math.hypot(ex - x, ez - z)
    if (!ramp && length < r * 0.25) {
      r += length / 2
      x = ex = (x + ex) / 2
      z = ez = (z + ez) / 2
    }
    result.push({ x: x * c + z * s, z: z * c - x * s,
      dx: (ex - x) * c + (ez - z) * s, dz: (ez - z) * c - (ex - x) * s, r, bottom, top, ramp })
  }
  if (skirt) {
    // Upper solid trunk starts smoothly where the conical root-skirt ramp meets the shaft,
    // using the trunk's radius above the root flare so no sheer vertical wall blocks the ramp.
    const trunkStart = Math.max(BUMPER, skirt.joinH)
    eachSpan(wood, (x, z, ex, ez, r, root) => {
      if (root) return
      const inside = (p: Piece, x: number, z: number) =>
        Math.hypot(x * c + z * s - p.x, z * c - x * s - p.z) + r <= p.r
      if (!result.some(p => inside(p, x, z) && inside(p, ex, ez))) {
        const clampedR = Math.min(r, skirt.shaftRadius * 1.12)
        add(x, z, ex, ez, clampedR, skirt.joinH, shape.height * scale)
      }
    }, Math.max(trunkStart, 1.8 * scale))
    if (!result.length) {
      const topSample = sampleStrutAtY(shape.struts.find(st => st.role === 'trunk')!, shape.height * 0.4)
      add(topSample.x * girth, topSample.z * girth, topSample.x * girth, topSample.z * girth, skirt.shaftRadius, skirt.joinH, shape.height * scale)
    }
  } else {
    eachSpan(wood, (x, z, ex, ez, r, root) => {
      if (root) return
      const inside = (p: Piece, x: number, z: number) =>
        Math.hypot(x * c + z * s - p.x, z * c - x * s - p.z) + r <= p.r
      if (!result.some(p => inside(p, x, z) && inside(p, ex, ez))) add(x, z, ex, ez, r, -1, shape.height * scale)
    })
  }
  for (const strut of shape.struts) {
    if (strut.role !== 'root') continue
    const p = strut.points
    // Low buttress roots whose bumper-height cross-section is already enclosed inside a flared
    // tree's conical root-skirt ramp are skipped so they never form vertical walls inside the skirt.
    if (skirt && p[p.length - 3] <= 3.5) {
      const atBumper = sampleStrutAtY(strut, BUMPER / scale)
      const bx = atBumper.x * girth, bz = atBumper.z * girth
      const rx = bx * c + bz * s, rz = bz * c - bx * s
      const coneAtBumper = skirt.groundRadius - BUMPER / ROOT_SKIRT_SLOPE_TAN
      if (Math.hypot(rx - skirt.x, rz - skirt.z) <= coneAtBumper - 0.02) continue
    }
    // Measure ground at the prop foot. Neither the middle of the tree
    // nor a driver six metres uphill gives the height at this root.
    const x = p[0] * girth, z = p[2] * girth
    const ground = foot ? foot.ground.heightAt(foot.x + x * c + z * s, foot.z + z * c - x * s) - foot.y : 0
    const top = Math.min(ground + HOOD, p[p.length - 3] * scale)
    const bottom = Math.max(ground, p[1] * scale)
    if (bottom >= top || top - ground < BUMPER) continue
    // Fit one chord to the lower end of each prop. Interpolate where it
    // meets the ground and hood instead of including the buried flare.
    let sx = 0, sz = 0, ex = 0, ez = 0, r = 0
    for (let k = 4; k < p.length; k += 4) {
      const a = p[k - 3] * scale, b = p[k + 1] * scale
      if (b < bottom || a > top || b <= a) continue
      const lo = Math.max(0, (bottom - a) / (b - a)), hi = Math.min(1, (top - a) / (b - a))
      const at = (j: number, t: number) => (p[k + j - 4] * (1 - t) + p[k + j] * t) * girth
      if (!r) { sx = at(0, lo); sz = at(2, lo) }
      ex = at(0, hi); ez = at(2, hi)
      r = Math.max(r, at(3, lo), at(3, hi))
    }
    if (r < 0.04) continue
    const run = Math.hypot(ex - sx, ez - sz)
    const rise = top - bottom
    // On flared giant trees, sweeping outward roots (e.g. Cathedral Fig prop-root skirts)
    // become smooth, buried, drivable low-friction ramps instead of sheer vertical walls (#2092).
    if (skirt && bottom === ground && run >= rise * 0.45) {
      add(sx, sz, ex, ez, r, bottom, top, true)
    } else {
      add(sx, sz, ex, ez, r, bottom - (bottom === ground ? 1 : 0), top, false)
    }
  }
  pieces.set(wood, result)
  return result
}

interface BarkDisc { x: number; z: number; r: number }
const projections = new WeakMap<Timber, BarkDisc[]>()

/** Only link starts avoid the full spread. Drivers use the actual upright pieces. */
export function barkDiscs(wood: Timber): readonly BarkDisc[] {
  const cached = projections.get(wood)
  if (cached) return cached
  const discs: BarkDisc[] = []
  const skirt = rootSkirtOf(wood)
  if (skirt) discs.push({ x: skirt.x, z: skirt.z, r: skirt.shaftRadius })
  for (const { x, z, dx, dz, r } of woodPieces(wood)) {
    const length = Math.hypot(dx, dz)
    const steps = Math.max(1, Math.ceil(length / 0.6))
    for (let j = 0; j < steps; j++) {
      const t = (j + 0.5) / steps
      discs.push({ x: x + dx * t, z: z + dz * t, r: r + length / (2 * steps) })
    }
  }
  projections.set(wood, discs)
  return discs
}

type Site = { y: number; height: number; crownTop?: number; radius: number; timber?: Timber }

export function* timberSteps(world: RAPIER.World, site: Site, wx: number, wz: number) {
  const skirt = site.timber ? rootSkirtOf(site.timber) : null
  if (skirt) {
    const cone = rootSkirtCone(wx + skirt.x, site.y, wz + skirt.z, skirt.groundRadius)
    yield world.createCollider(
      RAPIER.ColliderDesc.cone(cone.half, cone.radius)
        .setTranslation(cone.x, cone.y, cone.z)
        .setCollisionGroups(ROOT_SKIRT_GROUPS)
        .setFriction(ROOT_SKIRT_FRICTION)
        .setRestitution(0),
    )
    if (skirt.walkerRadius > 0) {
      const walkerBottom = Math.max(0.45 * site.timber!.scale, (skirt.groundRadius - skirt.walkerRadius) * ROOT_SKIRT_SLOPE_TAN)
      const top = Math.min(site.height, 1.85 * site.timber!.scale)
      const half = (top - walkerBottom) * 0.5
      if (half > 0.05) {
        yield world.createCollider(
          RAPIER.ColliderDesc.cylinder(half, skirt.walkerRadius)
            .setTranslation(wx + skirt.walkerX, site.y + walkerBottom + half, wz + skirt.walkerZ)
            .setCollisionGroups(WALKER_ONLY_GROUPS)
            .setFriction(0.05)
            .setRestitution(0),
        )
      }
    }
  }
  const parts: readonly Piece[] = site.timber?.core
    ? [{ x: 0, z: 0, dx: 0, dz: 0, r: site.timber.core, bottom: -1, top: Math.min(2.5, site.height) }]
    : site.timber ? woodPieces(site.timber)
    : [{ x: 0, z: 0, dx: 0, dz: 0, r: site.radius, bottom: -1, top: site.height }]
  const girth = site.timber?.girth ?? 1
  for (const { x, z, dx, dz, r, bottom, top, ramp } of parts) {
    if (ramp) {
      const rise = top - bottom
      const rawRun = Math.hypot(dx, dz)
      const dirX = dx / rawRun, dirZ = dz / rawRun
      // Keep the ramp angle at or below 42 deg so wheels climb smoothly without nose-diving.
      const run = Math.max(rawRun, rise / ROOT_RAMP_MAX_TAN)
      const startX = x + dx - dirX * run
      const startZ = z + dz - dirZ * run
      const span = Math.hypot(run, rise)
      const ux = (dirX * run) / span, uy = rise / span, uz = (dirZ * run) / span
      // Extend the ramp foot below ground along `-u` so sloping terrain never exposes a lip.
      const sinkBack = ROOT_SKIRT_SINK / Math.max(0.25, uy)
      const ax = startX - ux * sinkBack, ay = bottom - ROOT_SKIRT_SINK, az = startZ - uz * sinkBack
      const bx = x + dx, by = top, bz = z + dz
      const totalLen = Math.hypot(bx - ax, by - ay, bz - az)
      const halfThick = Math.max(r, 0.22 * girth)
      const halfWidth = Math.max(r * 1.25, 0.36 * girth)
      const bevel = Math.min(halfThick, halfWidth) * 0.85
      const hy = -Math.atan2(dirZ, dirX) * 0.5
      const hz = Math.atan2(rise, run) * 0.5
      const sy = Math.sin(hy), cy = Math.cos(hy), sz = Math.sin(hz), cz = Math.cos(hz)
      const desc = RAPIER.ColliderDesc.roundCuboid(
        Math.max(0.05, totalLen * 0.5 - bevel),
        Math.max(0.02, halfThick - bevel),
        Math.max(0.02, halfWidth - bevel),
        bevel,
      )
        .setRotation({ x: sy * sz, y: sy * cz, z: cy * sz, w: cy * cz })
        .setTranslation(wx + (ax + bx) * 0.5, site.y + (ay + by) * 0.5, wz + (az + bz) * 0.5)
        .setCollisionGroups(ROOT_SKIRT_GROUPS)
        .setFriction(ROOT_SKIRT_FRICTION)
        .setRestitution(0)
      yield world.createCollider(desc)
      continue
    }
    const half = (top - bottom) / 2
    const length = Math.hypot(dx, dz)
    let desc: RAPIER.ColliderDesc
    if (!length) desc = RAPIER.ColliderDesc.cylinder(half, r)
    else {
      const angle = -Math.atan2(dz, dx) / 2
      const bevel = Math.min(half, r) * 0.95
      desc = RAPIER.ColliderDesc.roundCuboid(length / 2 + r - bevel, half - bevel, r - bevel, bevel)
      desc.setRotation({ x: 0, y: Math.sin(angle), z: 0, w: Math.cos(angle) })
    }
    desc.setTranslation(wx + x + dx / 2, site.y + bottom + half, wz + z + dz / 2)
      .setCollisionGroups(TIMBER_GROUPS).setFriction(0.05).setRestitution(0)
    yield world.createCollider(desc)
  }
  // Continue only the main post into the crown. Prop roots and side branches
  // must never turn into extra towers. Flexible stems already have a chain.
  if (site.timber?.core || !site.crownTop) return
  const leader = parts.find(p => (skirt ? p.bottom === skirt.joinH : p.bottom === -1) && p.top === site.height)
  const extra = site.crownTop - site.height
  if (leader && extra > 0.001) {
    const half = extra / 2
    yield world.createCollider(RAPIER.ColliderDesc.cone(half, leader.r)
      .setTranslation(wx + leader.x + leader.dx / 2, site.y + site.height + half, wz + leader.z + leader.dz / 2)
      .setCollisionGroups(TIMBER_GROUPS).setFriction(0.05))
  }
}

export function plantTimber(world: RAPIER.World, site: Site, wx: number, wz: number) {
  return Array.from(timberSteps(world, site, wx, wz))
}

// A swept strike slows the hull just before Rapier reports touching surfaces.
// Keep that contact for the crash sound and haptics until the next step.
const struck = new WeakSet<RAPIER.RigidBody>()
export function struckTimber(body: RAPIER.RigidBody) {
  return struck.has(body)
}

// A hard strike on a narrow piece of wood can pitch the hull over its nose.
// Take the fast part of that impact at the centre of mass, horizontally.
// Leave the final contact, tangential movement and suspension to Rapier.
const isWood = (c: RAPIER.Collider) => c.collisionGroups() === TIMBER_GROUPS && !c.isSensor()
export function timberImpact(world: RAPIER.World, body: RAPIER.RigidBody, dt: number, zorbed = false,
  strike?: (wood: RAPIER.Collider, ix: number, iz: number) => void,
) {
  struck.delete(body)
  // The ball must keep its speed until Rapier can bounce it off the bark.
  if (zorbed || !body.isDynamic()) return
  const v = body.linvel()
  const limit = 1.5
  if (v.x * v.x + v.z * v.z <= limit * limit) return
  let soonest = Infinity, nx = 0, nz = 0
  let wood: RAPIER.Collider | undefined
  for (let i = 0; i < body.numColliders(); i++) {
    const c = body.collider(i)
    if (c.isSensor() || !c.isEnabled()) continue
    const hit = world.castShape(c.translation(), c.rotation(), v, c.shape, 0, dt, false,
      RAPIER.QueryFilterFlags.EXCLUDE_DYNAMIC, undefined, undefined, body, isWood)
    if (!hit || hit.time_of_impact >= soonest) continue
    const n = hit.normal1, length = Math.hypot(n.x, n.z)
    if (length < 0.5) continue
    soonest = hit.time_of_impact
    wood = hit.collider
    nx = n.x / length
    nz = n.z / length
  }
  const closing = -(v.x * nx + v.z * nz)
  if (closing > limit) {
    struck.add(body)
    const j = body.mass() * (closing - limit)
    body.applyImpulse({ x: nx * j, y: 0, z: nz * j }, true)
    if (wood) strike?.(wood, -nx * j, -nz * j)
  }
}
