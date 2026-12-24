import { BufferAttribute, BufferGeometry, type Mesh } from 'three/webgpu'
import type { TerrainData } from '../generate'
import { rng, smoothstep } from '../noise'
import { centreline, CLEAR_LANE_HALF, CLEAR_LANE_TOP, floorAt, toWorld, type CavernPlacement } from './cavernShape'
import { surfaceField, terrainSurfaceAt } from './realHoles'

interface Lip { s: number; t: number; y: number }

// Find daylight inside the cut, then trace the actual edge of the hole on the hillside.
// In plan the head and sides of the trench form one curve. Sampling an ellipse at the
// nominal portal instead leaves daylight between the rock and the sloping ground.
function surveyRim(data: TerrainData, c: CavernPlacement) {
  const world = { x: 0, z: 0 }
  const sample = { value: 0, skin: 0 }
  function open(s: number, t: number) {
    const { x, z } = toWorld(c, s, t, world)
    return surfaceField(data, c, x, z, 0, sample) < 0
  }
  let start = 0, end = 0, width = 0
  for (let s = -c.apron; s <= c.portal + 3; s += 0.25) {
    width = open(s, centreline(c, s)) ? width + 0.25 : 0
    if (width > end - start) { start = s - width + 0.25; end = s }
  }
  if (end <= start) return []
  const s0 = start + (end - start) * 0.4, t0 = centreline(c, s0)
  const lip: Lip[] = []
  for (let i = -40; i <= 40; i++) {
    const angle = i * Math.PI / 75
    const ds = Math.cos(angle), dt = Math.sin(angle)
    let a = 0, b = 0.5
    while (b < c.clearRadius && open(s0 + ds * b, t0 + dt * b)) { a = b; b += 0.5 }
    for (let j = 0; j < 7; j++) {
      const mid = (a + b) / 2
      if (open(s0 + ds * mid, t0 + dt * mid)) a = mid
      else b = mid
    }
    const s = s0 + ds * a, t = t0 + dt * a
    const { x, z } = toWorld(c, s, t, world)
    lip.push({ s, t, y: terrainSurfaceAt(data, x, z) })
  }
  return lip
}

// Sweep a worn joint across the lip. The leading arris curls under the cut, the
// trailing edge enters unbroken hill. Adjacent runs overlap across an oblique seam.
function bedrock(data: TerrainData, c: CavernPlacement, lip: Lip[], near: boolean) {
  const survey = c.springSurvey!
  const random = rng(c.seed ^ 0x105819)
  const runs = 4 + Math.round(survey.jointing * 2)
  const sides = near ? 12 : 8, segments = near ? 9 : 5
  const positions: number[] = [], indices: number[] = []
  const edge: number[] = []
  for (let i = 0; i <= runs; i++) {
    edge.push(i === 0 ? 0 : i === runs ? 80 : (i + random() * 0.58 - 0.29) * 80 / runs)
  }
  const world = { x: 0, z: 0 }
  const rounded = (x: number) => Math.sign(x) * Math.pow(Math.abs(x), 0.57)
  for (let k = 0; k < runs; k++) {
    const first = positions.length / 3
    const thickness = 1.78 + random() * 0.97
    const projection = 0.77 + random() * 0.66
    const dip = survey.across + (random() - 0.5) * 0.32
    const seed = random() * 10
    for (let i = 0; i <= segments; i++) {
      const u = i / segments
      const at = Math.max(0, Math.min(80, edge[k] - 2 + u * (edge[k + 1] - edge[k] + 4)))
      const p = lip[Math.round(at)]
      const angle = (at - 40) * Math.PI / 80
      const side = Math.sin(angle), crown = Math.cos(angle)
      const seam = 0.72 + 0.28 * smoothstep(0, 0.21, Math.min(u, 1 - u))
      for (let j = 0; j < sides; j++) {
        const theta = 2 * Math.PI * j / sides
        const ripple = Math.sin(3 * theta + seed + u * 6) * 0.06 + Math.sin(seed - u * 11) * 0.06
        const back = rounded(Math.cos(theta)) * seam
        const outer = rounded(Math.sin(theta)) * seam
        const s = p.s + (1 + back) * 1.53 - projection * (1 - back) * 0.5 + ripple
        const radius = (0.4 + outer * 0.6) * thickness + dip * (u - 0.5) + ripple
        let t = p.t + side * radius
        let y = p.y + crown * radius + survey.along * (s - p.s)
        const { x, z } = toWorld(c, s, t, world)
        const hill = terrainSurfaceAt(data, x, z)
        y -= smoothstep(0.19, 0.87, back) * Math.max(0, y - hill + 0.52)
        // Root the terminal joints, even where the valley pitches abruptly down.
        y -= smoothstep(32, 40, Math.abs(at - 40)) * (1.9 + (1 - back) * 0.35)
        const offset = t - centreline(c, s)
        const lane = Math.max(3.4, CLEAR_LANE_HALF + 0.6)
        if (Math.abs(offset) < lane + 0.8) {
          if (Math.abs(side) > 0.7 && y < floorAt(c, s) + CLEAR_LANE_TOP + 0.86) {
            t = centreline(c, s) + Math.sign(side) * Math.max(lane + 0.36, Math.abs(offset))
          } else y = Math.max(y, floorAt(c, s) + CLEAR_LANE_TOP + 0.68)
        }
        toWorld(c, s, t, world)
        positions.push(world.x - c.centreX, y, world.z - c.centreZ)
      }
    }
    for (let i = 0; i < segments; i++) for (let j = 0; j < sides; j++) {
      const a = first + i * sides + j, b = first + i * sides + (j + 1) % sides
      indices.push(a, b, a + sides, b, b + sides, a + sides)
    }
    const last = first + segments * sides
    for (let j = 1; j < sides - 1; j++) {
      indices.push(first, first + j + 1, first + j, last, last + j, last + j + 1)
    }
  }
  const surface = new BufferGeometry()
  surface.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3))
  surface.setIndex(indices)
  surface.computeVertexNormals()
  return surface
}

