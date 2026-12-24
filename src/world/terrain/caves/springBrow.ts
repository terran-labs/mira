import { BufferAttribute, BufferGeometry, MeshStandardNodeMaterial, Mesh, type Material } from 'three/webgpu'
import { applyCurve } from '../../curve'
import { springCut, springSectionAt } from './springSection'
import type { TerrainData } from '../generate'
import { rng, smoothstep } from '../noise'
import { centreline, CLEAR_LANE_HALF, CLEAR_LANE_TOP, floorAt, toWorld, type CavernPlacement } from './cavernShape'
import { terrainSurfaceAt } from './realHoles'

// Follow the inside of the trench from bank to bank. Each station turns
// from the existing vault out to the face and rolls back beneath the sod.
// Depth is measured into rock. The second coordinate climbs the wall.
const reveal = [
  [3.8, 0.15], [2.8, 0.08], [1.98, 0.02], [1.38, 0], [0.94, 0],
  [0.63, 0.014], [0.38, 0.045], [0.18, 0.086], [0.04, 0.15], [0, 0.22],
  [0, 0.29], [0.02, 0.36], [0.05, 0.43], [0.08, 0.51], [0.12, 0.59],
  [0.17, 0.66], [0.21, 0.73], [0.28, 0.81], [0.34, 0.87], [0.28, 0.93],
  [0.07, 0.97], [0.38, 0.99], [1.21, 1], [2.09, 1], [2.85, 0.91],
  [3.52, 0.66], [3.8, 0.4],
]
const hull = [0, 2, 4, 6, 8, 10, 13, 16, 18, 21, 24, 26].map(j => reveal[j])

function bedrock(data: TerrainData, c: CavernPlacement, near: boolean) {
  const rock = c.springSurvey!
  const random = rng(c.seed ^ 0x105819)
  const phase = random() * 9
  const world = { x: 0, z: 0 }
  function bankHeight(t: number) {
    const s = c.portal - 3
    toWorld(c, s, centreline(c, s) + t, world)
    return terrainSurfaceAt(data, world.x, world.z)
  }
  const wing = bankHeight(-rock.slotLeft) > bankHeight(rock.slotRight) ? -1 : 1
  const lane = Math.max(3.4, CLEAR_LANE_HALF + 0.6) + 0.22
  const safe = CLEAR_LANE_TOP + 0.8
  const rings = near ? reveal : hull
  const sides = rings.length, segments = near ? 64 : 25
  const positions: number[] = [], indices: number[] = []
  for (let i = 0; i <= segments; i++) {
    const u = 2 * i / segments - 1
    const side = Math.sign(u), a = Math.abs(u)
    const bank = side < 0 ? rock.slotLeft : rock.slotRight
    const reach = Math.max(lane + 0.83, bank - 0.59)
    // The lower edge descends into the banks before the walls bend
    // downstream. The longer wing follows the foot of the high bank.
    const turn = smoothstep(0.37, 0.72, a)
    const along = Math.max(0, (a - 0.47) / 0.53)
    const run = Math.min(c.portal + 1, side === wing ? 11.3 : 7.2)
    const turnAngle = turn * Math.PI / 2
    const ds = Math.cos(turnAngle), dt = Math.sin(turnAngle) * side
    const fraction = Math.min(1, a / 0.66)
    const t0 = side * reach * fraction * (1.18 - 0.18 * fraction ** 3)
    const worn = 0.23 * Math.sin(phase + u * 13) + 0.14 * Math.sin(phase - u * 22)
    const s0 = c.portal - 1.14 + worn + t0 * rock.skew * 0.31 - run * along ** 1.35
    const section = springSectionAt(c, c.portal, t0)
    // Probe the actual closed section. This keeps a leaning joint open
    // even when its highest point is well away from the stream.
    let roof = 2
    while (roof < 16 && springCut(c, section, c.portal, t0, roof) < 0) roof += 0.125
    const arch = Math.max(safe + 0.21, roof - 0.42) + worn * 0.5
    const drop = smoothstep(0.33, 0.64, a)
    const base = arch - (arch + 1.32) * drop
    const bury = smoothstep(0.75, 1, a)
    for (const [depth, rise] of rings) {
      const plane = (base + rise * (rock.slotHeight + 4.3 - base)) - rock.across * t0 - rock.along * s0
      const ledge = 0.31 * smoothstep(0.64, 0, Math.abs(plane - rock.slotHeight * 0.63))
        + 0.37 * smoothstep(0.71, 0, Math.abs(plane - rock.slotHeight * 1.39))
      const relief = (ledge + 0.12 * Math.sin(plane * 1.3 + phase + u * 8)) * smoothstep(1.42, 0, depth)
      const into = depth + relief + 3.1 * bury
      let s = s0 + ds * into
      let t = centreline(c, s) + t0 + dt * (into + worn)
      const overhead = Math.abs(t - centreline(c, s)) < lane
      if (overhead && drop > 0.12) t = centreline(c, s) + side * lane
      let floor = floorAt(c, s)
      toWorld(c, s, t, world)
      let hill = terrainSurfaceAt(data, world.x, world.z)
      // A lip on a shallow face may sit too low to keep the lane open.
      // Retreat into the slope until both the rock and the lane fit.
      const inLane = Math.abs(t - centreline(c, s)) < lane - 0.01
      while (inLane && hill - floor < safe + 0.1 && s < c.portal + 4) {
        s += 0.25
        t = centreline(c, s) + t0 + dt * (into + worn)
        floor = floorAt(c, s)
        toWorld(c, s, t, world)
        hill = terrainSurfaceAt(data, world.x, world.z)
      }
      if (inLane && hill - floor < safe) return
      const lip = hill - 0.035 - 0.066 * Math.sin(u * 18 + phase)
      const inner = floor + base + smoothstep(1.1, 3.6, depth) * (1 - turn) * 1.45
      let level = inner + rise * (lip - inner)
      if (inLane) level = Math.max(level, floor + safe)
      positions.push(world.x - c.centreX, Math.min(level, hill + 0.04), world.z - c.centreZ)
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

export function springBrow(data: TerrainData, c: CavernPlacement, near: Mesh, far: Mesh, _material: Material) {
  const close = bedrock(data, c, true), distant = bedrock(data, c, false)
  if (!close || !distant) {
    close?.dispose()
    distant?.dispose()
    return
  }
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
