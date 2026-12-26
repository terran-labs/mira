import { Vector3 } from 'three/webgpu'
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
  visit: (x: number, z: number, x1: number, z1: number, radius: number, root: boolean, bottom: number, top: number) => void,
) {
  for (const { points: p, role } of shape.struts) {
    for (let a = 0, b = 4; b < p.length; a = b, b += 4) {
      const y = p[a + 1] * scale, end = p[b + 1] * scale
      if (Math.max(y, end) < BUMPER || Math.min(y, end) > ROOF) continue
      const t0 = end === y ? 0 : Math.max(0, ((end > y ? BUMPER : ROOF) - y) / (end - y))
      const t1 = end === y ? 1 : Math.min(1, ((end > y ? ROOF : BUMPER) - y) / (end - y))
      const at = (k: number, t: number) => (p[a + k] + (p[b + k] - p[a + k]) * t) * girth
      const radius = Math.max(at(3, t0), at(3, t1))
      if (radius > 0) visit(at(0, t0), at(2, t0), at(0, t1), at(2, t1), radius, role === 'root',
        y + (end - y) * t0, y + (end - y) * t1)
    }
  }
}

interface BarkDisc { x: number; z: number; r: number; low: number; high: number }
const projections = new WeakMap<Timber, BarkDisc[]>()

/** A visitor link keeps clear of the entire spread. A driver can steer
 * between the exposed roots and under wood above the chassis. */
export function barkDiscs(wood: Timber): readonly BarkDisc[] {
  const cached = projections.get(wood)
  if (cached) return cached
  const discs: BarkDisc[] = []
  const c = Math.cos(wood.yaw), s = Math.sin(wood.yaw)
  eachSpan(wood, (x, z, ex, ez, r, root, y, ey) => {
    if (root && 2 * r < MIN_DIAMETER) return
    const dx = ex - x, dz = ez - z
    const length = Math.hypot(dx, dz)
    const steps = Math.max(1, Math.ceil(length / 0.6))
    for (let j = 0; j < steps; j++) {
      const t = (j + 0.5) / steps
      const px = x + dx * t, pz = z + dz * t
      const h = y + (ey - y) * t, half = Math.abs(ey - y) / (2 * steps) + r
      const radius = r + length / (2 * steps)
      const ox = c * px + s * pz, oz = c * pz - s * px
      if (!root && discs.some(p => p.low === -Infinity && p.r >= radius + Math.hypot(p.x - ox, p.z - oz))) continue
      discs.push({ x: ox, z: oz, r: radius, low: root ? h - half : -Infinity, high: root ? h + half : Infinity })
    }
  })
  projections.set(wood, discs)
  return discs
}

// A hanging root is a curved tube, not a fence down to the ground.
// Join the tubes into one surface per tree. The wheels ignore this surface
// but a chassis can pass under a high arch, or meet the side of a low one.
const SIDES = 6
const ROOT_TOP = 5
const MIN_DIAMETER = 0.08

function rootSurface({ shape, scale, girth }: Timber) {
  if (!shape.struts.some(s => s.role === 'root')) return
  const vertices: number[] = [], indices: number[] = []
  const axis = new Vector3(), u = new Vector3(), v = new Vector3()
  const cap = (at: number, top: boolean) => {
    for (let j = 1; j < SIDES - 1; j++) {
      indices.push(at, at + j + (top ? 0 : 1), at + j + (top ? 1 : 0))
    }
  }
  for (const { points: p, role } of shape.struts) {
    if (role !== 'root') continue
    let prev = -1
    // Transport the cross section along the measured centre line. Clip
    // the last span at the roof limit instead of extending it downwards.
    for (let k = 0; k < p.length; k += 4) {
      const a = Math.max(k - 4, 0), b = Math.min(p.length - 4, k + 4)
      const high = p[k + 1] * scale > ROOT_TOP
      if (high && (k === 0 || p[a + 1] * scale >= ROOT_TOP)) break
      const t = high ? (ROOT_TOP / scale - p[a + 1]) / (p[k + 1] - p[a + 1]) : 1
      const radius = (p[a + 3] + t * (p[k + 3] - p[a + 3])) * girth
      if (2 * radius < MIN_DIAMETER) {
        if (prev >= 0) break
        continue
      }
      const x = (p[a] + t * (p[k] - p[a])) * girth
      const y = (p[a + 1] + t * (p[k + 1] - p[a + 1])) * scale
      const z = (p[a + 2] + t * (p[k + 2] - p[a + 2])) * girth
      axis.set((p[b] - p[a]) * girth, (p[b + 1] - p[a + 1]) * scale, (p[b + 2] - p[a + 2]) * girth).normalize()
      if (prev < 0 || Math.abs(axis.dot(u)) > 0.98) {
        if (Math.abs(axis.x) < 0.8) u.set(1, 0, 0)
        else u.set(0, 0, 1)
      }
      v.crossVectors(axis, u).normalize()
      u.crossVectors(v, axis)
      const start = vertices.length / 3
      for (let j = 0; j < SIDES; j++) {
        const angle = j * (2 * Math.PI / SIDES)
        const h = radius * Math.cos(angle), w = radius * Math.sin(angle)
        vertices.push(x + h * u.x + w * v.x, y + h * u.y + w * v.y, z + h * u.z + w * v.z)
        if (prev >= 0) {
          const next = (j + 1) % SIDES
          indices.push(prev + j, prev + next, start + j, start + j, prev + next, start + next)
        }
      }
      if (prev < 0) cap(start, false)
      prev = start
      if (high) break
    }
    if (prev >= 0) cap(prev, true)
  }
  if (!indices.length) return
  return RAPIER.ColliderDesc.trimesh(Float32Array.from(vertices), Uint32Array.from(indices), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES)
}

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
    if (root) return
    const half = trunk
    if (posts.some(p => Math.max(Math.hypot(x - p.x, z - p.z), Math.hypot(x1 - p.x, z1 - p.z)) + r <= p.r)) return
    const mx = (x + x1) / 2, mz = (z + z1) / 2
    if (length < r * 0.25) {
      const radius = r + length / 2
      add(RAPIER.ColliderDesc.cylinder(half, radius), mx, mz, half)
      posts.push({ x: mx, z: mz, r: radius })
    } else {
      const angle = (wood.yaw - Math.atan2(dz, dx)) / 2
      const bevel = r * 0.95
      const wall = RAPIER.ColliderDesc.roundCuboid(length / 2 + r - bevel, half - bevel, r - bevel, bevel)
      wall.setRotation({ x: 0, y: Math.sin(angle), z: 0, w: Math.cos(angle) })
      add(wall, mx, mz, half)
    }
  })
  const roots = rootSurface(wood)
  if (roots) {
    const angle = wood.yaw * 0.5
    roots.setRotation({ x: 0, y: Math.sin(angle), z: 0, w: Math.cos(angle) })
    add(roots, 0, 0, 1)
  }
  return out
}
