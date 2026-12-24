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

// Follow a joint right across the top, including both ends on the rim.
// Cut each crossed edge once. The neighbouring wall triangle must use
// the same new rim vertex or the step would open a hole in the collider.
function cutCap(vertices: number[], surface: number[], indices: number[], first: number,
  bottom: number, project: (x: number, z: number) => number, at: number) {
  const distances: number[] = []
  for (let i = first; i < vertices.length / 3; i++) {
    const d = project(vertices[3 * i], vertices[3 * i + 2]) - at
    distances[i] = Math.abs(d) < 0.002 ? 0 : d
  }
  const edges = new Map<number, number>()
  const stride = vertices.length / 3
  const cut = (a: number, b: number) => {
    if (a < first || b < first || a === bottom || b === bottom || distances[a] * distances[b] >= 0) return -1
    const key = Math.min(a, b) * stride + Math.max(a, b)
    const known = edges.get(key)
    if (known !== undefined) return known
    const t = distances[a] / (distances[a] - distances[b])
    const index = vertices.length / 3
    for (let k = 0; k < 3; k++) vertices.push(vertices[3 * a + k] * (1 - t) + vertices[3 * b + k] * t)
    for (let k = 0; k < 4; k++) surface.push(Math.round(surface[4 * a + k] * (1 - t) + surface[4 * b + k] * t))
    distances[index] = 0
    edges.set(key, index)
    return index
  }
  const end = indices.length
  for (let i = 0; i < end; i += 3) {
    if (indices[i] < first && indices[i + 1] < first && indices[i + 2] < first) continue
    for (let k = 0; k < 3; k++) {
      const a = indices[i + k], b = indices[i + (k + 1) % 3], c = indices[i + (k + 2) % 3]
      const ab = cut(a, b)
      if (ab < 0) continue
      const bc = cut(b, c), ca = cut(c, a)
      indices[i] = a
      indices[i + 1] = ab
      indices[i + 2] = ca < 0 ? c : ca
      if (ca >= 0) indices.push(ca, ab, c)
      if (bc >= 0) indices.push(ab, b, bc, ab, bc, c)
      else indices.push(ab, b, c)
      break
    }
  }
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
    const n = [32, 24, 16, 12][lod]
    const unit = (i: number) => hash2(i, 84, seed) / 0x100000000
    // Erosion across the old scarp leaves a narrow fin. Where the
    // cap itself gave way, a wider stump survives below the old rim.
    const wear = unit(202)
    const breadth = 0.40 + 0.60 * smoothstep(0, 0.78, wear)
    const original = site.archetype === 1 ? 1 : 0.69 + 0.26 * unit(26)
    const summit = original * (1 - 0.35 * smoothstep(0.69, 1, wear))
    const dip = tau * unit(16)
    const gradient = (0.006 + unit(17) * 0.026) * Math.min(1, site.sy / site.sx)
    const dipAt = (x: number, z: number) =>
      (x * site.sx * Math.cos(dip) + z * site.sz * Math.sin(dip)) * gradient / site.sy
    const capThickness = 0.065 + unit(18) * 0.072
    const top = (x: number, z: number) => {
      const a = 9 * x + 5 * z + plan.phase, b = 13 * z - 7 * x
      return summit + dipAt(x, z) + 0.011 * Math.sin(a) + 0.007 * Math.cos(b)
    }

    // Drop one or two plates along parallel bedding fractures. Offsets
    // are in metres so small remnants do not inherit giant steps.
    const strike = plan.phase + tau * unit(203)
    const axisX = Math.cos(strike) * site.sx, axisZ = Math.sin(strike) * site.sz
    const project = (x: number, z: number) => axisX * x + axisZ * z
    const plates = unit(204) < 0.57 ? 2 : 1
    const stepsAcross = Array.from({ length: plates }, (_, i) => ({
      fraction: (plates === 1 ? 0.5 : i ? 0.67 : 0.33) + (unit(205 + i) - 0.5) * 0.14,
      drop: Math.min(0.42 + 1.04 * unit(207 + i), 0.078 * summit * site.sy + 0.13) / site.sy,
      bevel: 0.10 + unit(209 + i) * 0.17,
    }))
    const totalDrop = stepsAcross.reduce((sum, joint) => sum + joint.drop, 0)

    // Shear a corner off the actual footprint. An occasional fracture
    // reaches nearly through the centre, leaving half the tower in rubble.
    const failure = plan.phase + tau * unit(211)
    const major = unit(212) < 0.24
    const breaks = 1 + Math.floor(2.65 * unit(213))
    const scars = Array.from({ length: breaks }, (_, i) => ({
      angle: failure + (i ? tau * (i + 0.44 * (unit(214 + i) - 0.5)) / breaks : 0),
      limit: i ? 0.56 + 0.15 * unit(217 + i) : major ? 0.13 : 0.32 + 0.21 * unit(220),
      width: 0.16 + unit(221 + i) * 0.43,
      depth: 0.035 + 0.105 * unit(224 + i),
    }))
    const section = (angle: number) => {
      const { u, v, support } = plan.section(angle)
      const radius = plan.cap * (0.08 + 0.92 / support)
      let wall = radius, split = 0, index = 0, best = -2
      for (const [k, scar] of scars.entries()) {
        const along = Math.cos(angle - scar.angle)
        if (along > best) { best = along; index = k }
        if (along <= 0) continue
        const crack = smoothstep(Math.cos(scar.width), 1, along)
        split = Math.max(split, scar.depth * crack)
        wall = Math.min(wall, scar.limit * plan.cap / along)
      }
      return { u, v: v * breadth, index, split, wall: Math.max(0.075, wall - split * 0.42), lost: radius - wall }
    }
    const sides = Array.from({ length: n }, (_, i) => {
      const angle = failure + tau * i / n
      const { u, v, index, split, wall, lost } = section(angle)
      const wind = (u * cos + v * sin) * MARS_WIND[0] + (v * cos - u * sin) * MARS_WIND[1]
      const drift = Math.max(0, wind) ** 2
      const chip = unit(Math.round(128 * i / n) + 30) - 0.5
      const lean = (unit(11 + index) - 0.68) * 0.12
      const retreat = Math.min(wall * 0.36, 0.22 * lost + 0.52 * split)
      const lip = Math.max(0.067, wall + 0.64 * lean - retreat + 0.038 * chip)
      const reach = Math.max(0, (0.71 + 0.32 * Math.sin(3 * angle + dip) + chip * 0.47) - 2.4 * split - 1.5 * lost)
      const under = lip - 0.044 * reach
      const soffit = top(u * under, v * under) - totalDrop - summit * capThickness * 1.18 + chip * 0.014
      const tilt = dipAt(u * wall, v * wall)
      return { u, v, index, angle, wall, drift, chip, lean, tilt, split, retreat, lip, reach, soffit }
    })

    // Only stone crosses the heightfield. Its buried vertical skirt has
    // no horizontal shelf where a second layer of sand could show through.
    for (const t of (lod <= 1 ? [-1, 0, 0.34, 1] : [-1, 0, 1])) {
      for (const { u, v, wall, drift, chip, split } of sides) {
        const f = Math.max(0, t)
        const r = wall + (1 - f) ** 2 * (0.042 + 0.037 * drift + chip * 0.064)
        const sand = ground(u * r, v * r)
        const foot = sand - (0.20 + unit(230) * 0.33 + 0.21 * chip) / site.sy
        const knee = Math.min(0.30 * summit, Math.max(0.13 * summit, sand + 0.08 + drift * 0.07))
        const y = Math.min(foot, knee - 0.045) * (1 - f) + knee * f
        point(u * r, t < 0 ? Math.min(floor, foot - 0.12) : y, v * r,
          1 - (0.13 + split) * f, f * 0.37, f)
      }
    }

    // The height available in metres limits how many beds can survive.
    // Only form a lip where weathering has removed the softer bed below.
    const height = summit * site.sy
    const roof = 1 - capThickness - 0.045
    const layers = Math.min(3, Math.max(1, Math.floor(height / (6.2 + 4.6 * unit(22)))))
    const weights = Array.from({ length: layers + 1 }, (_, k) => 0.65 + unit(182 + k) * 0.86)
    const total = weights.reduce((a, b) => a + b, 0)
    let cursor = 0.39
    const steps = [[0, 1, 2, 3], [0, 2, 3], [0, 2], []][lod]
    for (let k = 0; k < layers && steps.length; k++) {
      const unitBed = (j: number) => hash2(k, j, seed) / 0x100000000
      const interval = weights[k] * (roof - 0.39) / total
      cursor += interval
      const thickness = Math.min(interval * 0.46, (roof - cursor) * 0.60, (0.49 + 1.22 * unitBed(27)) / height)
      const hardness = 0.43 + 0.34 * unitBed(28) + 0.23 * marsStrataStep((site.y + height * cursor) * 0.48)
      const erodedSide = plan.phase + tau * unitBed(29)
      const stepBack = 0.012 + unitBed(30) * 0.052
      for (const step of steps) {
        for (const { u, v, angle, index, chip, lean, tilt, soffit, split, wall, retreat } of sides) {
          const level = cursor + thickness * [-0.72, -0.36, 0.38, 0.63][step]
          // Keep intact beds level. Compress only below a fallen cap so
          // the last ledge never cuts through its underside.
          const datum = 0.36 * summit + tilt
          const h = Math.min(level * summit + tilt, datum + (soffit - 0.01 - datum) * (level - 0.36) / (roof - 0.36))
          const intact = split ? 0 : smoothstep(-0.42, 0.70, Math.cos(angle - erodedSide) + chip * 0.25)
          const scour = intact * (0.25 + 0.75 * unitBed(index + 31))
          const exposure = hardness * scour
          const recession = retreat * smoothstep(0.34, 0.9, level) + stepBack * exposure
          const ledge = [-0.047, 0.049, 0.044, -0.025][step] * exposure
          const r = Math.max(0.062, wall + (level - 0.36) * lean - recession + ledge + chip * 0.012)
          const light = 0.94 - exposure * [0.40, 0.10, -0.06, 0.04][step] - 1.2 * split
          point(u * r, h, v * r, light, 1)
        }
      }
    }

    // The outside of the resistant bed is continuous with the walls.
    // Split only the top sheet and the triangles touching its perimeter.
    const rim = lod < 2 ? [0, 1, 2, 3] : [0, 1, 3]
    const first = vertices.length / 3 + n * (rim.length - 1)
    for (const step of rim) {
      for (const { u, v, split, chip, lip, reach } of sides) {
        const r = lip + reach * [-0.044, 0.031, 0.034, 0.008][step]
        const depth = summit * capThickness * [1.18, 0.90, 0.18, 0][step]
        const y = top(u * r, v * r) - depth + chip * 0.014 - (step === 3 ? 0 : totalDrop)
        point(u * r, y, v * r, [0.67, 0.78, 0.92, 0.96][step] - split, 1, 0, 1)
      }
    }
    for (const { u, v, lip } of sides) {
      const x = u * lip * 0.53, z = v * lip * 0.53
      point(x, top(x, z), z, 1, 1, 0, 1)
    }
    const bottom = vertices.length / 3
    point(0, floor - 0.03, 0, 0.6, 0)
    point(0, top(0, 0), 0, 1, 1, 0, 1)
    close(0, n)

    const extent = sides.map(({ u, v, lip }) => project(u * lip, v * lip))
    const low = Math.min(...extent), high = Math.max(...extent)
    for (const { fraction, drop, bevel } of stepsAcross) {
      const at = low + (high - low) * fraction
      if (lod < 2) {
        cutCap(vertices, surface, indices, first, bottom, project, at - bevel)
        cutCap(vertices, surface, indices, first, bottom, project, at + bevel)
      }
      for (let i = first; i < vertices.length / 3; i++) {
        if (i === bottom) continue
        const d = project(vertices[3 * i], vertices[3 * i + 2]) - at
        vertices[3 * i + 1] -= drop * smoothstep(-bevel, bevel, d)
      }
    }

    // Each chute has a few large blocks surrounded by small fragments.
    // Anchor to the actual ground, including beneath the far corners of
    // tilted stones. The large blocks persist at the next two distances.
    const piles = major ? 5 : 2 + breaks
    const scale = Math.sqrt(site.sx * site.sz)
    const count = [30, 14, 4, 0][lod]
    for (let i = 0; i < count; i++) {
      const k = i % piles
      const scar = scars[k < breaks ? k : 0]
      const rand = (j: number) => hash2(i, j, seed) / 0x100000000
      const a = scar.angle + (unit(260 + k) - 0.5) * (major ? 1.67 : 0.94)
      const { wall, u, v } = section(a)
      const big = i < piles
      const radius = scale * (big ? 0.066 + 0.075 * rand(2) : 0.009 + 0.064 * rand(2) ** 2)
      const run = (major ? 0.24 : 0.13) + unit(280 + k) * 0.175
      const spread = big ? 0 : 0.04 + 0.17 * rand(4)
      const azimuth = tau * rand(5)
      const dx = u * (wall + run) + Math.cos(azimuth) * spread
      const dz = v * (wall + run) + Math.sin(azimuth) * spread
      const fit = Math.min(1, (site.radius - 1.6 * radius) / Math.hypot(dx * site.sx, dz * site.sz))
      const x = dx * fit, z = dz * fit
      const yaw = a + rand(6) * 2.6
      const c = Math.cos(yaw), s = Math.sin(yaw)
      const height = radius * (0.52 + 0.82 * rand(7)) / site.sy
      const burial = (1 + rand(8)) / 3
      const base = ground(x, z) - burial * height
      const start = vertices.length / 3
      const corners = big ? (lod === 0 ? 9 : 7) : lod === 0 ? 6 : 5
      const rings = big && lod === 0 ? 4 : 2
      for (let level = 0; level < rings; level++) {
        const h = level / (rings - 1)
        for (let j = 0; j < corners; j++) {
          const angle = tau * j / corners
          const r = radius * (0.96 - 0.31 * h ** 4) * (1 + 0.12 * Math.sin(3 * angle + i) - 0.06 * Math.cos(4 * angle))
          const l = Math.sin(angle) * r, d = 0.69 * Math.cos(angle) * r + (rand(9) - 0.5) * l
          const px = x + (c * d - s * l) / site.sx, pz = z + (s * d + c * l) / site.sz
          const y = base + height * (0.08 + 0.76 * h + 0.13 * l / radius)
          point(px, level ? y : Math.min(y, ground(px, pz) - height * 0.22), pz,
            0.61 + 0.32 * h, h, 0, 0.57 * h)
        }
      }
      point(x, base, z, 0.53, 0)
      point(x, base + height, z, 0.94, 1, 0, 0.62)
      close(start, corners)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  g.setAttribute('marsBed', new THREE.Uint8BufferAttribute(surface, 4, true))
  g.setIndex(indices)
  g.computeVertexNormals()
  return g
}
