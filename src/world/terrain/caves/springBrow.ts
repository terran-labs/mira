import { BufferAttribute, BufferGeometry, Color, Mesh, type Material } from 'three/webgpu'
import { LOOK_GLACIAL } from '../glacialFields'
import { paletteFor } from '../palettes'
import type { TerrainData } from '../generate'
import type { CavernRockMesh } from './cavernVolume'
import { rng, smoothstep } from '../noise'
import { centreline, CLEAR_LANE_HALF, CLEAR_LANE_TOP, floorAt, toWorld, type CavernPlacement } from './cavernShape'
import { surfaceField, terrainSurfaceAt } from './realHoles'

interface Lip { s: number; t: number; y: number; roof: number }

// Find daylight inside the cut, then trace the actual edge of the hole on the hillside.
// In plan the head and sides of the trench form one curve. Sampling an ellipse at the
// nominal portal instead leaves daylight between the rock and the sloping ground.
function surveyRim(data: TerrainData, c: CavernPlacement, rock: CavernRockMesh) {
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
    const y = terrainSurfaceAt(data, x, z)
    lip.push({ s, t, y, roof: y })
  }
  // The triangulated underside rounds off below the zero contour. Seat the brow
  // over that edge too, including on a shallow hillside where the two diverge.
  const p = rock.positions, n = rock.normals
  for (let i = 0; i < p.length; i += 3) {
    if (n[i + 1] > -0.42 || p[i + 1] < c.y + CLEAR_LANE_TOP + 0.6) continue
    const x = p[i] + c.centreX - c.x, z = p[i + 2] + c.centreZ - c.z
    const s = x * c.dirX + z * c.dirZ, t = z * c.dirX - x * c.dirZ
    if (s > c.portal + 5) continue
    for (const v of lip) {
      if (Math.abs(t - v.t) < 0.78 && s >= v.s - 0.45 && s <= v.s + 3.6) v.roof = Math.min(v.roof, p[i + 1])
    }
  }
  return lip
}

