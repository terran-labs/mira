import * as THREE from 'three/webgpu'
import type { HeightSampler } from './sampler'
import { MARS_WIND, marsStrataStep } from './marsRegolith'
import { hash2, smoothstep } from './noise'
import type { OutcropArchetype, TerrainOutcropping } from './TerrainOutcroppings'

// Leave room for a foreground cliff even if all other silhouettes are visible.
export const MARS_SITE_LIMIT = 14
export const MARS_SKIRT = -0.26

// Wind-cut shoulders wrap into a narrow keel at the top of a yardang.
const beds = [
  [MARS_SKIRT, 0.98, 0.6], [0.025, 1, 0.83], [0.11, 0.91, 1], [0.16, 0.84, 0.90],
  [0.21, 0.77, 0.67], [0.26, 0.77, 0.96], [0.29, 0.75, 1], [0.32, 0.67, 0.69],
  [0.38, 0.65, 0.80], [0.43, 0.67, 1], [0.47, 0.66, 1], [0.50, 0.59, 0.73],
  [0.58, 0.56, 0.85], [0.65, 0.57, 1], [0.69, 0.56, 1], [0.72, 0.51, 0.78],
  [0.77, 0.50, 0.90], [0.83, 0.48, 0.68], [0.86, 0.49, 0.58], [0.88, 0.54, 0.72],
  [0.92, 0.56, 0.99], [0.965, 0.55, 1], [0.99, 0.51, 1], [1, 0.46, 1],
  [1.01, 0.37, 1], [1.01, 0.27, 1], [1, 0.18, 1], [1.01, 0.09, 1],
]
const courses = [
  beds.map((_, i) => i),
  [0, 1, 3, 4, 5, 7, 9, 10, 11, 13, 14, 15, 18, 19, 21, 22, 24, 26],
  [0, 1, 4, 6, 8, 10, 13, 15, 18, 20, 22, 25],
  [0, 1, 4, 7, 11, 18, 21, 24],
]

const tau = Math.PI * 2

// Intersect rays with the joints bounding a standing block. Planes that
// retreat past one another leave a rounded arris rather than a knife edge.
function jointPlan(site: TerrainOutcropping, seed: number) {
  const rand = (k: number) => hash2(k, 35, seed) / 0x100000000
  const phase = tau * rand(0)
  const count = 5 + Math.floor(rand(1) * 4)
  const planes = Array.from({ length: count }, (_, i) => {
    const a = phase + tau * (i + 0.52 * (rand(i + 2) - 0.5)) / count
    const reach = 0.63 + rand(i + 12) * 0.32
    return { x: Math.cos(a) / reach, z: Math.sin(a) / reach }
  })
  const yardang = site.archetype === 2
  const collapse = yardang ? Math.PI * (rand(21) > 0.5 ? 1.5 : 0.5) : phase
  const flank = collapse + 1.36 + rand(22) * 2.2
  const spread = 4 + 9 * rand(23), second = rand(24) * 0.95
  const head = 0.23 + 0.19 * rand(25)
  const cap = site.archetype === 1 ? 0.67 + 0.09 * rand(28) : 0.55 + 0.08 * rand(28)
  const tilt = (rand(29) - 0.5) * 0.14
  function section(angle: number) {
    const u = Math.cos(angle), v = Math.sin(angle)
    let support = 0.9
    for (const p of planes) {
      const d = p.x * u + p.z * v
      const t = Math.max(0, 0.17 - Math.abs(d - support))
      support = Math.max(d, support) + t * t / 0.68
    }
    const bay = Math.max(Math.exp(spread * (Math.cos(angle - collapse) - 1)),
      second * Math.exp(11 * (Math.cos(angle - flank) - 1)))
    const toe = Math.min(1.14, 0.19 + 0.77 / support + 0.13 * bay)
    return { u, v, bay, toe, support }
  }
  return { phase, collapse, flank, head, cap, tilt, section }
}

