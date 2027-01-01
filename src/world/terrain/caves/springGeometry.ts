import { smoothstep as ease } from '../noise'
import { LOOK_GLACIAL, LOOK_SWAMP } from '../routeSurface'
import { CLEAR_LANE_HALF, clearLaneDistance, floorAt, FLOOR_LIFT, hasSpringFan, springProfile, toLocal, type CavernPlacement } from './cavernShape'
import { fanReach, poolFloor, POOL_RINGS, POOL_SIDES, SPRING_MIRRORS, terrace } from './springBed'
import type { CavernRockMesh } from './cavernVolume'

const { abs, cos, exp, hypot, max, min, sin } = Math
const bell = (d: number) => exp(-d * d)
const scalar = ['volcanic', 'skin', 'occlusion', 'ao', 'fill', 'mouth', 'glow'] as const

/** The worker transfers the typed arrays alongside the rest of the rock. */
export interface SpringPatch {
  springFloor?: Float32Array
  springWet?: Float32Array
  springPositions?: Float32Array
  springFlow?: Float32Array
  springIndices?: Uint32Array
  springNormals?: Float32Array
}

/** Split shared edges only once, including edges on the boundary of the fan.
 * The two triangles incident on each new vertex cost two additional faces.
 * Use a common resolution on both profiles so a quality switch never moves a wheel. */
function refine(rock: CavernRockMesh, importance: (i: number, j: number, p: Float32Array) => number) {
  const count = rock.skin.length
  const capacity = count + 1100
  function grow(a: Float32Array, stride = 1) {
    const b = new Float32Array(capacity * stride)
    b.set(a)
    return b
  }
  const p = grow(rock.positions, 3), n = grow(rock.normals, 3)
  const attributes = scalar.map(key => grow(rock[key]))
  let size = count, faces = rock.indices
  for (let pass = 0; pass < 3 && size < capacity; pass++) {
    const scores = new Map<number, number>()
    const key = (a: number, b: number) => min(a, b) * capacity + max(a, b)
    for (let i = 0; i < faces.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        const a = faces[i + k], b = faces[i + (k + 1) % 3]
        if (a > b) continue
        const score = importance(3 * a, 3 * b, p)
        if (score > 1) scores.set(key(a, b), score)
      }
    }
    if (!scores.size) break
    const edges = [...scores.keys()].sort((a, b) => scores.get(b)! - scores.get(a)!).slice(0, capacity - size)
    const mid = new Map<number, number>()
    for (const edge of edges) {
      const a = Math.floor(edge / capacity), b = edge % capacity
      const i = size++
      mid.set(edge, i)
      for (let k = 0; k < 3; k++) {
        p[3*i+k] = (p[3*a+k] + p[3*b+k]) / 2
        n[3*i+k] = (n[3*a+k] + n[3*b+k]) / 2
      }
      const norm = hypot(n[3*i], n[3*i+1], n[3*i+2]) || 1
      for (let k = 0; k < 3; k++) n[3*i+k] /= norm
      for (const field of attributes) field[i] = (field[a] + field[b]) / 2
    }
    const next: number[] = []
    for (let i = 0; i < faces.length; i += 3) {
      let a = faces[i], b = faces[i+1], c = faces[i+2]
      let d = mid.get(key(a,b)), e = mid.get(key(b,c)), f = mid.get(key(c,a))
      if (!d && !e && !f) next.push(a,b,c)
      else if (d && e && f) next.push(a,d,f, d,b,e, f,e,c, d,e,f)
      else {
        // Rotate until AB is split and CA is whole.
        while (!d || f) {
          ;[a,b,c] = [b,c,a]
          ;[d,e,f] = [e,f,d]
        }
        if (e) next.push(a,d,c, d,e,c, d,b,e)
        else next.push(a,d,c, d,b,c)
      }
    }
    faces = new Uint32Array(next)
  }
  rock.positions = p.slice(0, size * 3)
  rock.normals = n.slice(0, size * 3)
  rock.indices = faces
  scalar.forEach((key, k) => { rock[key] = attributes[k].slice(0, size) })
}

/** Follow the branch from the low lip back towards the hall. The wet run
 * braids out and rejoins, without raising the floor of the turnaround. */
