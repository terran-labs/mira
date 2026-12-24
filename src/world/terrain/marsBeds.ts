import * as THREE from 'three/webgpu'
import type { HeightSampler } from './sampler'
import { marsStrataStep } from './marsRegolith'
import { hash2, smoothstep } from './noise'
import type { OutcropArchetype, TerrainOutcropping } from './TerrainOutcroppings'

// Leave room for a foreground cliff even if all other silhouettes are visible.
export const MARS_SITE_LIMIT = 14
export const MARS_SKIRT = -0.26

// A resistant bed breaks away in ledges. Follow its cross section from the
// buried skirt to the centre of the cap. The third column shades recessed beds.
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
  const band = 0.65 + 0.65 * rand(30)
  const retreat = 0.24 + 0.25 * rand(31)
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
  return { phase, collapse, flank, head, cap, tilt, band, retreat, section }
}

export function marsBeds(site: TerrainOutcropping, sampler: HeightSampler, lod: OutcropArchetype): THREE.BufferGeometry {
  const seed = hash2(Math.round(site.x * 128), Math.round(site.z * 128), sampler.data.seed)
  const plan = jointPlan(site, seed)
  const yardang = site.archetype === 2
  const vertices: number[] = [], cavity: number[] = [], indices: number[] = []
  function point(x: number, y: number, z: number, light: number, wall: number) {
    vertices.push(x, y, z)
    cavity.push(light, wall)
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
  const n = [32, 28, 20, 12][lod]
  const sides = Array.from({ length: n }, (_, i) => {
    const angle = tau * i / n + plan.phase
    const { u, v, bay, toe, support } = plan.section(angle)
    const ankle = ground(u * toe, v * toe)
    const wall = plan.cap * (0.14 + 0.86 / support) * (1 - plan.retreat * bay)
    // At 32 degrees a metre of fall sheds 1.6 metres of rubble. Stop the
    // slope at the first standing bed rather than burying the cliff.
    const run = Math.hypot(u * site.sx, v * site.sz) * (toe - wall)
    const knee = Math.max(0.26, Math.min(0.49, ankle + run * 0.625 / site.sy))
    return { angle, u, v, bay, toe, support, ankle, knee, wall }
  })
  for (const row of courses[lod]) {
    const [h, radius, light] = beds[row]
    const level = Math.max(0, Math.min(h, 1))
    for (const { angle, u, v, bay, toe, support, ankle, knee, wall } of sides) {
      const joint = angle + plan.phase
      const rib = Math.sin(8 * joint + h) + 0.54 * Math.cos(13 * angle - 1.6 * h)
      const wash = 0.028 * Math.sin(5 * joint + 17 * h) + 0.024 * rib
      if (yardang) {
        // Local X follows the wind. The prow erodes back more slowly than
        // the tail. The shoulders slope down from a narrow dorsal keel.
        const bed = level + plan.tilt * Math.sin(Math.PI * level)
        const r = radius * ((1 - 0.26 * level * bay) / support + wash)
        const x = u * r - plan.head * level
        const z = v * r * (1 - 0.58 * u * r) * (1 - 0.53 * level)
        const relief = (0.035 * Math.sin(4 * angle + 3 * h) + 0.018 * rib) * Math.min(1, radius * 2)
        const height = (bed + relief) * Math.max(0.18, 1 - 0.49 * (x + plan.head) - 0.44 * Math.abs(z))
        point(x, row ? height + ankle * (1 - level) : floor, z, light, smoothstep(0, 0.21, h))
        continue
      }
      // Fit the whole apron to the ground, then follow the exposed course
      // vertically. The cap stays at the neighbouring scarp's elevation.
      if (row <= 6) {
        const t = level / beds[6][0]
        const r = toe + (wall - toe) * t + wash * Math.sin(Math.PI * t)
        const y = ankle + (knee - ankle) * t
        point(u * r, row ? y : floor, v * r, 0.95 + wash, smoothstep(0.68, 1, t))
        continue
      }
      const t = (level - beds[6][0]) / (1 - beds[6][0])
      const spall = 0.5 + 0.5 * Math.sin(3 * joint + t * 12 * plan.band)
      const rim = smoothstep(0.82, 0.93, h) * (1 - 0.8 * bay)
      const y = knee + (1 - knee) * t + 0.011 * rib * radius - bay * rim * 0.068
      // The mesh follows the long beds at their world height. The shader
      // resolves the finer lateral warp and the partings within each bed.
      const ledge = marsStrataStep((site.y + y * site.sy) * 0.48)
      const cut = (ledge - 0.5) * (0.04 + 0.055 * spall)
      const eroded = wall * (1 - 0.055 * t - 0.14 * bay * t) + wash + cut
      const overhang = rim * (0.034 + 0.057 * spall)
      const capRadius = row < 22 ? 1 : radius / beds[21][1]
      const r = (eroded + overhang) * capRadius
      point(u * r, y, v * r, 0.85 + 0.15 * ledge, 1)
    }
  }
  point(0, floor - 0.03, 0, 0.6, 0)
  point(yardang ? -plan.head : 0, 1.006, 0, 1, 1)
  close(0, n)

  // Scatter debris down the two chutes. Sample each foot in world space so
  // the fragments sit in the actual ground, including on the downhill side.
  for (let i = 0; i < [16, 10, 5, 0][lod]; i++) {
    const rand = (j: number) => hash2(i, j, seed) / 0x100000000
    const big = i < 6
    const a = (i % 3 ? plan.collapse : plan.flank) + (rand(1) - 0.5) * 1.48
    const { u, v, toe } = plan.section(a)
    const d = Math.min(1.14, toe + rand(2) * (big ? 0.16 : 0.33))
    const x = u * d, z = v * d * (yardang ? 1 - 0.44 * u : 1)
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
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  g.setAttribute('marsBed', new THREE.Float32BufferAttribute(cavity, 2))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}