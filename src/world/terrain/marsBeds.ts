import * as THREE from 'three/webgpu'
import type { HeightSampler } from './sampler'
import { MARS_BEDS, marsStrataStep } from './marsRegolith'
import { hash2, smoothstep } from './noise'
import { matchMarsRimNormals } from './marsRunout'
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
  return { phase, collapse, flank, head, tilt, section }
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
  function close(first: number, n: number, splitTop = false) {
    const bottom = vertices.length / 3 - (splitTop ? 1 : 2), last = bottom - n
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n
      indices.push(bottom, first + i, first + j)
      if (!splitTop) indices.push(bottom + 1, last + j, last + i)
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
  let wallEnd = 0
  const rimVertices: number[] = []
  const stoneFeet: number[] = []
  if (yardang) {
    const n = [32, 28, 16, 12][lod]
    const sides = Array.from({ length: n }, (_, i) => {
      const angle = tau * i / n + plan.phase
      const { u, v, bay, toe, support } = plan.section(angle)
      const ankle = ground(u * toe, v * toe)
      return { angle, u, v, bay, support, ankle }
    })
    for (const row of courses[lod]) {
      const [h, radius, light] = beds[row]
      const level = Math.max(0, Math.min(h, 1))
      // Crisp wind-scoured horizontal bed flutes along the streamlined yardang flanks.
      const strataFlute = (marsStrataStep((site.y + level * site.sy) * MARS_BEDS.perMetre) - 0.5) * 0.085 * smoothstep(0.05, 0.25, level) * (1 - smoothstep(0.84, 1.0, level))
      for (const { angle, u, v, bay, support, ankle } of sides) {
        const joint = angle + plan.phase
        const rib = Math.sin(8 * joint + h) + 0.54 * Math.cos(13 * angle - 1.6 * h)
        const wash = 0.028 * Math.sin(5 * joint + 17 * h) + 0.026 * rib + strataFlute
        // Local X follows the wind. The prow erodes back more slowly than
        // the tail. The shoulders slope down from a narrow dorsal keel.
        const bed = level + plan.tilt * Math.sin(Math.PI * level)
        const r = Math.min(1.06, radius * ((1 - 0.26 * level * bay) / support + wash))
        const x = u * r - plan.head * level
        const z = v * r * (1 - 0.58 * u * r) * (1 - 0.53 * level)
        const relief = (0.035 * Math.sin(4 * angle + 3 * h) + 0.020 * rib) * Math.min(1, radius * 2)
        const height = (bed + relief) * Math.max(0.18, 1 - 0.49 * (x + plan.head) - 0.44 * Math.abs(z))
        point(x, row ? height + ankle * (1 - level) : floor, z, light, smoothstep(0, 0.18, h), 0, smoothstep(0.14, 0.45, h) * 0.65)
      }
    }
    point(0, floor - 0.03, 0, 0.6, 0)
    point(-plan.head, 1.006, 0, 1, 1, 0, 0.65)
    close(0, n)

    // Scatter angular broken sandstone debris down the two chutes. Sample each foot in world space so
    // the fragments sit in the actual ground, including on the downhill side.
    for (let i = 0; i < [16, 10, 4, 0][lod]; i++) {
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
          point(px, k ? y : Math.min(ground(px, pz), base) - height, pz, 0.65 + 0.35 * t, 1, 0, k ? 1 : 0.6)
        }
      }
      point(x, base - height * 1.2, z, 0.6, 0)
      point(x, base + height * 1.09, z, 1, 1, 0, 1)
      close(first, count)
    }
  } else {
    const unit = (i: number) => hash2(i, 84, seed) / 0x100000000
    const wear = unit(202)
    const original = site.archetype === 1 ? 1 : 0.72 + 0.24 * unit(26)
    const height = Math.min(site.radius / 2.04, site.sy * original * (1 - 0.28 * smoothstep(0.69, 1, wear)))
    const summit = height / site.sy
    // Work in tower heights on two joint sets, up to 19 degrees off
    // square. Every bed and both sides of a split inherit the same lines.
    const shear = (unit(19) - 0.5) * 0.68
    const dipX = (unit(16) - 0.5) * 0.058, dipZ = (unit(17) - 0.5) * 0.054
    const dip = (x: number, z: number) => dipX * x + dipZ * z
    // Each axis has a wide face next to several narrower ribs. Only
    // exposed edges need geometry, even where a joint crosses the bench.
    const grid = (width: number, offset: number) => {
      const wide = offset === 42 ? 1 + Math.floor(2 * unit(offset)) : Math.floor(4 * unit(offset))
      const spans = Array.from({ length: 4 }, (_, i) =>
        i === wide ? 4 : i === (wide + 1) % 4 ? 1 : 1.25 + unit(offset + i + 1) * 1.25)
      const total = spans.reduce((sum, v) => sum + v, 0)
      const lines = [-width / 2]
      for (const span of spans) lines.push(lines[lines.length - 1] + width * span / total)
      return lines
    }
    const xs = grid(1.34 + 0.22 * unit(26), 32), zs = grid(1.04 + 0.21 * unit(28), 42)
    const breach = unit(55) < 0.5 ? 1 : 2
    const front = unit(56) < 0.5 ? 0 : 3
    const absent = new Set([front * 4 + breach, (3 - front) * 4 + (3 - breach),
      front * 4 + (breach === 1 ? 3 : 0)])
    if (unit(70) < 0.6) absent.add((3 - front) * 4 + (breach === 1 ? 0 : 3))
    type Corner = { x: number; z: number }
    const outline: Corner[] = []
    const occupied = (i: number, j: number) => i >= 0 && i < 4 && j >= 0 && j < 4 && !absent.has(j * 4 + i)
    const next = new Map<number, number>()
    for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) {
      if (!occupied(i, j)) continue
      const a = j * 5 + i
      if (!occupied(i, j - 1)) next.set(a, a + 1)
      if (!occupied(i + 1, j)) next.set(a + 1, a + 6)
      if (!occupied(i, j + 1)) next.set(a + 6, a + 5)
      if (!occupied(i - 1, j)) next.set(a + 5, a)
    }
    let vertex = next.keys().next().value!
    for (let k = 0; k < next.size; k++) {
      outline.push({ x: xs[vertex % 5], z: zs[Math.floor(vertex / 5)] })
      vertex = next.get(vertex)!
    }
    const towerSide = unit(57) < 0.5 ? 1 : -1
    const towerX = towerSide * (xs[4] + 0.25 + 0.1 * unit(59))
    const towerZ = (unit(58) - 0.5) * 0.54
    const w = 0.088 + 0.046 * unit(60), d = 0.1 + 0.07 * unit(61)
    const tower = [{ x: towerX - w, z: towerZ - d }, { x: towerX + w, z: towerZ - d },
      { x: towerX + w, z: towerZ + d }, { x: towerX - w, z: towerZ + d }]

    // The surface rises almost vertically through the resistant beds.
    // Round only the last few centimetres where each ledge catches light.
    const ledge = 0.53 + 0.05 * unit(62)
    const bedHeights = [0, 0.27, 0.398, ledge, ledge + 0.067, 0.86 + 0.05 * unit(63), 1]
    const bevel = Math.min(0.01, 0.16 / height)
    const localX = (x: number, z: number) => (x + shear * z) * height / site.sx
    const localZ = (z: number) => z * height / site.sz
    function wall(path: Corner[], last: number, detached: boolean) {
      const edges = path.map(({ x, z }, i) => {
        const end = path[(i + 1) % path.length]
        const dx = Math.sign(end.x - x), dz = Math.sign(end.z - z)
        return { x, z, dx, dz, length: Math.hypot(end.x - x, end.z - z) }
      })
      const first = vertices.length / 3
      const rim: THREE.Vector2[] = []
      const rand = (i: number, key: number) => hash2(i, key + (detached ? 500 : 100), seed) / 0x100000000
      const block = edges.map(({ length }, i) => ({
        lean: (rand(i, 3) < 0.18 ? -1 : 1) * (0.053 + 0.115 * rand(i, 4)),
        fault: (rand(i, 5) - 0.5) * Math.min(0.032, 0.5 / height),
        missing: 0.025 + 0.105 * rand(i, 6) ** 2,
        turn: length * (rand(i, 8) - 0.5) * 0.13,
      }))
      const shoulder = unit(74) < 0.5 ? 1 : -1
      const ring = (bed: number, h: number, erosion: number, light: number, cap = false) => {
        const start = vertices.length / 3
        const setback = edges.map((_, i) => {
          // Neighbouring courses shear in opposite directions. At a
          // broken corner a single missing slab goes farther back.
          const sign = (i + bed) % 2 ? 1 : -1
          const slip = sign * Math.min(0.024, (0.055 + 0.24 * rand(i, 100 + bed)) / height)
          const lost = bed === 2 + Math.floor(rand(i, 10) * 5) && rand(i, 11) < 0.28
          const across = Math.min(edges[(i + 1) % edges.length].length, edges[(i + edges.length - 1) % edges.length].length)
          const pinch = smoothstep(0.18, 0.8, rand(i, 40 + bed))
          const lean = (Math.max(h, 0.25) - 0.59) * block[i].lean
          return THREE.MathUtils.clamp(0.02 + lean + slip + (lost ? 0.062 : 0) + erosion * pinch, -0.033, across * 0.31)
        })
        for (const [i, edge] of edges.entries()) {
          const { x, z, dx, dz, length } = edge
          const before = (i + edges.length - 1) % edges.length, prev = edges[before]
          const turn = prev.dx * dz - prev.dz * dx
          const open = !turn && rand(i, 7) < 0.42
          const width = Math.min(prev.length, length)
          const radius = Math.min(0.13 * width, bevel * (0.22 + rand(i, 12 + bed)) + erosion * 0.22)
          const sx = x - dz * setback[i] - (turn ? prev.dz * setback[before] : 0)
          const sz = z + dx * setback[i] + (turn ? prev.dx * setback[before] : 0)
          // A joint displaces the whole sequence. Above the upper
          // parting, broken slabs lower one shoulder of the skyline.
          const emit = (px: number, pz: number, shade: number, spall = 0) => {
            const end = block[i]
            const shift = end.turn * spall
            px -= dz * shift
            pz += dx * shift
            px += 0.018 * Math.sin(pz * 10 + bed * 0.4 + plan.phase)
            pz += 0.015 * Math.sin(px * 13 - bed * 0.6)
            const chip = 0.009 * Math.sin(px * 23 + pz * 15) + 0.003 * Math.sin(pz * 34 - px * 12)
            const collapse = 0.096 * smoothstep(0.25, 0.72, shoulder * px)
            const notch = shade < 0.5 ? 0.065 : 0
            const drop = (collapse + end.missing + notch + spall * 0.025) * smoothstep(0.52, 1, h)
            const y = h ? (h + dip(px, pz) + end.fault + chip - drop) * summit : floor
            // Mark exposed caprock vertices as rock so flat mesa roofs never receive dune ripples.
            point(localX(px, pz), y, localZ(pz), light * shade, cap ? 0.85 : 1, 0, cap ? 0.85 : 0)
            if (cap || !h) rim.push(new THREE.Vector2(px, pz))
          }
          if (turn && lod < 2) {
            const nick = turn < 0 ? 0 : radius * 2.8 * rand(i, 61 + bed) ** 4
            emit(sx - prev.dx * (radius + nick), sz - prev.dz * (radius + nick), 1)
            emit(sx + dx * radius, sz + dz * radius, 0.96)
          } else if (open && lod < 2) {
            const depth = Math.min(0.085, width * 0.30) * (0.48 + rand(i, bed + 20) * 0.52)
            emit(x - prev.dz * setback[before] - dx * radius, z + prev.dx * setback[before] - dz * radius, 1)
            emit(sx - dz * depth, sz + dx * depth, 0.31)
            emit(sx + dx * radius, sz + dz * radius, 1)
          } else emit(sx, sz, 1)
          if (lod === 0 && length > 0.22) {
            // Hollow out the exposed part of a bed between its two
            // intact shoulders. Short faces have room for one chip.
            const hollow = rand(i, bed + 30) ** 2 * 0.052
            const count = length > 0.36 ? 3 : 1
            for (let j = 1; j <= count; j++) {
              const f = j / (count + 1)
              const after = (i + 1) % edges.length, following = edges[after]
              const bend = dx * following.dz - dz * following.dx
              const lo = turn * setback[before] + radius
              const hi = length - bend * setback[after] - 0.15 * Math.min(length, following.length)
              const along = lo + (hi - lo) * (f + 0.08 * (rand(i, 51 + j) - 0.5))
              const scoop = Math.sin(Math.PI * f) ** 4
              const inset = setback[i] + hollow * scoop
              emit(x + dx * along - dz * inset, z + dz * along + dx * inset, 1 - 3 * hollow * scoop, f - 0.5)
            }
          }
        }
        const n = vertices.length / 3 - start
        if (cap || !h) {
          for (const [a, b, c] of THREE.ShapeUtils.triangulateShape(rim, [])) {
            indices.push(start + a, start + (cap ? c : b), start + (cap ? b : c))
          }
          rim.length = 0
        }
        if (start > first) for (let i = 0; i < n; i++) {
          const a = start + i, b = start + (i + 1) % n
          indices.push(a - n, a, b - n, b - n, a, b)
        }
      }
      ring(1, 0, 0, 0.5)
      for (let k = 1; k <= last; k++) {
        const h = bedHeights[k], low = bedHeights[k - 1]
        const recess = 0.017 + 0.018 * marsStrataStep((site.y + low * height) * MARS_BEDS.perMetre)
        if (lod === 0 && k > 1) {
          ring(k, low + bevel, recess, 0.45)
          ring(k, low + 2 * bevel, 0.007, 0.63)
          ring(k, low + 3 * bevel, 0, 0.9)
        }
        if (lod === 0 || (lod === 1 && k === last)) ring(k, h - bevel, 0, 0.97)
        if (lod < 2 || k === last || k === 3 || (k === 5 && lod === 2)) ring(k, h, bevel, 1, k === last)
        if (lod === 1 && k < last) ring(k, h + bevel, recess, 0.51)
      }
    }
    wall(outline, 6, false)
    wall(tower, unit(66) < 0.5 ? 4 : 5, true)

    // Stepped weathered upper caprock terrace aligned with the mesa's own conjugate joint grid
    // (xs/zs + shear) so aerial views read as eroded sedimentary strata, never a flat plate or round lump.
    if (lod < 2) {
      const capCells: [number, number][] = []
      for (let j = 1; j <= 2; j++) for (let i = 1; i <= 2; i++) {
        if (occupied(i, j)) capCells.push([i, j])
      }
      if (capCells.length > 0) {
        const [ci, cj] = capCells[Math.floor(unit(240) * capCells.length)]
        // Span 1-2 adjoining intact interior cells along the joint axes, inset safely inside the cap rim.
        const x0 = xs[ci] + (xs[ci + 1] - xs[ci]) * (0.14 + 0.08 * unit(241))
        const x1 = xs[ci + 1] - (xs[ci + 1] - xs[ci]) * (0.12 + 0.08 * unit(242))
        const z0 = zs[cj] + (zs[cj + 1] - zs[cj]) * (0.14 + 0.08 * unit(243))
        const z1 = zs[cj + 1] - (zs[cj + 1] - zs[cj]) * (0.12 + 0.08 * unit(244))
        const xm = x0 + (x1 - x0) * (0.44 + 0.14 * unit(245))
        const zm = z0 + (z1 - z0) * (0.44 + 0.14 * unit(246))
        // Place the fan hub strictly inside the intact quadrant [x0..xm, z0..zm] so the L-shape is always star-convex.
        const cx = x0 + (xm - x0) * 0.55, cz = z0 + (zm - z0) * 0.55
        // L-shaped broken sandstone remnant terrace with a stepped notch cut along a cross-joint.
        const capPoly: [number, number][] = [
          [x0, z0], [x1, z0], [x1, zm], [xm, zm], [xm, z1], [x0, z1],
        ]
        const capRise = (0.042 + 0.032 * unit(247)) * summit
        const capFirst = vertices.length / 3
        const capLevels = [0, 0.82, 1]
        for (const t of capLevels) {
          const inset = t > 0.9 ? 0.08 : t === 0 ? -0.04 : 0
          for (let k = 0; k < capPoly.length; k++) {
            const [ox, oz] = capPoly[k]
            const px = ox + (cx - ox) * inset + 0.012 * Math.sin(oz * 14 + k)
            const pz = oz + (cz - oz) * inset + 0.012 * Math.cos(ox * 13 - k)
            const y = t === 0
              ? (0.78 + dip(px, pz)) * summit
              : (0.985 + dip(px, pz) + 0.006 * Math.sin(px * 21 + pz * 17)) * summit + capRise * t
            point(localX(px, pz), y, localZ(pz), t === 0 ? 0.65 : t > 0.9 ? 0.96 : 0.76, 1, 0, 0.85)
          }
        }
        point(localX(cx, cz), (0.75 + dip(cx, cz)) * summit, localZ(cz), 0.6, 1, 0, 0.85)
        point(localX(cx, cz), (0.985 + dip(cx, cz)) * summit + capRise * 1.03, localZ(cz), 1, 1, 0, 0.85)
        close(capFirst, capPoly.length)
      }
    }
    wallEnd = indices.length

    // Feed the apron from inside the wall, including the backs of alcoves.
    // A crest in front of the rock leaves an exposed pyramid on the fan.
    const falls = Array.from(absent, cell => {
      const i = cell % 4, j = Math.floor(cell / 4)
      const x = (xs[i] + xs[i + 1]) / 2, z = (zs[j] + zs[j + 1]) / 2
      return { x: x + shear * z, z, direction: j ? 1 : -1, width: xs[i + 1] - xs[i] }
    })
    const fans = outline.map(({ x, z }, i) => {
      const b = outline[(i + 1) % outline.length]
      const dx = b.x - x + shear * (b.z - z), dz = b.z - z
      const inset = 0.095 / Math.hypot(dx, dz)
      const u = x + shear * z - dz * inset, v = z + dx * inset
      const h = ground((u + dx / 2) * height / site.sx, localZ(v + dz / 2)) / summit
      const rise = Math.min(3.6 / height, 0.25) * (0.79 + 0.21 * unit(130 + i))
      return { u, v, dx, dz, peak: h + rise }
    })
    const foot = vertices.length / 3
    // Reuse the near shell's 616 samples. Spend fewer beneath the rock
    // and beyond the toe, with more around each visible contour.
    const segments = [56, 22, 12, 10][lod], rows = [11, 8, 5, 4][lod]
    const radii = lod === 0 ? [2, 1.5, 1.31, 1.16, 1.03, 0.91, 0.8, 0.69, 0.58, 0.46, 0.31, 0]
      : Array.from({ length: rows + 1 }, (_, i) => 2 * (1 - i / rows))
    const apron = (x: number, z: number, perimeter: boolean) => {
      let relief = -Infinity
      for (const { u, v, dx, dz, peak } of fans) {
        const t = THREE.MathUtils.clamp(((x - u) * dx + (z - v) * dz) / (dx * dx + dz * dz), 0, 1)
        const a = x - u - t * dx, b = z - v - t * dz
        const fan = peak - 0.56 * Math.sqrt(a * a + b * b + 0.05 ** 2)
        // Round the valley between adjoining slopes without steepening either.
        const overlap = Math.max(0, 0.09 - Math.abs(fan - relief))
        relief = Math.max(relief, fan) + overlap * overlap / 0.36
      }
      const px = x * height / site.sx, pz = localZ(z)
      const land = ground(px, pz)
      const excess = (summit * relief - land) / summit
      const blend = perimeter ? 0 : smoothstep(0, 0.18, excess)
      const fill = Math.max(0, excess + 0.13)
      const rise = excess > 0.13 ? excess : fill * fill / 0.52
      // Bury the tail. At the actual intersection the light and normal
      // have already handed back to the terrain, including far meshes.
      const y = land + summit * (perimeter ? -0.055 : rise - 0.012 * (1 - blend))
      if (perimeter || blend < 1) rimVertices.push(vertices.length / 3)
      point(px, y, pz, 1 - 0.07 * blend, 0, blend)
    }
    for (let row = 0; row < rows; row++) {
      const r = radii[row]
      for (let j = 0; j < segments; j++) {
        const a = tau * j / segments
        apron(r * Math.cos(a), r * Math.sin(a), !row)
      }
    }
    point(0, floor - 0.03, 0, 0.6, 0)
    apron(0, 0, false)
    close(foot, segments)

    // Start each fall at an empty cell. The first slabs lean together,
    // then smaller chips spread wider as the fall runs out. Project onto
    // the actual fan triangles so a small chip cannot float over a gully.
    const seat = (x: number, z: number) => {
      const angle = ((Math.atan2(z, x) / tau + 1) % 1) * segments
      const i = Math.min(segments - 1, Math.floor(angle)), j = (i + 1) % segments
      // Intersect the radial line with the chord, then use barycentric
      // weights within the same diagonal used by close().
      const step = tau / segments, theta = (angle - i) * step
      const radial = Math.hypot(x, z) * Math.cos(theta - step / 2) / Math.cos(step / 2)
      let row = 0
      while (row < rows - 1 && radial < radii[row + 1]) row++
      const high = radii[row], low = radii[row + 1]
      const f = THREE.MathUtils.clamp((high - radial) / (high - low), 0, 1)
      const w = Math.sin(theta) / (Math.sin(theta) + Math.sin(step - theta)) * (high + (low - high) * f)
      const y = (k: number) => vertices[(foot + row * segments + k) * 3 + 1]
      if (!low) return y(i) * (1 - f - w / high) + y(j) * (w / high) + y(segments + 1) * f
      if (w <= (1 - f) * high) return y(i) * (1 - f - w / high) + y(j) * (w / high) + y(i + segments) * f
      const b = (w - (1 - f) * high) / low
      return y(j) * (1 - f) + y(i + segments) * (f - b) + y(j + segments) * b
    }
    // Each alcove feeds one or two narrow runs. Four thick slabs lead
    // the fall. Concentrate the splinters around their downhill ends.
    const count = [15 * falls.length, 7 * falls.length, 3, 0][lod]
    for (let i = 0; i < count; i++) {
      const rand = (key: number) => hash2(i, 800 + key, seed) / 0x100000000
      const fan = i % falls.length
      const { x, z, direction, width } = falls[fan]
      const rank = Math.floor(i / falls.length)
      const slab = rank < 4, chip = rank >= 7
      // At middle distance give spare triangles to the larger splinters.
      // Each has two five-sided rings and two caps.
      if (lod === 1 && !slab && indices.length / 3 + 20 > 2500) break
      const track = rank === 0 ? 0 : rank === 1 || (rank > 3 && rand(1) < 0.36) ? -1 : 1
      const drift = (unit(180 + fan) - 0.5) * 0.43
      const run = slab ? [0.08, 0.26, 0.32, 0.51][rank] + (rand(2) - 0.5) * 0.08 :
        0.21 + (chip ? 0.55 : 0.44) * (1 - rand(2) ** 1.6)
      const spread = drift * run + track * (0.065 + 0.15 * run) + (rand(3) - 0.5) * (slab ? 0.07 : 0.19)
      const u = x + spread, v = z + direction * run
      const radius = slab ? Math.min(width * 0.67, [0.159, 0.129, 0.107, 0.098][rank] * (0.9 + 0.2 * rand(4))) :
        (chip ? 0.012 + 0.024 * rand(4) ** 2 : 0.038 + 0.05 * rand(4) ** 2) * (1.2 - run * 0.68)
      if (Math.hypot(u, v) + radius * 1.6 > 1.97) continue
      const px = u * height / site.sx, pz = localZ(v)
      const thickness = summit * Math.min(slab ? 1 - bedHeights[5] : 0.94 / height, radius * (0.83 + 0.42 * rand(5)))
      const base = Math.max(ground(px, pz), seat(u, v)) - thickness * (0.18 + 0.14 * rand(6))
      const yaw = (rand(7) - 0.5) * 1.83 + (slab && rank % 2 ? Math.PI : 0)
      const c = Math.cos(yaw), s = Math.sin(yaw)
      const lean = (rand(8) - 0.5) * 0.36
      const drag = direction * (0.12 + rand(9) * 0.35)
      const first = vertices.length / 3
      const depth = 0.51 + 0.30 * rand(11)
      const broken = !lod && slab
      const seam = 0.42 + 0.18 * rand(55)
      const start = tau * rand(56)
      const worn = (v: number) => Math.sign(v) * Math.abs(v) ** 0.63
      // A joint leaves a straight face. Across from it one corner is
      // missing and a bite interrupts the short edge. Paired points at
      // either end of the fracture let a layer end halfway across the top.
      const q = rand(57) * 0.48 - 0.28, r = rand(58) * 0.44 - 0.25
      const gap = 0.035 + 0.045 * rand(59)
      const outline = slab ? [
        [-0.95, -0.86], [q, -0.86], [q + gap, -0.86], [0.74 + 0.18 * rand(60), -0.86],
        ...(rank < 2 ? [[0.98, -0.35 - 0.18 * rand(61)]] : []),
        [0.48 + 0.2 * rand(62), -0.12 + 0.23 * rand(63)], [0.89, 0.43 + 0.35 * rand(64)],
        ...(rank === 1 ? [[0.48, 0.93]] : []),
        [r + gap, 0.8], [r, 0.84], ...(rank < 3 ? [[-0.52, 0.95]] : []),
        [-0.92, 0.15 + 0.45 * rand(65)],
      ] : []
      // At middle distance drop the narrow split but keep every outside
      // corner and its bevel. Without it the cap shades like a dome.
      const right = outline.length - (rank < 3 ? 4 : 3)
      const bite = rank < 2 ? 5 : 4
      const keep = !slab || broken ? null : lod === 1
        ? outline.map((_, k) => k).filter(k => k !== 1 && k !== 2 && k !== right)
        : [0, 3, bite + 1, outline.length - 1]
      const corners = keep?.length ?? (broken ? outline.length : chip ? 4 : 5)
      const drop = 0.09 + rand(66) * 0.12
      const lost = rand(67) < 0.5
      const rim = Array.from({ length: corners }, (_, j) => {
        const k = keep ? keep[j] : j
        const angle = start + (k + 0.22 * (rand(12 + k) - 0.5)) * tau / corners
        const a = slab ? outline[k][0] : worn(Math.cos(angle)) * (0.83 + 0.16 * rand(20 + k))
        const b = slab ? outline[k][1] * depth : worn(Math.sin(angle)) * depth * (0.86 + 0.13 * rand(30 + k))
        const split = slab && (k >= 2 && k <= right) === lost
        const crack = split && (k === 1 || k === 2 || k === right || k === right + 1)
        return { a, b, split, crack, nick: rand(40 + k) - 0.5 }
      })
      // Carry the bed plane through the buried edge. Resetting it to
      // world Y there squeezed several metres of relief into the foot.
      const phase = 2 + rand(68) * 3.8
      const bedShift = (tilt: number) => THREE.MathUtils.clamp((phase - tilt * site.sy) / 10, 0, 1)
      // Keep the vertical slab sides crisp up to 91% height before the top chamfer so vertex
      // normals stay steep instead of bending upward and reflecting sunset sky down the side face.
      const levels = slab
        ? lod >= 2 ? [0, 1] : broken && rank < 2 ? [0, seam, 0.91, 1] : [0, 0.91, 1]
        : lod ? [0, 1] : chip ? [0, 0.91] : [0, 0.72, 0.96]
      stoneFeet.push(first, corners)
      for (const h of levels) for (const { a, b, split, crack, nick } of rim) {
        const setback = h > 0.93 ? (slab ? 0.062 + nick * 0.06 : 0.15 + nick * 0.13) :
          h === 0 ? -0.07 : h === seam ? 0.048 : 0
        const scale = radius * (1 - setback)
        const dx = (c * a - s * b) * scale, dz = (s * a + c * b) * scale
        const bx = px + dx * height / site.sx, bz = pz + localZ(dz)
        const sand = Math.max(ground(bx, bz), seat(u + dx, v + dz))
        const level = h - (split && h >= 0.91 ? drop : 0)
        const tilt = (a * scale * lean - dz * drag) * summit
        const y = base + thickness * (level + nick * 0.068) + tilt
        const by = h ? Math.max(sand + thickness * (0.24 * level), y) : sand - thickness * (0.09 + 0.08 * nick)
        // Sand gathers against the sheltered end. Keep wall=1 continuously into the sand so no
        // atlas or pale sand band bleeds upward onto the exposed lower side of a fallen stone.
        const dusty = h === seam && dz * direction < -radius * 0.3
        const shade = dusty ? 0.89 : h === 1 && crack ? 0.29 : h === seam ? 0.42 : h === 0.91 || h === 0.72 ? 0.74 : 0.97
        point(bx, by, bz, shade, 1, slab ? bedShift(tilt) : 0, dusty ? 0.5 : 1)
      }
      if (broken) {
        const top = vertices.length / 3 - corners
        point(px, base - thickness * 0.45, pz, 0.76, 1, slab ? bedShift(0) : 0, 1)
        close(first, corners, true)
        // A shallow dogleg in the break. Fan each half out from its
        // own edge, keeping the short exposed riser between them.
        const leftEdge = top + corners + 1, rightEdge = leftEdge + 1
        const bend = (rand(69) - 0.5) * 0.16
        for (const k of [1, 2]) {
          const a = ((q + r) * 0.5 + bend + (k - 1) * gap) * radius
          const h = rim[k].split ? 1 - drop : 1
          const tilt = (lean - s * drag) * a * summit
          const y = base + thickness * h + tilt
          point(px + c * a * height / site.sx, y, pz + localZ(s * a), rim[k].split ? 0.30 : 0.90, 1, bedShift(tilt), 1)
        }
        for (let k = 0; k < corners; k++) {
          if (k === 1 || k === right) continue
          const hub = k > 1 && k < right ? rightEdge : leftEdge
          const a = top + k, b = top + (k + 1) % corners
          if (k !== corners - 1 && k !== right - 1) {
            indices.push(hub, b, a)
            continue
          }
          // Shallow spall flake in the sheared bedding plane (avoid deep pinched pyramid dents).
          const pit = vertices.length / 3
          const mid = (j: number) => (vertices[3 * hub + j] + vertices[3 * a + j] + vertices[3 * b + j]) / 3
          const y = mid(1) - thickness * (0.008 + 0.012 * rand(70 + k))
          const offset = (surface[4 * hub + 2] + surface[4 * a + 2] + surface[4 * b + 2]) / (3 * 255)
          point(mid(0), y, mid(2), rim[k].split ? 0.88 : 0.76, 1, offset, 1)
          indices.push(hub, b, pit, b, a, pit, a, hub, pit)
        }
        indices.push(top + 1, leftEdge, top + 2, top + 2, leftEdge, rightEdge,
          leftEdge, top + right + 1, rightEdge, rightEdge, top + right + 1, top + right)
        continue
      }
      if (corners === 4) {
        // The small pieces close across the diagonal, leaving the saved
        // cap vertices for the split faces on the parent stone.
        const top = first + corners
        indices.push(first, first + 1, first + 2, first, first + 2, first + 3,
          top, top + 2, top + 1, top, top + 3, top + 2)
        for (let a = first; a < top; a++) {
          const b = a === first + 3 ? first : a + 1
          indices.push(a, a + 4, b, b, a + 4, b + 4)
        }
        continue
      }
      point(px, base - thickness * 0.45, pz, 0.76, 1, slab ? bedShift(0) : 0, 1)
      const crown = slab ? 1 - drop / 2 : 1.025
      const y = base + thickness * crown
      point(px, y, pz, 1, 1, slab ? bedShift(0) : 0, 1)
      close(first, corners)
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  g.setAttribute('marsBed', new THREE.Uint8BufferAttribute(surface, 4, true))
  g.setIndex(indices)
  g.computeVertexNormals()
  if (wallEnd) shadeOverhangs(g, site, wallEnd)
  if (rimVertices.length) matchMarsRimNormals(g, rimVertices, site, sampler)
  // Only the sand fan meets the ground tangentially. On a steep stone,
  // an upward rim normal makes the relief gradient singular and reflects
  // a band of sky. Bisect the two side faces without the buried cap.
  const normal = g.getAttribute('normal')
  const edge = new THREE.Vector3(), previous = new THREE.Vector3()
  const scale = new THREE.Vector3(site.sx, site.sy, site.sz)
  for (let i = 0; i < stoneFeet.length; i += 2) {
    const first = stoneFeet[i], count = stoneFeet[i + 1]
    for (let k = -1; k < count; k++) {
      const a = 3 * (first + (k + count) % count), b = 3 * (first + (k + 1) % count)
      edge.set((vertices[b + 2] - vertices[a + 2]) * site.sz, 0, (vertices[a] - vertices[b]) * site.sx).normalize()
      if (k >= 0) {
        previous.add(edge).multiply(scale).normalize()
        normal.setXYZ(first + k, previous.x, 0, previous.z)
      }
      previous.copy(edge)
    }
  }
  return g
}