function outlet(c: CavernPlacement) {
  const pool = c.mineralPool!
  const source = toLocal(c, pool.x, pool.z, { s: 0, t: 0 })
  const branch = c.branches!.reduce((a, b) => a.pocketRadius > b.pocketRadius ? a : b)
  const u = -branch.dirS, v = -branch.dirT
  const phase = (c.seed & 255) * 0.02454
  return (s: number, t: number) => {
    const x = s - source.s, y = t - source.t
    const along = x * u + y * v
    if (along < 3) return 0
    const bend = sin(along * 0.24 + phase) * 1.65 + sin(along * 0.51) * 0.55
    const w = 0.9 + 0.34 * sin(along * 0.41 + phase)
    const d = y * u - x * v - bend
    const stream = 1 - ease(0, 1.85, abs(d) - w * 0.55)
    const arm = (1 - ease(0, 1.25, abs(d - 3.2 * sin(along * 0.235)))) * 0.74
    return max(stream, arm) * ease(3, 5, along) * ease(branch.length + 3, branch.length - 1, along)
  }
}

/** Grow calcite directly on the cave's own triangles before making the
 * collider. Wetness is applied to the existing rock material after AO. */
export function growSpring(c: CavernPlacement, rock: CavernRockMesh, look: number) {
  if (!hasSpringFan(c)) return
  const mire = look === LOOK_SWAMP
  const pool = c.mineralPool!
  const x = pool.x - c.centreX, z = pool.z - c.centreZ
  const dx = (pool.fallX - pool.x) / (0.56 * pool.radius)
  const dz = (pool.fallZ - pool.z) / (0.56 * pool.radius)
  const tall = c.kind !== 'volcano-chamber'
  const height = tall ? 8.35 : 5.52
  const sign = tall ? -1 : 1
  const phase = (c.seed & 255) * 0.02454
  const run = outlet(c)
  refine(rock, (i, j, p) => {
    const a = (p[i] + p[j]) * 0.5 - x
    const b = (p[i+2] + p[j+2]) * 0.5 - z
    const h = (p[i+1] + p[j+1]) * 0.5 - pool.surface
    if (h < -1 || h > height + 1 || abs(a) > 22 || abs(b) > 22) return 0
    const u = fanReach(c, a * dx + b * dz), v = sign * (b * dx - a * dz)
    if (u < 6 || u > 14.5 || abs(v) > 7) return 0
    const width = 6.5 - 4.8 * h / height
    if (abs(v + 1.8 * h / height) > width) return 0
    const ledge = h < 1.6 && u > 8 && u < 13 && v > -6 && v < 3.4
    const target = ledge ? 0.23 : h > height - 1 ? 0.39 : 0.6
    return hypot(p[i]-p[j], p[i+1]-p[j+1], p[i+2]-p[j+2]) / target
  })
  const { positions: p, normals: n, indices } = rock
  const mask = new Float32Array(rock.skin.length)
  const patch: number[] = []
  const film = new Float32Array(rock.skin.length)
  const levels = new Float32Array(rock.skin.length)
  const local = { s: 0, t: 0 }
  for (let i = 0; i < p.length; i += 3) {
    const h = p[i+1] - pool.surface
    if (h < -1 || h > height + 1.5 || rock.skin[i/3] > 0.001) continue
    const wx = p[i] + c.centreX, wz = p[i+2] + c.centreZ
    const { s, t } = toLocal(c, wx, wz, local)
    const grade = floorAt(c, s) + FLOOR_LIFT
    const floor = ease(0.3, 0.84, n[i+1]) * ease(2.5, 1.6, h)
    let wet = run(s,t) * floor
    let shore = 0, calcite = 0
    const u = fanReach(c, (p[i]-x)*dx + (p[i+2]-z)*dz), v = sign * ((p[i+2]-z)*dx - (p[i]-x)*dz)
    if (u > -10 && u < 16 && abs(v) < 13) {
      const clearance = clearLaneDistance(c, s, t) - CLEAR_LANE_HALF
      const bed = springProfile(c, wx, wz, grade)
      // Across the shallow bank the floor rises about six cm per metre.
      // Wick water a little farther up the rough patches of the shoreline.
      const wick = 0.024 + 0.006 * sin(2.7*u + phase) + 0.004 * cos(3.1*v)
      const bank = ease(wick + 0.008, 0.002, bed - pool.surface)
      const foot = ease(6, 10, u) * ease(7.5, 5, abs(v)) * ease(15, 13, u)
      const fall = ease(height, 0, h)
      const seam = h - height + 0.14*(v+1.8) + 0.052*sin(4*v + phase)
      const axis = v + 1.8 - fall * 1.65 + 0.13*sin(1.3*h + phase)
      const width = 1.5 + (tall ? 3.45 : 5.1) * fall
      const face = ease(6, 8.4, u) * ease(15, 13, u) * ease(1.24, 0.54, (abs(axis) + 0.12*sin(4*v+2*h)) / width)
        * ease(0.71, 0.06, seam) * ease(0.12, 1.1, h) * ease(0.28, 2.1, clearance)
      const flute = axis / (1.35 - 0.45*fall)
      const fold = 1.24*bell((flute+0.5)/1.58) + 0.87*bell((flute-1.95)/0.83) + 0.59*bell((flute+3.2)/0.75)
      const ribs = 0.13*sin(6.1*flute + sin(2.3*flute) + 0.37*h) + 0.08*sin(3.9*flute + phase)
      const lip = ease(1.25, 0.57, abs(v+1.8)) * (0.5*bell((seam-0.24)/0.33) - 0.36*bell((seam+0.21)/0.2))
      // Narrow runs stay on the rock down to the toes. Break up the weaker
      // lobe before it meets the two stronger ones.
      const groove = bell((flute + 0.53 + 0.15*sin(h*1.6))/0.39)
        + 0.74*bell((flute - 1.6)/0.29) * ease(height, 2, h)
        + 0.53*bell((flute + 2.76)/0.32) * ease(3.1, 1.4, h)
      film[i/3] = face * groove
      const grow = face * (0.22 + fold + ribs * ease(height, height-1.8, h) * (0.76+0.48*sin(flute+h)) + lip) * (1-floor)
      p[i] += grow * (0.24*n[i] - 0.76*dx)
      p[i+2] += grow * (0.24*n[i+2] - 0.76*dz)
      p[i+1] += floor * (bed-p[i+1]) + grow * 0.15*n[i+1]
      shore = floor * bank
      if (mire) calcite = foot * floor * ease(0.05, 0.24, p[i+1] - pool.surface)
      if (floor > 0.95) {
        const level = terrace(c, u, v, clearance)
        const depth = pool.surface + level - p[i+1]
        if (level && depth > 0 && depth < 0.14) levels[i/3] = level
      }
      mask[i/3] = min(1, floor * (bank + foot + 0.8) + face * 2)
      wet = max(wet, floor * max(0.58 * bank, foot * 0.84), face * (0.76 + 0.18*cos(6*flute)))
    }
    if (wet > 0) patch.push(i/3, 1 - max(0.4*wet, 0.34*shore) + 0.72*calcite, wet)
  }
  rock.springWet = new Float32Array(patch)
  const acc = new Float32Array(n.length)
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3*indices[i], b = 3*indices[i+1], d = 3*indices[i+2]
    if (!mask[a/3] && !mask[b/3] && !mask[d/3]) continue
    const x1=p[b]-p[a], y1=p[b+1]-p[a+1], z1=p[b+2]-p[a+2]
    const x2=p[d]-p[a], y2=p[d+1]-p[a+1], z2=p[d+2]-p[a+2]
    for (const k of [a,b,d]) {
      acc[k] += y1*z2-z1*y2
      acc[k+1] += z1*x2-x1*z2
      acc[k+2] += x1*y2-y1*x2
    }
  }
  for (let i=0; i<n.length; i+=3) {
    const k = mask[i/3]
    if (!k) continue
    const len = hypot(acc[i],acc[i+1],acc[i+2]) || 1
    for (let j=i;j<i+3;j++) n[j] += k * (acc[j]/len - n[j])
    const length = hypot(n[i], n[i+1], n[i+2]) || 1
    for (let j=i;j<i+3;j++) n[j] /= length
  }
  springWater(c, rock, film, levels, mire)
  if (look !== LOOK_GLACIAL) bakeSpringLight(c, rock, levels, mire)
}

