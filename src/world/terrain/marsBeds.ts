import * as THREE from 'three/webgpu'
import type { HeightSampler } from './sampler'
import { marsStrataStep } from './marsRegolith'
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
  const rimVertices: number[] = []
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
          point(px, k ? y : Math.min(ground(px, pz), base) - height, pz, 0.65 + 0.35 * t, 1)
        }
      }
      point(x, base - height * 1.2, z, 0.6, 0)
      point(x, base + height * 1.09, z, 1, 1)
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
    const beds = [0, 0.27, 0.398, ledge, ledge + 0.067, 0.86 + 0.05 * unit(63), 1]
    const bevel = Math.min(0.01, 0.16 / height)
    const localX = (x: number, z: number) => (x + shear * z) * height / site.sx
    const localZ = (z: number) => z * height / site.sz
    // Record only the broad faces. Cut into their triangles after all
    // rings are stitched so the small scars need no full extra course.
    const scars: number[] = []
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
      let previousHeight = 0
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
          const open = !turn && rand(i, 7) < 0.37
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
            point(localX(px, pz), y, localZ(pz), light * shade, cap ? 0.35 : 1, 0, cap ? 0.35 : 0)
            if (cap || !h) rim.push(new THREE.Vector2(px, pz))
          }
          if (turn && lod < 2) {
            const nick = turn < 0 ? 0 : radius * 2.8 * rand(i, 61 + bed) ** 4
            emit(sx - prev.dx * (radius + nick), sz - prev.dz * (radius + nick), 1)
            emit(sx + dx * radius, sz + dz * radius, 0.96)
          } else if (open && lod < 2) {
            const depth = Math.min(0.08, width * 0.28) * (0.48 + rand(i, bed + 20) * 0.52)
            emit(x - prev.dz * setback[before] - dx * radius, z + prev.dx * setback[before] - dz * radius, 1)
            emit(sx - dz * depth, sz + dx * depth, 0.31)
            emit(sx + dx * radius, sz + dz * radius, 1)
          } else emit(sx, sz, 1)
          if (lod === 0 && length > 0.22) {
            // Hollow out the exposed part of a bed between its two
            // intact shoulders. Short faces have room for one chip.
            const hollow = rand(i, bed + 30) ** 2 * 0.048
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
          if (!lod && bed > 1 && h - previousHeight > 0.045 && rand(i, 71 + bed) < 0.46) {
            const width = Math.hypot((vertices[a * 3] - vertices[b * 3]) * site.sx,
              (vertices[a * 3 + 2] - vertices[b * 3 + 2]) * site.sz)
            if (width > 0.85) scars.push(indices.length + (rand(i, 81 + bed) < 0.5 ? 0 : 3))
          }
          indices.push(a - n, a, b - n, b - n, a, b)
        }
        previousHeight = h
      }
      ring(1, 0, 0, 0.5)
      for (let k = 1; k <= last; k++) {
        const h = beds[k], low = beds[k - 1]
        const recess = 0.017 + 0.018 * marsStrataStep((site.y + low * height) * 0.48)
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
    // A narrow fracture or a small triangular pit entirely inside the
    // original face. The lips share the old plane and the floor is sunk
    // in metres along its inward normal, including on overhangs.
    const scale = new THREE.Vector3(site.sx, site.sy, site.sz)
    for (const offset of scars.slice(0, 90)) {
      const [a, b, c] = indices.slice(offset, offset + 3)
      const at = (i: number) => new THREE.Vector3().fromArray(vertices, 3 * i).multiply(scale)
      const A = at(a), B = at(b), C = at(c)
      const rand = (j: number) => hash2(offset, j, seed) / 0x100000000
      const pit = rand(1) < 0.45
      const centre = A.clone().lerp(B, 0.28 + rand(2) * 0.44).lerp(C, 0.18 + rand(3) * 0.36)
      const sink = C.clone().sub(A).cross(B.clone().sub(A)).setLength(0.025 + rand(4) * 0.066)
      const push = (v: THREE.Vector3, light: number) =>
        point(v.x / site.sx, v.y / site.sy, v.z / site.sz, light, 1)
      const lip = vertices.length / 3
      const reach = pit ? 0.11 : 0.48 + rand(5) * 0.36
      const left = centre.clone().lerp(A, reach), right = centre.clone().lerp(B, reach)
      const pointOnLip = left.clone().lerp(right, 0.22 + rand(6) * 0.56)
      const tip = pointOnLip.clone().lerp(C, pit ? 0.12 : 0.024)
      push(left, 0.95)
      push(right, 0.94)
      push(tip, 0.86)
      push(pointOnLip.lerp(tip, 0.42).add(sink), 0.24)
      for (let i = 0; i < 3; i++) {
        const j = (i + 1) % 3, p = lip + i, q = lip + j
        const u = [a, b, c][i], v = [a, b, c][j]
        if (!i) indices.splice(offset, 3, u, v, p)
        else indices.push(u, v, p)
        indices.push(v, q, p, p, q, lip + 3)
      }
    }

    // The transverse section of each fall grades from a 34 degree
    // slope to a tangent contact with the sand. Take their upper envelope
    // so fans merge below the alcoves, including on sloping ground.
    const falls = Array.from(absent, cell => {
      const i = cell % 4, j = Math.floor(cell / 4)
      const x = (xs[i] + xs[i + 1]) / 2, z = (zs[j] + zs[j + 1]) / 2
      return { x: x + shear * z, z, direction: j ? 1 : -1, width: xs[i + 1] - xs[i] }
    })
    const fans = outline.map(({ x, z }, i) => {
      const b = outline[(i + 1) % outline.length]
      const u = x + shear * z, v = z
      const dx = b.x + shear * b.z - u, dz = b.z - v
      return { u, v, dx, dz, rise: 0.24 + unit(130 + i) * 0.11 }
    })
    const foot = vertices.length / 3
    const segments = [44, 22, 12, 10][lod], rows = [14, 8, 5, 4][lod]
    const apron = (x: number, z: number, perimeter: boolean) => {
      let relief = -1
      for (const { u, v, dx, dz, rise } of fans) {
        const t = THREE.MathUtils.clamp(((x - u) * dx + (z - v) * dz) / (dx * dx + dz * dz), 0, 1)
        const run = Math.hypot(x - u - t * dx, z - v - t * dz)
        relief = Math.max(relief, rise - 0.68 * run)
      }
      for (const fall of falls) {
        const run = (z - fall.z) * fall.direction
        const across = Math.abs(x - fall.x - run * shear)
        const margin = Math.max(0, across - 0.55 * Math.max(0, run) - 0.13 * fall.width)
        const slope = 0.68 * Math.hypot(run, across) + 0.84 * margin
        relief = Math.max(relief, 0.48 - slope)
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
      const r = 2 * (1 - row / rows)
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
      const level = THREE.MathUtils.clamp(rows * (1 - radial / 2), 0, rows - 1.001)
      const row = Math.floor(level), f = level - row
      const w = Math.sin(theta) / (Math.sin(theta) + Math.sin(step - theta)) * (rows - level)
      const y = (k: number) => vertices[(foot + row * segments + k) * 3 + 1]
      const high = rows - row
      if (w <= (1 - f) * high) return y(i) * (1 - f - w / high) + y(j) * (w / high) + y(i + segments) * f
      const b = (w - (1 - f) * high) / (high - 1)
      return y(j) * (1 - f) + y(i + segments) * (f - b) + y(j + segments) * b
    }
    const count = [124, 16, 6, 0][lod]
    for (let i = 0; i < count; i++) {
      const rand = (key: number) => hash2(i, 800 + key, seed) / 0x100000000
      const { x, z, direction, width } = falls[i % falls.length]
      const rank = Math.floor(i / falls.length)
      const run = rank < 2 ? 0.06 + 0.13 * rank : 0.11 + 0.65 * rand(1)
      const radius = Math.min(width * 0.45, rank === 0 ? 0.145 : rank === 1 ? 0.098 :
        (0.028 + 0.063 * rand(2) ** 2) * (1 - run))
      const spread = rank === 0 ? 0 : rank === 1 ? radius : (rand(3) - 0.5) * (0.24 + run * 0.78)
      const u = x + spread, v = z + direction * run
      if (Math.hypot(u, v) + radius * 1.4 > 1.97) continue
      const px = u * height / site.sx, pz = localZ(v)
      const thickness = summit * (rank < 2 ? Math.min(radius * 1.08, 1 - beds[5]) : radius * (0.4 + 0.65 * rand(4)))
      const anchor = Math.max(ground(px, pz), seat(u, v))
      const base = anchor - thickness * (0.36 + 0.16 * rand(5))
      const yaw = (rand(6) - 0.5) * 1.65
      const c = Math.cos(yaw), s = Math.sin(yaw)
      // Each slab tapers downhill. The two halves of the first fall
      // share a split line but settle at different angles. Use a single
      // triangular rim and two tips for the many smaller fragments.
      const slab = rank < 3 && lod < 2
      const corners = slab ? 5 : 3
      const split = i === 0 && lod < 2
      const lean = (rand(7) - 0.5) * 0.54
      const drag = direction * (0.34 + rand(9) * 0.36)
      for (const half of split ? [-1, 1] : [0]) {
        const start = vertices.length / 3
        const centre = half * radius * 0.48
        const tilt = lean + half * 0.19
        for (const h of slab ? [0, 1] : [0.48]) {
          for (let k = 0; k < corners; k++) {
            const angle = tau * (k + 0.37 * rand(10 + k)) / corners
            const reach = radius * (0.69 + rand(20 + k) * 0.42) * (1 - h * rand(40 + k) * 0.34)
            const a = reach * Math.cos(angle) * (half ? 0.46 : 1)
            const b = reach * Math.sin(angle) * (0.47 + 0.32 * rand(8))
            const dx = c * (a + centre) - s * b, dz = s * (a + centre) + c * b
            const chip = (rand(30 + k) - 0.5) * (slab ? 0.23 : 0.67)
            const y = base + thickness * (h + chip - h * 0.31 * direction * b / radius)
            point(px + dx * height / site.sx, y + (a * tilt - dz * drag) * summit,
              pz + localZ(dz), 0.52 + 0.42 * h, 1, 0, 0.48 * h)
          }
        }
        const cx = px + c * centre * height / site.sx, cz = pz + localZ(s * centre)
        const footY = Math.max(ground(cx, cz), seat(u + c * centre, v + s * centre))
        point(cx, Math.min(base, footY) - thickness * 0.12, cz, 0.5, 1)
        point(cx, base + thickness * 1.08 - s * centre * drag * summit, cz, 1, 0.65, 0, 0.48)
        close(start, corners)
      }
    }
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
  g.setAttribute('marsBed', new THREE.Uint8BufferAttribute(surface, 4, true))
  g.setIndex(indices)
  g.computeVertexNormals()
  if (rimVertices.length) matchMarsRimNormals(g, rimVertices, site, sampler)
  return g
}
