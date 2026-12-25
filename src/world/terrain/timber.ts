import { RAPIER, TIMBER_GROUPS } from '../../core/physics'
import { BUMPER, HardParts, type HardShape } from './hardParts'

type Grow<K, G> = (kind: K, tier: 0, seed: number, measure?: HardParts) => G
const measured = new WeakMap<object, Map<string, HardShape>>()

/** Record the wood while growing the close model. Camera distance never changes contact. */
export function growTimber<K extends string | number, G>(grow: Grow<K, G>, kind: K, seed = 802): G {
  let shapes = measured.get(grow)
  if (!shapes) measured.set(grow, shapes = new Map())
  const key = kind + ':' + seed
  if (shapes.has(key)) return grow(kind, 0, seed)
  const sample = new HardParts()
  const geometry = grow(kind, 0, seed, sample)
  shapes.set(key, sample.shape())
  return geometry
}

export function timberOf<K extends string | number>(grow: Grow<K, { dispose(): void }>, kind: K, seed = 802): HardShape {
  const key = kind + ':' + seed
  // A physics-only world may not have drawn the plant yet.
  if (!measured.get(grow)?.has(key)) growTimber(grow, kind, seed).dispose()
  return measured.get(grow)!.get(key)!
}

export interface Timber {
  shape: HardShape
  yaw: number
  girth: number
  scale: number
}

const ROOF = 4

/** Measure the reach once for the obstacle grid. Build the actual contacts only on waking. */
export function timberSite(p: { x: number; y: number; z: number; yaw: number }, shape: HardShape, girth: number, scale = girth) {
  const timber = { shape, girth, scale, yaw: p.yaw }
  let radius = 0
  eachSpan(timber, (x, z, x1, z1, r) => {
    radius = Math.max(radius, Math.hypot(x, z) + r, Math.hypot(x1, z1) + r)
  })
  return { x: p.x, y: p.y, z: p.z, radius, height: shape.height * scale, timber }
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

/** Stand the shadow of each root upright. Short steps or tilted sides let the chassis
 * climb even when all four suspension probes correctly ignore the wood. */
export function plantTimber(world: RAPIER.World, site: { y: number; height: number; radius: number; timber?: Timber }, wx: number, wz: number) {
  const out: RAPIER.Collider[] = []
  const wood = site.timber
  const c = Math.cos(wood?.yaw ?? 0), s = Math.sin(wood?.yaw ?? 0)
  const add = (desc: RAPIER.ColliderDesc, x: number, z: number, half: number) => {
    desc.setTranslation(wx + c * x + s * z, site.y + half - 1, wz + c * z - s * x)
      .setCollisionGroups(TIMBER_GROUPS).setFriction(0.05).setRestitution(0)
    out.push(world.createCollider(desc))
  }
  const trunk = (site.height + 1) / 2
  if (!wood) {
    add(RAPIER.ColliderDesc.cylinder(trunk, site.radius), 0, 0, trunk)
    return out
  }
  const posts: { x: number; z: number; r: number }[] = []
  eachSpan(wood, (x, z, x1, z1, r, root) => {
    const dx = x1 - x, dz = z1 - z, length = Math.hypot(dx, dz)
    const half = root ? (ROOF + 1) / 2 : trunk
    if (posts.some(p => Math.max(Math.hypot(x - p.x, z - p.z), Math.hypot(x1 - p.x, z1 - p.z)) + r <= p.r)) return
    const mx = (x + x1) / 2, mz = (z + z1) / 2
    if (length < r * 0.25) {
      const radius = r + length / 2
      add(RAPIER.ColliderDesc.cylinder(half, radius), mx, mz, half)
      if (!root) posts.push({ x: mx, z: mz, r: radius })
    } else {
      const angle = (wood.yaw - Math.atan2(dz, dx)) / 2
      const bevel = r * 0.95
      const wall = RAPIER.ColliderDesc.roundCuboid(length / 2 + r - bevel, half - bevel, r - bevel, bevel)
      wall.setRotation({ x: 0, y: Math.sin(angle), z: 0, w: Math.cos(angle) })
      add(wall, mx, mz, half)
    }
  })
  return out
}