// Sweep a worn joint across the lip. The leading arris curls under the cut, the
// trailing edge enters unbroken hill. Adjacent runs overlap across an oblique seam.
function bedrock(data: TerrainData, c: CavernPlacement, lip: Lip[], near: boolean) {
  const survey = c.springSurvey!
  const random = rng(c.seed ^ 0x105819)
  // Measure arc length in metres. A wide but shallow slot gets more joints,
  // never one long face stretched across the opening.
  const distance = [0]
  for (let i = 1; i < lip.length; i++) {
    const a = lip[i - 1], b = lip[i]
    distance.push(distance[i - 1] + Math.hypot(a.s - b.s, a.t - b.t, a.y - b.y))
  }
  const length = distance[80]
  const runs = Math.min(8, Math.max(4, Math.ceil(length / 4.2)))
  const sides = near ? 10 : 8, segments = near ? 8 : 4
  const positions: number[] = [], indices: number[] = []
  // Reserve a drift between falls first. Allocate the remaining span to one
  // off-centre buttress, a short fracture and the independently broken beds.
  const drift = Math.floor(runs * (0.24 + random() * 0.21))
  const heavy = random() < 0.5 ? drift : runs - 2
  const short = heavy === drift ? runs - 2 : drift
  const span = Array.from({ length: runs }, (_, i) =>
    i === heavy ? 6 : i === short ? 1.96 : 3.8 + random() * 2.16)
  const room = Math.max(0, length - 1.6 + (runs - 2) * 0.72 - 7.96)
  const scale = Math.min(1, room / (span.reduce((a, b) => a + b) - 7.96))
  for (let i = 0; i < runs; i++) if (i !== heavy && i !== short) span[i] *= scale
  const spare = length - span.reduce((a, b) => a + b) + (runs - 2) * 0.72
  const gap = Math.min(2.7, spare)
  let cursor = (spare - gap) / 2
  const world = { x: 0, z: 0 }
  const rounded = (x: number) => Math.sign(x) * Math.pow(Math.abs(x), 0.57)
  for (let k = 0; k < runs; k++) {
    const first = positions.length / 3
    const proud = k === heavy ? 1 : k === short ? 0 : random()
    const thickness = 1.55 + proud * 0.92
    const projection = 0.06 + proud * 1.3
    const dip = survey.across + (random() - 0.5) * 0.66
    const drop = 0.05 + 0.37 * random() + 0.19 * proud
    const from = cursor
    cursor += span[k] + (k === drift ? gap : -0.72)
    const seed = random() * 10
    for (let i = 0; i <= segments; i++) {
      const u = i / segments
      const d = Math.max(0, Math.min(length, from + u * span[k]))
      let m = 0
      while (m < 79 && distance[m + 1] < d) m++
      const f = (d - distance[m]) / Math.max(1e-6, distance[m + 1] - distance[m])
      const at = m + f
      const a = lip[m], b = lip[m + 1]
      const p = { s: a.s + (b.s - a.s) * f, t: a.t + (b.t - a.t) * f, y: a.y + (b.y - a.y) * f }
      const roof = a.roof + (b.roof - a.roof) * f
      const angle = (at - 40) * Math.PI / 80
      const side = Math.sin(angle), crown = Math.cos(angle)
      const buriedEnd = Math.max(k === 0 || k === drift + 1 ? 1 - u : 0,
        k === drift || k === runs - 1 ? u : 0)
      const bury = smoothstep(0.54, 1, buriedEnd)
      const seam = (0.9 + 0.1 * smoothstep(0, 0.17, Math.min(u, 1 - u))) * (1 - 0.54 * bury)
      const shoulder = smoothstep(0.27, 0.8, Math.abs(side))
      const tongue = smoothstep(0.18, 1, Math.sin(d * 2.5 + seed) + 0.36 * Math.sin(d * 5.7))
      for (let j = 0; j < sides; j++) {
        const theta = 2 * Math.PI * j / sides
        const ripple = Math.sin(3 * theta + seed + u * 6) * 0.06 + Math.sin(seed - u * 11) * 0.06
        const back = rounded(Math.cos(theta)) * seam
        const outer = rounded(Math.sin(theta)) * seam
        const lap = smoothstep(-0.15, 0.72, outer) * tongue
        const s = p.s + (1 + back) * 1.53 - projection * (1 - back) * 0.5 + ripple + lap * 0.84 + bury * 0.67
        const radius = (outer * 0.5 + 0.145) * thickness + dip * (u - 0.5) + ripple
        const inset = smoothstep(0.58, -0.45, outer) * shoulder
        let t = p.t + side * (radius - inset * 0.78 + 0.67 * bury)
        // Only the underside reaches down to the carved ceiling. Pin the
        // crown to the terrain, even where the meshed ceiling rolls steeply away.
        const tuck = smoothstep(0.18, -0.72, outer) * (Math.min(0.53, p.y - roof) + drop + shoulder * 0.37)
        let y = p.y + crown * (radius - tuck) + survey.along * (s - p.s)
        const { x, z } = toWorld(c, s, t, world)
        const hill = terrainSurfaceAt(data, x, z)
        y -= Math.max(smoothstep(0.19, 0.87, back), lap, bury) * Math.max(0, y - hill + 0.52)
        // Root the terminal joints, even where the valley pitches abruptly down.
        y -= smoothstep(29, 39, Math.abs(at - 40)) * (2.74 + (1 - back) * 0.46)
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
    cavern[4 * i] = 0.05 + exposure * 0.94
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

// Blend the top colour on the same vertices as the exposed face. Cutting along
// triangle edges here shows a sawtooth seam across the snow. The granite material
// supplies mineral relief, frost and lichen. Flat, unroofed ledges pick up local soil.
function exposeFaces(data: TerrainData, c: CavernPlacement, parent: Mesh, shape: BufferGeometry, material: Material) {
  const normal = shape.getAttribute('normal')
  const palette = paletteFor(data.settings.look)
  const ice = data.settings.look === LOOK_GLACIAL
  const rock = new Color(palette.rockLight).lerp(new Color(0xffffff), ice ? 0.15 : 0.28)
  const soil = ice ? new Color(palette.snow) : new Color(palette.groundLight).lerp(new Color(palette.rockLight), 0.52)
  const tint = new Color()
  const pos = shape.getAttribute('position')
  const colour = new Float32Array(pos.count * 3)
  const ao = new Float32Array(pos.count), joints = new Float32Array(pos.count * 4)
  const water = new Float32Array(pos.count).fill(-1e6), planes = new Float32Array(pos.count * 4)
  for (let i = 0; i < pos.count; i++) {
    const up = normal.getY(i), x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i)
    const hill = terrainSurfaceAt(data, x + c.centreX, z + c.centreZ)
    const sky = smoothstep(-0.13, 0.39, y - hill)
    const cap = sky * smoothstep(0.56, 0.88, up)
    const light = 0.56 + 0.32 * sky + 0.12 * up
    tint.copy(rock).lerp(soil, cap).multiplyScalar(light * (1 + cap * (ice ? 0.18 : 0.46))).toArray(colour, i * 3)
    ao[i] = 0.42 + 0.55 * smoothstep(-0.95, 0.64, up)
    joints.set([x * 0.37 + z * 0.21, y * 0.5, 1 - up * up, 0.8 + 0.14 * Math.sin(x * 4.8 + z)], i * 4)
    planes.set([0, 1, 0, 0.16 - y], i * 4)
  }
  shape.setAttribute('aStoneAo', new BufferAttribute(ao, 1))
  shape.setAttribute('aStoneJoint', new BufferAttribute(joints, 4))
  shape.setAttribute('aStoneGround', new BufferAttribute(planes, 4))
  shape.setAttribute('aStoneWaterY', new BufferAttribute(water, 1))
  shape.setAttribute('color', new BufferAttribute(colour, 3))
  const face = new Mesh(shape, material)
  face.name = 'spring-dressing-rim'
  face.receiveShadow = true
  parent.add(face)
}

export function springBrow(data: TerrainData, c: CavernPlacement, rock: CavernRockMesh, near: Mesh, far: Mesh, material: Material) {
  const lip = surveyRim(data, c, rock)
  if (!lip.length) return
  const close = bedrock(data, c, lip, true), distant = bedrock(data, c, lip, false)
  const triangles = close.index!.count / 3
  exposeFaces(data, c, near, close, material)
  joinRock(far, distant)
  return { near: triangles, far: distant.index!.count / 3, collision: distant }
}