/** Integrate patches of the flooded bed, not a lamp at the pool centre.
 * Grid squares cover equal areas even under the finely divided fan.
 * Use only the inside of the cave. Light dies away within seven metres. */
function bakeSpringLight(c: CavernPlacement, rock: CavernRockMesh, levels: Float32Array, mire: boolean) {
  // Cold and hot light must never meet across a triangle. A mixed cave
  // keeps all of its original lighting, including any distant hearth.
  if (rock.glow.some(value => value !== 0)) return
  const { x, z, surface, radius, fallX, fallZ } = c.mineralPool!
  const alongX = (fallX - x) / (radius * 0.56), alongZ = (fallZ - z) / (radius * 0.56)
  const reach = radius / 0.64
  const step = 1.5
  const taps: number[] = []
  for (let a = -reach; a <= reach; a += step) {
    for (let b = -reach; b <= reach; b += step) {
      const bed = poolFloor(c, rock.springFloor!, x + a, z + b)
      if (bed === undefined || bed >= surface) continue
      const depth = surface - bed
      taps.push(x + a - c.centreX, z + b - c.centreZ, step * step * min(1, depth / 0.4), 0)
    }
  }
  // A small contribution from each filled shelf reaches up the fan.
  // Sample once per square metre so a finer wall never adds more light.
  const { positions: p, normals: n } = rock
  const seen = new Set<number>()
  for (let k = 0; k < levels.length; k++) {
    if (!levels[k]) continue
    const key = Math.floor(p[k*3])*4096 + Math.floor(p[k*3+2])
    if (seen.has(key)) continue
    seen.add(key)
    taps.push(p[k*3], p[k*3+2], 0.5, levels[k])
  }
  const cx = x - c.centreX, cz = z - c.centreZ
  for (let k = 0; k < rock.glow.length; k++) {
    const i = 3 * k, dy = surface - p[i+1]
    if (rock.skin[k] > 0.001 || dy < -7 || dy > 1
      || abs(p[i] - cx) > reach + 7 || abs(p[i+2] - cz) > reach + 7) continue
    let light = 0
    for (let j = 0; j < taps.length; j += 4) {
      const dx = taps[j] - p[i], dz = taps[j+1] - p[i+2], h = dy + taps[j+3]
      const r2 = dx*dx + h*h + dz*dz
      if (r2 >= 49) continue
      const facing = (n[i]*dx + n[i+1]*h + n[i+2]*dz) / Math.sqrt(1 + r2)
      const falloff = 1 - r2 / 49
      light += taps[j+2] * max(0, 0.28 + 0.72 * facing) * falloff * falloff / (2 + r2)
    }
    const u = fanReach(c, (p[i] - cx)*alongX + (p[i+2] - cz)*alongZ)
    const v = (p[i+2] - cz)*alongX - (p[i] - cx)*alongZ
    const foot = ease(6, 9, u) * ease(14, 12, u) * ease(6, 3, abs(v)) * ease(-4.2, -0.5, dy)
    const strength = light * ((mire ? 0.055 : 0.68) + 2.4 * foot)
    if (strength > 0) rock.glow[k] = -0.105 * strength / (1 + strength)
  }
}

