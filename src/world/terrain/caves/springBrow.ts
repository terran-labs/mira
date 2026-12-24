import { BufferAttribute, BufferGeometry, MeshStandardNodeMaterial, Mesh, type Material } from 'three/webgpu'
import { applyCurve } from '../../curve'
import { springSectionAt } from './springSection'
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

// Sweep from the void to the hill in a vertical section through the spring.
// Each ring runs out of the tunnel, rounds the reveal, climbs the exposed face
// and rolls back under the hillside. The ends of the sweep are below the banks.
function bedrock(data: TerrainData, c: CavernPlacement, lip: Lip[], near: boolean) {
  const rock = c.springSurvey!
  const random = rng(c.seed ^ 0x105819)
  const phase = random() * 9
  const heavy = random() < 0.5 ? -1 : 1
  const height = rock.slotHeight
  const rise = height * (1.17 + random() * 0.54)
  const world = { x: 0, z: 0 }
  function hill(s: number, t: number) {
    const { x, z } = toWorld(c, s, t, world)
    return terrainSurfaceAt(data, x, z)
  }
  const front = Math.min(c.portal - 1.6, lip[40].s - 1.4)
  const grade = Math.max(0.24, (hill(front + 7, 0) - hill(front, 0)) / 7)
  const lean = Math.min(0.71, 0.22 + 0.19 / grade)
  const tilt = Math.tanh((hill(front, 5) - hill(front, -5)) / 10)
  // Amount of rock beyond the cut, then depth behind the face in metres.
  // Hold the same silhouette and undercut on the collision hull.
  const profile = [
    [0.26, 8], [0.15, 6], [0.05, 4], [0, 2.6], [0, 1.7], [0.012, 1.16],
    [0.04, 0.64], [0.085, 0.18], [0.14, -0.08], [0.2, -0.19], [0.27, -0.22],
    [0.34, -0.17], [0.41, -0.11], [0.48, -0.05], [0.55, 0], [0.62, 0.07],
    [0.69, 0.19], [0.76, 0.28], [0.83, 0.46], [0.89, 0.72], [0.94, 1.12],
    [0.98, 1.78], [1, 2.68], [0.98, 3.8], [0.90, 5.3], [0.7, 7.2], [0.48, 8.1],
  ]
  const rings = near ? profile : [0, 2, 3, 5, 7, 9, 12, 16, 19, 22, 24, 26].map(j => profile[j])
  const sides = rings.length, segments = near ? 64 : 25
  const positions: number[] = [], indices: number[] = []
  for (let i = 0; i <= segments; i++) {
    const angle = Math.PI * (i / segments - 0.5)
    const x = Math.sin(angle), y = Math.cos(angle)
    const side = Math.sign(x)
    const norm = Math.pow(Math.pow(x, 4) + Math.pow(y, 4), 0.25)
    const tx = x / norm, ty = y / norm
    const slot = side < 0 ? rock.slotLeft : rock.slotRight
    const pier = Math.max(3.98, slot * 0.89 - 0.34)
    const t0 = tx * pier
    const cut = springSectionAt(c, c.portal, t0)
    const cleft = rock.jointTop > 0 ? smoothstep(rock.jointHalf * 1.45, 0,
      Math.abs(t0 - cut.at - rock.jointLean * height)) : 0
    const roof = Math.max(CLEAR_LANE_TOP + 0.98, cut.bed - 0.62) + cleft * (rock.jointTop - height) * 0.77
    const h0 = (roof + 2.5) * ty - 2.5
    const shoulder = smoothstep(0.32, 0.99, Math.abs(tx))
    const width = height * (side === heavy ? 1.6 : 0.91)
    const t1 = x * (pier + width) + 0.6 * ty * heavy
    const h1 = (height + rise + 3) * y - 3 + rock.slotDip * t1 * y
    const jut = shoulder * (side === heavy ? 2.45 : 1.19)
    for (const [r, depth] of rings) {
      const lateral = t0 + r * (t1 - t0)
      const h = h0 + r * (h1 - h0)
      const reveal = smoothstep(0.01, 0.29, r)
      const top = smoothstep(height, height + rise, h)
      // Common dipping beds cut straight across the two buttresses.
      const bed = h - rock.across * lateral - rock.along * front
      const break1 = smoothstep(0.58, 0, Math.abs(bed - height * 0.59))
      const break2 = smoothstep(0.78, 0, Math.abs(bed - height * 1.32))
      const fracture = 0.48 * break1 + 0.8 * break2
      const roll = Math.sin(lateral * 0.67 + h * 0.13 + phase) * 0.43
        + Math.sin(lateral * 0.29 - h * 0.71) * 0.28
      const s = front + depth - jut + lean * rise * top - tilt * lateral * 0.25
        + reveal * (roll + fracture) + rock.skew * lateral
      let t = centreline(c, s) + lateral + reveal * side * (roll * 0.43 - fracture * 0.62)
      let level = floorAt(c, s) + h + roll * 0.29 + rock.along * (s - front)
      // Bury the back of the crest below real ground, including on a shallow
      // hillside. Keep the inside return above the vault along the drive line.
      const bury = smoothstep(2.2, 6.4, depth) * smoothstep(0.28, 0.83, r)
      const earth = hill(s, t)
      level -= bury * Math.max(0, level - Math.max(earth - 0.72, c.y + roof + 0.3))
      const lane = Math.max(3.4, CLEAR_LANE_HALF + 0.6)
      if (Math.abs(t - centreline(c, s)) < lane + 0.62) {
        if (Math.abs(tx) > 0.79 && level < floorAt(c, s) + CLEAR_LANE_TOP + 0.95) {
          t = centreline(c, s) + side * (lane + 0.62)
        } else level = Math.max(level, floorAt(c, s) + CLEAR_LANE_TOP + 0.8)
      }
      toWorld(c, s, t, world)
      positions.push(world.x - c.centreX, level, world.z - c.centreZ)
    }
  }
  for (let i = 0; i < segments; i++) for (let j = 0; j < sides; j++) {
    const a = i * sides + j, b = i * sides + (j + 1) % sides
    indices.push(a, a + sides, b, b, a + sides, b + sides)
  }
  const last = segments * sides
  for (let j = 1; j < sides - 1; j++) indices.push(0, j, j + 1, last, last + j + 1, last + j)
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

export function springBrow(data: TerrainData, c: CavernPlacement, rock: CavernRockMesh, near: Mesh, far: Mesh, _material: Material) {
  const lip = surveyRim(data, c, rock)
  if (!lip.length) return
  const close = bedrock(data, c, lip, true), distant = bedrock(data, c, lip, false)
  const triangles = close.index!.count / 3
  const clay = new MeshStandardNodeMaterial({ color: 0x92867c, roughness: 0.95 })
  applyCurve(clay)
  const wall = new Mesh(close, clay)
  wall.name = 'spring-dressing-rim'
  wall.receiveShadow = true
  close.addEventListener('dispose', () => clay.dispose())
  near.add(wall)
  joinRock(far, distant)
  return { near: triangles, far: distant.index!.count / 3, collision: distant }
}