export function marsBeds(site: TerrainOutcropping, sampler: HeightSampler, lod: OutcropArchetype): THREE.BufferGeometry {
  const seed = hash2(Math.round(site.x * 128), Math.round(site.z * 128), sampler.data.seed)
  const plan = jointPlan(site, seed)
  const yardang = site.archetype === 2
  const vertices: number[] = [], surface: number[] = [], indices: number[] = []
  function point(x: number, y: number, z: number, light: number, wall: number, apron = 0, cap = 0) {
    vertices.push(x, y, z)
    // Four normalized bytes keep material masks smaller than the old float pair.
    surface.push(Math.round(255 * light), Math.round(255 * wall), Math.round(255 * apron), Math.round(255 * cap))
  }
  // One welded surface per stone. The two fans close the last courses.
  function close(first: number, n: number) {
    const bottom = vertices.length / 3 - 2, last = bottom - n
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      indices.push(bottom, first + i, first + j, bottom + 1, last + j, last + i)
      for (let k = first; k < last; k += n) {
        const a = k + i, b = k + j
        indices.push(a, a + n, b, b, a + n, b + n)
      }
    }
  }

  const cos = Math.cos(site.yaw), sin = Math.sin(site.yaw)
  const ground = (x: number, z: number) => (sampler.heightAt(
    site.x + x * site.sx * cos + z * site.sz * sin,
    site.z + z * site.sz * cos - x * site.sx * sin,
  ) - site.y) / site.sy
  const floor = (site.skirtBottomY - site.y) / site.sy
  let toeCount = 0
  if (yardang) {
    const n = [32, 28, 20, 12][lod]
    const sides = Array.from({ length: n }, (_, i) => {
      const angle = tau * i / n + plan.phase
      const { u, v, bay, toe, support } = plan.section(angle)
      const ankle = ground(u * toe, v * toe)
      return { angle, u, v, bay, support, ankle }
    })
    for (const row of courses[lod]) {
      const [h, radius, light] = beds[row]
      const level = Math.max(0, Math.min(h, 1))
      for (const { angle, u, v, bay, support, ankle } of sides) {
        const joint = angle + plan.phase
        const rib = Math.sin(8 * joint + h) + 0.54 * Math.cos(13 * angle - 1.6 * h)
        const wash = 0.028 * Math.sin(5 * joint + 17 * h) + 0.024 * rib
        // Local X follows the wind. The prow erodes back more slowly than
        // the tail. The shoulders slope down from a narrow dorsal keel.
        const bed = level + plan.tilt * Math.sin(Math.PI * level)
        const r = radius * ((1 - 0.26 * level * bay) / support + wash)
        const x = u * r - plan.head * level
        const z = v * r * (1 - 0.58 * u * r) * (1 - 0.53 * level)
        const relief = (0.035 * Math.sin(4 * angle + 3 * h) + 0.018 * rib) * Math.min(1, radius * 2)
        const height = (bed + relief) * Math.max(0.18, 1 - 0.49 * (x + plan.head) - 0.44 * Math.abs(z))
        point(x, row ? height + ankle * (1 - level) : floor, z, light, smoothstep(0, 0.21, h))
      }
    }
    point(0, floor - 0.03, 0, 0.6, 0)
    point(-plan.head, 1.006, 0, 1, 1)
    close(0, n)

    // Scatter debris down the two chutes. Sample each foot in world space so
    // the fragments sit in the actual ground, including on the downhill side.
    for (let i = 0; i < [16, 10, 5, 0][lod]; i++) {
      const rand = (j: number) => hash2(i, j, seed) / 0x100000000
      const big = i < 6
      const a = (i % 3 ? plan.collapse : plan.flank) + (rand(1) - 0.5) * 1.48
      const { u, v, toe } = plan.section(a)
      const d = Math.min(1.14, toe + rand(2) * (big ? 0.16 : 0.33))
      const x = u * d, z = v * d * (1 - 0.44 * u)
      const span = (big ? 0.078 + 0.085 * rand(3) : 0.028 + 0.042 * rand(3)) * Math.sqrt(site.sx * site.sz)
      const yaw = a + rand(4) - 0.5, c = Math.cos(yaw), s = Math.sin(yaw)
      const height = span * (0.19 + 0.22 * rand(5)) / site.sy
      const base = ground(x, z)
      const first = vertices.length / 3
      const count = big ? [10, 8, 6][lod] : 6
      const steps = big ? [4, 3, 2][lod] : 2
      for (let k = 0; k < steps; k++) {
        const t = k / (steps - 1)
        for (let j = 0; j < count; j++) {
          const angle = tau * j / count
          const r = span * (0.98 - 0.29 * t * t) * (1 + 0.12 * Math.sin(3 * angle + i) + 0.07 * Math.cos(5 * angle + t))
          const w = 0.62 * Math.cos(angle) * r, l = Math.sin(angle) * r
          const px = x + (c * w - s * l) / site.sx, pz = z + (s * w + c * l) / site.sz
          const y = base + height * (t + 0.13 * Math.sin(2 * angle + i) - 0.33 * w / span)
          point(px, k ? y : Math.min(ground(px, pz), base) - height, pz, 0.65 + 0.35 * t, 1)
        }
      }
      point(x, base - height * 1.2, z, 0.6, 0)
      point(x, base + height * 1.09, z, 1, 1)
      close(first, count)
    }
  } else {
    // Pin joint centres across levels. A narrow angular interval on either
    // side of a split gives it actual side walls and a continuous shadow.
    const n = [32, 24, 20, 12][lod]
    toeCount = n
    const unit = (i: number) => hash2(i, 84, seed) / 0x100000000
    const splits = 3 + (unit(0) > 0.5 ? 1 : 0)
    const joints = Array.from({ length: splits }, (_, i) => ({
      index: i === 0 ? 0 : Math.round((i + unit(1 + i) * 0.26) * n / splits),
      depth: 0.12 + 0.15 * unit(5 + i),
      lean: (unit(10 + i) - 0.44) * 0.13,
    }))
    const sides = Array.from({ length: n }, (_, i) => {
      const index = joints.findIndex((joint, k) => i >= joint.index && i < (joints[k + 1]?.index ?? n))
      const joint = joints[index]
      const next = joints[(index + 1) % splits]
      const from = (i - joint.index + n) % n
      const to = (next.index - i + n) % n
      const shoulder = lod < 2 ? (from === 1 ? -0.72 : to === 1 ? 0.72 : 0) : 0
      const angle = plan.phase + tau * (i + shoulder) / n
      const { u, v, bay, support } = plan.section(angle)
      const wind = (u * cos + v * sin) * MARS_WIND[0] + (v * cos - u * sin) * MARS_WIND[1]
      const drift = Math.max(0, wind) ** 2
      const chip = unit(Math.round(128 * i / n) + 20) - 0.5
      const split = from === 0 ? joint.depth : 0
      const lean = from === 0 ? 0 : joint.lean
      const width = plan.cap * (0.09 + 0.91 / support) * (1 - 0.19 * bay) + chip * 0.026
      const wall = Math.max(0.27, width - split * 0.62)
      const toe = Math.min(1.17, width + 0.25 + 0.12 * bay + 0.09 * drift + chip * 0.15)
      const run = (toe - width) * Math.hypot(u * site.sx, v * site.sz)
      const ankle = ground(u * toe, v * toe)
      const knee = Math.max(0.18, ankle + run * 0.62 / site.sy + 0.045 * drift)
      // The floor may rise, but it never bends the rock bedding with it.
      const base = Math.min(0.365, Math.max(knee, ground(u * width, v * width) + 0.035))
      const tilt = (0.07 * u + 0.05 * v + chip * 0.06) / site.sy
      return { u, v, bay, wall, toe, base, drift, chip, lean, tilt, split }
    })

    // Build the toe from the sampled plain upward. Stop the windblown
    // mantle at different heights, even across neighbouring joint blocks.
    const apron = [
      [-1, 0, 0.28, 0.66, 1], [-1, 0, 0.38, 1], [-1, 0, 1], [-1, 0, 1],
    ][lod]
    for (const t of apron) {
      for (const { u, v, wall, toe, base, drift, chip, split } of sides) {
        const f = Math.max(0, t)
        const r = toe + f * (wall - toe) + 0.06 * chip * f * (1 - f)
        const sand = ground(u * r, v * r)
        const fill = f * f * (1 - f) * (0.18 * drift + 0.09 * chip - 0.27 * split)
        const y = sand + (base - sand) * f + fill
        point(u * r, t < 0 ? floor : y - (1 - f) * 0.04, v * r,
          1 - 0.14 * f - split * f, 0, f)
      }
    }

    // Hard horizons have a shallow soffit, a short upright nose, then
    // a shelf. Clip the first soft bed where the sand reaches the ledge.
    const benches = [0.47, 0.635, 0.785]
    const steps = [[0, 1, 2, 3], [0, 2, 3], [0, 2], []][lod]
    for (const [k, target] of benches.entries()) {
      const h = site.y + site.sy * target
      let best = -Infinity, horizon = target
      for (let j = -6; j <= 6; j++) {
        const offset = j * 0.006
        const phase = (h + offset * site.sy) * 0.48
        const score = marsStrataStep(phase) - Math.abs(offset) * 6
        if (score > best) { best = score; horizon = target + offset }
      }
      for (const step of steps) {
        for (const { u, v, chip, lean, tilt, split, wall, bay } of sides) {
          const h = horizon + tilt + [-0.022, -0.010, 0.018, 0.027][step]
          const back = wall - k * 0.035 + h * (lean - 0.30 * split) - bay * 0.027
          const resistance = 0.74 + 0.21 * Math.sin(7 * u + 5 * v + k * 3.2) + 0.13 * chip
          const ledge = [-0.021, 0.024, 0.022, -0.052][step] * resistance
          const r = Math.max(0.115, back + ledge)
          const light = [0.64, 0.84, 1, 0.91][step] - 1.35 * split
          point(u * r, h, v * r, light, 1)
        }
      }
    }

    // The exposed cap is an iron-rich ledge. Let each broken plate lean
    // independently and carry its cleft across the rim onto the table.
    const rim = [[0, 1, 2, 3, 4], [0, 1, 3, 4], [0, 2, 4], [0, 2, 4]][lod]
    const table = [[0.76, 0.49, 0.23], [0.64, 0.30], [0.51], [0.63, 0.29]][lod]
    const top = (x: number, z: number) => {
      const a = 8 * x + 5 * z + plan.phase, b = 13 * z - 7 * x
      return 0.996 + 0.008 * Math.sin(a) + 0.005 * Math.cos(b) + 0.009 * x
    }
    const lip = sides.map(({ wall, lean, split, chip, bay }) =>
      Math.max(0.18, wall + lean - 0.30 * split - 0.051 + 0.05 * chip - 0.03 * bay))
    for (const step of rim) {
      sides.forEach(({ u, v, split, tilt, chip }, i) => {
        const r = lip[i] + [-0.091, -0.082, -0.005, 0, -0.018][step]
        const h = [0.861, 0.90, 0.917, 0.984, 1][step]
        const y = step < 3 ? h + tilt : top(u * r, v * r) + h - 1 + chip * 0.012
        point(u * r, y - split * 0.068, v * r, [0.65, 0.53, 0.74, 0.85, 0.91][step] - split, 1, 0, 1)
      })
    }
    for (const t of table) {
      sides.forEach(({ u, v, split }, i) => {
        const r = (lip[i] - 0.018) * t
        const x = u * r, z = v * r, crack = split * smoothstep(0.3, 1, t)
        point(x, top(x, z) - crack * 0.088, z, 1 - crack, 1, 0, 1)
      })
    }
    point(0, floor - 0.03, 0, 0.6, 0)
    point(0, top(0, 0), 0, 1, 1, 0, 1)
    close(0, n)

    // Place fragments inside a triangle of the cap or the apron. The
    // barycentric anchor accounts for the uneven drift and every joint.
    const lastRing = vertices.length / 3 - 2 - n
    const count = [28, 15, 3, 0][lod]
    for (let i = 0; i < count; i++) {
      const rand = (j: number) => hash2(i, j, seed) / 0x100000000
      const onTop = i === 0 || i === 5 || i === 14 || i === 22
      const big = i < [8, 5, 0, 0][lod]
      const fan = i % 3 ? plan.collapse : plan.flank
      const a = onTop || i % 5 === 1 ? tau * rand(1) : fan + (rand(1) - 0.5) * 2.1
      const i0 = Math.floor(((a - plan.phase) / tau + 2) % 1 * n)
      const ring = onTop ? lastRing - n * Math.floor(table.length * rand(2))
        : n * (1 + Math.floor((apron.length - 2) * rand(2) ** (big ? 0.75 : 1.7)))
      const k = (ring + i0) * 3, b = (ring + (i0 + (onTop ? n - 1 : 1)) % n) * 3
      const t = onTop ? -3 * n : 3 * n
      const w = 0.12 + rand(4) * 0.5, v = rand(7) * (1 - w)
      const seat = (axis: number) => vertices[k + axis] * (1 - w - v) + vertices[k + t + axis] * w + vertices[b + axis] * v
      const x = seat(0), z = seat(2)
      const span = (big ? 0.057 + 0.051 * rand(3) : 0.017 + 0.026 * rand(3)) * (onTop ? 0.69 : 1) * Math.sqrt(site.sx * site.sz)
      const base = Math.max(seat(1), ground(x, z))
      const slope = onTop ? 0 : THREE.MathUtils.clamp((vertices[k + 1 + t] - vertices[k + 1]) * site.sy /
        Math.max(0.1, Math.hypot((vertices[k + t] - vertices[k]) * site.sx, (vertices[k + 2 + t] - vertices[k + 2]) * site.sz)), -0.32, 0.61)
      const c = Math.cos(a), s = Math.sin(a)
      const height = Math.min(onTop ? 0.075 : 0.20, span * (0.34 + 0.29 * rand(5)) / site.sy)
      const first = vertices.length / 3
      const corners = big ? (lod === 0 ? 8 : 7) : lod === 1 ? 5 : 6
      const layers = big ? 3 : 2
      for (let level = 0; level < layers; level++) {
        const h = level / (layers - 1)
        for (let j = 0; j < corners; j++) {
          const angle = tau * j / corners
          const r = span * (0.95 - 0.18 * h ** 3) * (1 + 0.09 * Math.sin(3 * angle + i) - 0.08 * Math.cos(4 * angle))
          const l = Math.sin(angle) * r, d = 0.69 * Math.cos(angle) * r + (rand(6) - 0.5) * l
          const y = base + height * (h - 0.39 + 0.19 * l / span) - d * slope / site.sy
          point(x + (c * d - s * l) / site.sx, y, z + (s * d + c * l) / site.sz, 0.53 + 0.39 * h, 1, 0, 0.62)
        }
      }
      point(x, base - height * 0.65, z, 0.53, 1)
      point(x, base + height * 0.68, z, 0.94, 1, 0, 0.62)
      close(first, corners)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  g.setAttribute('marsBed', new THREE.Uint8BufferAttribute(surface, 4, true))
  g.setIndex(indices)
  g.computeVertexNormals()
  if (toeCount) {
    // The vertical buried skirt must not shade the sand at the seam.
    // Bring the ground normal into local space before the batch scales it.
    const normal = g.getAttribute('normal')
    const up = new THREE.Vector3()
    for (let i = toeCount; i < 2 * toeCount; i++) {
      const u = vertices[3 * i] * site.sx, v = vertices[3 * i + 2] * site.sz
      sampler.heightAndNormalAt(site.x + u * cos + v * sin, site.z + v * cos - u * sin, up)
      up.set((up.x * cos - up.z * sin) * site.sx, up.y * site.sy, (up.x * sin + up.z * cos) * site.sz).normalize()
      normal.setXYZ(i, up.x, up.y, up.z)
    }
  }
  return g
}