// Carry the host rock's own colour, exposure, frost and daylight through the join.
// Fold the unique cut into its existing batch, without another draw or shader.
function joinRock(parent: Mesh, shape: BufferGeometry) {
  const source = parent.geometry
  const pos = shape.getAttribute('position'), normal = shape.getAttribute('normal')
  const old = source.getAttribute('position')?.count ?? 0
  const count = pos.count + old
  const append = (name: string, stride: number) => {
    const values = new Float32Array(count * stride)
    if (old) values.set(source.getAttribute(name).array)
    return values
  }
  const positions = append('position', 3), normals = append('normal', 3)
  const cavern = append('cavernData', 4), fill = append('caveFill', 1), mouth = append('caveMouth', 1)
  positions.set(pos.array, old * 3)
  normals.set(normal.array, old * 3)
  for (let i = old; i < count; i++) {
    const exposure = smoothstep(-0.68, 0.52, normals[i * 3 + 1])
    cavern[4 * i] = 0.09 + exposure * 0.88
    cavern[4 * i + 1] = 0.48 + exposure * 0.45
    fill[i] = (1 - exposure) * 0.48
    mouth[i] = 1 - exposure
  }
  const base = source.index?.count ?? 0
  const index = new Uint32Array(base + shape.index!.count)
  if (source.index) index.set(source.index.array)
  for (let i = 0; i < shape.index!.count; i++) index[base + i] = shape.index!.getX(i) + old
  source.setAttribute('position', new BufferAttribute(positions, 3))
  source.setAttribute('normal', new BufferAttribute(normals, 3))
  source.setAttribute('cavernData', new BufferAttribute(cavern, 4))
  source.setAttribute('caveFill', new BufferAttribute(fill, 1))
  source.setAttribute('caveMouth', new BufferAttribute(mouth, 1))
  source.setIndex(new BufferAttribute(index, 1))
  source.computeBoundingBox()
  source.computeBoundingSphere()
}

export function springBrow(data: TerrainData, c: CavernPlacement, near: Mesh, far: Mesh) {
  const lip = surveyRim(data, c)
  if (!lip.length) return
  const close = bedrock(data, c, lip, true), distant = bedrock(data, c, lip, false)
  joinRock(near, close)
  joinRock(far, distant)
  close.dispose()
  return { near: close.index!.count / 3, far: distant.index!.count / 3, collision: distant }
}