// Give the underside its own weight even when it meets a much longer
// wall. At the outer lip a normal taken from the underside alone can
// point through the bevel. Then the terrain bump gradient divides by a
// near-zero projected area and lights isolated pixels on the shaded side.
function shadeOverhangs(g: THREE.BufferGeometry, site: TerrainOutcropping, end: number) {
  const p = g.getAttribute('position'), normal = g.getAttribute('normal'), index = g.index!.array
  const sum = new Map<number, THREE.Vector3>()
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  for (let i = 0; i < end; i += 3) {
    a.fromBufferAttribute(p, index[i])
    b.fromBufferAttribute(p, index[i + 1])
    c.fromBufferAttribute(p, index[i + 2])
    if (Math.max(a.y, b.y, c.y) <= 0) continue
    const face = b.sub(a).cross(c.sub(a))
    if (face.y >= 0 || -face.y / site.sy < Math.hypot(face.x / site.sx, face.z / site.sz) * 0.8) continue
    for (let k = i; k < i + 3; k++) {
      const v = index[k], n = sum.get(v)
      if (n) n.add(face)
      else sum.set(v, face.clone())
    }
  }
  const scale = new THREE.Vector3(site.sx, site.sy, site.sz)
  for (const n of sum.values()) n.divide(scale).normalize()
  // Keep the shared normal inside the bevel's visible hemisphere. Only
  // the bordering faces constrain it. An interior underside stays down.
  for (let i = 0; i < end; i += 3) {
    if (!sum.has(index[i]) && !sum.has(index[i + 1]) && !sum.has(index[i + 2])) continue
    a.fromBufferAttribute(p, index[i])
    b.fromBufferAttribute(p, index[i + 1])
    c.fromBufferAttribute(p, index[i + 2])
    const face = b.sub(a).cross(c.sub(a)).divide(scale).normalize()
    for (let k = i; k < i + 3; k++) {
      const n = sum.get(index[k])
      if (!n) continue
      const dot = n.dot(face)
      if (dot < 0.5) n.addScaledVector(face, 0.58 - dot).normalize()
    }
  }
  for (const [v, n] of sum) {
    n.multiply(scale).normalize()
    normal.setXYZ(v, n.x, n.y, n.z)
  }
}