/** The floor clips this surface at the waterline. Its outside row lies
 * under dry stone. The wet film above it follows the rock normals. */
function springWater(c: CavernPlacement, rock: CavernRockMesh, film: Float32Array, levels: Float32Array, mire: boolean) {
  const pool = c.mineralPool!
  const x = pool.x - c.centreX, z = pool.z - c.centreZ
  const dx = (pool.fallX - pool.x) / (pool.radius * 0.56)
  const dz = (pool.fallZ - pool.z) / (pool.radius * 0.56)
  const p: number[] = [], flow: number[] = [], n: number[] = [], faces: number[] = []
  const rings = POOL_RINGS, sides = POOL_SIDES
  const extension = max(0, pool.radius / 0.64 - 13)
  for (let row = 0; row <= rings; row++) {
    const r = row * 11.9 / rings
    for (let j = 0; j < (row ? sides : 1); j++) {
      const a = 2 * Math.PI * j / sides
      const u = 3.4 + extension / 2 + r * (1 + extension / 23.8) * cos(a)
      const v = r*sin(a)/1.12 + (c.kind === 'volcano-chamber' ? 0.4 : -0.4)
      const px = x + u*dx - v*dz, pz = z + u*dz + v*dx
      const i = p.length / 3, next = i + (j === sides-1 ? 1-sides : 1)
      p.push(px, pool.surface, pz)
      n.push(0,1,0)
      flow.push(u - 7.65 - extension, v + (c.kind === 'volcano-chamber' ? 0.9 : -0.9), mire ? -1.5 : -1, 0)
      if (row === 1) faces.push(0,next,i)
      else if (row > 1) faces.push(i-sides,next,i, i-sides,next-sides,next)
    }
  }
  // Project the wet triangles onto their own basin's water level. At
  // the dry neighbour the water thins to nothing. Never join two levels.
  const pools = new Map<number, Map<number, number>>()
  const xyz = rock.positions
  function flooded(i: number, level: number) {
    let layer = pools.get(level)
    if (!layer) pools.set(level, layer = new Map())
    const known = layer.get(i)
    if (known !== undefined) return known
    const j = p.length / 3
    layer.set(i, j)
    const h = pool.surface + level
    const a = xyz[3*i] - x, b = xyz[3*i+2] - z
    p.push(xyz[3*i], h, xyz[3*i+2])
    n.push(0, 1, 0)
    flow.push(a*dx+b*dz-11-extension, b*dx-a*dz, -1, levels[i] === level ? (h - xyz[3*i+1])*0.78 : 0)
    return j
  }
  // The rock uses at most 2,200 extra faces on either profile. Keep
  // whole basins in the remaining 1,300 and leave room for the film.
  const basins = new Map<number, number[]>()
  for (let k = 0; k < rock.indices.length; k += 3) {
    const a = rock.indices[k], b = rock.indices[k+1], d = rock.indices[k+2]
    const level = max(levels[a], levels[b], levels[d])
    if (!level) continue
    let patch = basins.get(level)
    if (!patch) basins.set(level, patch = [])
    patch.push(a, b, d)
  }
  for (const [level, patch] of basins) {
    if (faces.length + patch.length > 1050 * 3) continue
    for (const i of patch) faces.push(flooded(i, level))
  }
  // Include whole vertex fans, fading to zero at every outside edge.
  // A hard stop halfway through a fan would show an isolated bright triangle.
  const uses = new Uint16Array(film.length)
  for (const index of rock.indices) uses[index]++
  const selected = new Set<number>()
  let remaining = 1300 - faces.length / 3 - (mire ? 2*SPRING_MIRRORS : 0)
  const candidates: number[] = []
  for (let i = 0; i < film.length; i++) if (film[i] > 0.035) candidates.push(i)
  for (const i of candidates.sort((a, b) => film[b] - film[a])) {
    if (remaining < uses[i]) break
    selected.add(i)
    remaining -= uses[i]
  }
  const remap = new Map<number, number>()
  function vertex(i: number) {
    const known = remap.get(i)
    if (known !== undefined) return known
    const j = p.length / 3
    remap.set(i, j)
    for (let k = 3*i; k < 3*i+3; k++) {
      p.push(rock.positions[k] + rock.normals[k]*0.012)
      n.push(rock.normals[k])
    }
    const a = rock.positions[3*i]-x, b = rock.positions[3*i+2]-z
    flow.push(b*dx-a*dz, a*dx+b*dz, -2-max(0,rock.positions[3*i+1]-pool.surface),
      selected.has(i) ? min(0.83, film[i]) : 0)
    return j
  }
  const floor: number[] = []
  const reach = pool.radius / 0.64 + 2
  for (let k = 0; k < rock.indices.length; k += 3) {
    const a = rock.indices[k], b = rock.indices[k+1], d = rock.indices[k+2]
    if (selected.has(a) || selected.has(b) || selected.has(d)) faces.push(vertex(a), vertex(b), vertex(d))
    const i = a*3, j = b*3, l = d*3
    if (abs(xyz[i]-x) > reach || abs(xyz[i+2]-z) > reach) continue
    const low = min(xyz[i+1], xyz[j+1], xyz[l+1])
    if (low >= pool.surface || low < pool.surface - 1) continue
    const up = (xyz[j+2]-xyz[i+2])*(xyz[l]-xyz[i]) - (xyz[j]-xyz[i])*(xyz[l+2]-xyz[i+2])
    if (up > 1e-7) floor.push(xyz[i],xyz[i+1],xyz[i+2], xyz[j],xyz[j+1],xyz[j+2], xyz[l],xyz[l+1],xyz[l+2])
  }
  rock.springFloor = new Float32Array(floor)
  // Carry signed depth over the dry side as well. Interpolating from a
  // row of zeros made shallow water extend as far as the next dry row.
  for (let i = 0; i < 1 + rings * sides; i++) {
    const wx = p[3*i] + c.centreX, wz = p[3*i+2] + c.centreZ
    const bed = poolFloor(c, rock.springFloor, wx, wz)
    const s = (wx - c.x) * c.dirX + (wz - c.z) * c.dirZ
    const dry = bed ?? max(pool.surface, springProfile(c, wx, wz, floorAt(c,s) + FLOOR_LIFT))
    flow[4*i+3] = max(-0.15, pool.surface - dry)
  }
  rock.springPositions = new Float32Array(p)
  rock.springNormals = new Float32Array(n)
  rock.springIndices = new Uint32Array(faces)
  rock.springFlow = new Float32Array(flow)
}
