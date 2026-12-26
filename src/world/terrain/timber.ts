import type { BufferGeometry } from 'three/webgpu'
import { RAPIER, TIMBER_GROUPS } from '../../core/physics'
import { BUMPER, HardParts, type HardShape } from './hardParts'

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
  return { x: p.x, y: p.y, z: p.z, radius, height: shape.height * scale, crownTop: shape.crownTop && shape.crownTop * scale, timber }
}

// Clip each piece of wood to the part a vehicle can hit. Bark diving beneath a slope
// and branches above the roof must not close a passage between two prop roots.
function eachSpan({ shape, girth, scale }: Timber,
  visit: (x: number, z: number, x1: number, z1: number, radius: number, root: boolean) => void,
) {
  for (const { points: p, role } of shape.struts) {
    for (let a = 0, b = 4; b < p.length; a = b, b += 4) {
      const y = p[a + 1] * scale, end = p[b + 1] * scale
      if (Math.max(y, end) < BUMPER || Math.min(y, end) > ROOF) continue
      const t0 = end === y ? 0 : Math.max(0, ((end > y ? BUMPER : ROOF) - y) / (end - y))
      const t1 = end === y ? 1 : Math.min(1, ((end > y ? ROOF : BUMPER) - y) / (end - y))
      const at = (k: number, t: number) => (p[a + k] + (p[b + k] - p[a + k]) * t) * girth
      const radius = Math.max(at(3, t0), at(3, t1))
      if (radius > 0) visit(at(0, t0), at(2, t0), at(0, t1), at(2, t1), radius, role === 'root')
    }
  }
}

// A sloping face converts forward thrust into lift. Only project the wood
// within reach of a hood onto upright faces. Never close the arch above it.
const HOOD = 1.55
interface Piece { x: number; z: number; dx: number; dz: number; r: number; bottom: number; top: number }
const pieces = new WeakMap<Timber, Piece[]>()

function woodPieces(wood: Timber) {
  const known = pieces.get(wood)
  if (known) return known
  const result: Piece[] = []
  const { shape, scale, girth, yaw, foot } = wood
  const c = Math.cos(yaw), s = Math.sin(yaw)
  const add = (x: number, z: number, ex: number, ez: number, r: number, bottom: number, top: number) => {
    const length = Math.hypot(ex - x, ez - z)
    if (length < r * 0.25) {
      r += length / 2
      x = ex = (x + ex) / 2
      z = ez = (z + ez) / 2
    }
    result.push({ x: x * c + z * s, z: z * c - x * s,
      dx: (ex - x) * c + (ez - z) * s, dz: (ez - z) * c - (ex - x) * s, r, bottom, top })
  }
  eachSpan(wood, (x, z, ex, ez, r, root) => {
    if (root) return
    const inside = (p: Piece, x: number, z: number) =>
      Math.hypot(x * c + z * s - p.x, z * c - x * s - p.z) + r <= p.r
    if (!result.some(p => inside(p, x, z) && inside(p, ex, ez))) add(x, z, ex, ez, r, -1, shape.height * scale)
  })
  for (const { points: p, role } of shape.struts) {
    if (role !== 'root') continue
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
    if (r >= 0.04) add(sx, sz, ex, ez, r, bottom - (bottom === ground ? 1 : 0), top)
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
  const parts = site.timber?.core
    ? [{ x: 0, z: 0, dx: 0, dz: 0, r: site.timber.core, bottom: -1, top: Math.min(2.5, site.height) }]
    : site.timber ? woodPieces(site.timber)
    : [{ x: 0, z: 0, dx: 0, dz: 0, r: site.radius, bottom: -1, top: site.height }]
  for (const { x, z, dx, dz, r, bottom, top } of parts) {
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
  const leader = parts.find(p => p.bottom === -1 && p.top === site.height)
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
