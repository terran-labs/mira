import {
  InstancedBufferAttribute, InstancedMesh, Matrix4, Quaternion, Vector3,
  type BufferGeometry, type Mesh,
} from 'three/webgpu'
import { graniteMaterial } from '../graniteBoulders/surface'
import { weatheredGranite, type GraniteForm } from '../graniteBoulders/weathered'
import { lavaSurfaceAt } from '../lava'
import { rng } from '../noise'
import { LOOK_GLACIAL } from '../glacialFields'
import type { HeightSampler } from '../sampler'
import { centreline, floorAt, toWorld, type CavernPlacement } from './cavernShape'
import type { CavernVolume } from './cavernVolume'
import { terrainSurfaceAt } from './realHoles'

interface Stone {
  pose: Matrix4
  ground: number
  water: number
}

// Look down from inside the slot. The uncut heightfield may be the roof many metres above
// the bed. Use the actual triangle under the stone, including the seam with the open hill.
function bankAt(mesh: CavernVolume['rock'] | CavernVolume['ground'], x: number, z: number, limit: number) {
  const { positions: p, indices } = mesh
  let top = -Infinity
  for (let i = 0; i < indices.length; i += 3) {
    const a = 3 * indices[i], b = 3 * indices[i + 1], d = 3 * indices[i + 2]
    if (x < Math.min(p[a], p[b], p[d]) || x > Math.max(p[a], p[b], p[d])
      || z < Math.min(p[a + 2], p[b + 2], p[d + 2]) || z > Math.max(p[a + 2], p[b + 2], p[d + 2])) continue
    const bx = p[b] - p[a], bz = p[b + 2] - p[a + 2], dx = p[d] - p[a], dz = p[d + 2] - p[a + 2]
    const det = bx * dz - bz * dx
    if (det >= -1e-7) continue
    const u = ((x - p[a]) * dz - (z - p[a + 2]) * dx) / det
    const v = (bx * (z - p[a + 2]) - bz * (x - p[a])) / det
    if (u < 0 || v < 0 || u + v > 1) continue
    const y = (1 - u - v) * p[a + 1] + u * p[b + 1] + v * p[d + 1]
    if (y < limit && y > top) top = y
  }
  return top
}

// Surveyed springs keep this same trimesh while the two visual levels trade places.
// The closed coarse hull follows the same weathered surface as its finer sibling.
function addBlocks(collider: CavernVolume['collider'], shape: BufferGeometry, blocks: Stone[]) {
  const pos = shape.getAttribute('position'), idx = shape.getIndex()!
  const vertices = new Float32Array(collider.vertices.length + 3 * pos.count * blocks.length)
  const indices = new Uint32Array(collider.indices.length + idx.count * blocks.length)
  vertices.set(collider.vertices)
  indices.set(collider.indices)
  const point = new Vector3()
  let vi = collider.vertices.length, ii = collider.indices.length
  for (const { pose } of blocks) {
    const base = vi / 3
    for (let i = 0; i < pos.count; i++, vi += 3) point.fromBufferAttribute(pos, i).applyMatrix4(pose).toArray(vertices, vi)
    for (let i = 0; i < idx.count; i++) indices[ii++] = base + idx.getX(i)
  }
  collider.vertices = vertices
  collider.indices = indices
}

/** Built with the spring under cover of world entry. Only the three fallen blocks persist at distance. */
export function dressSpring(c: CavernPlacement, sampler: HeightSampler, volume: CavernVolume, near: Mesh, far: Mesh) {
  const survey = c.springSurvey!
  const { data } = sampler
  const random = rng(c.seed ^ 0x51a776)
  const between = (lo: number, hi: number) => lo + (hi - lo) * random()
  const { jointing, along, across } = survey
  const form: GraniteForm = jointing < 0.42 ? 6 : jointing < 0.76 ? 7 : 2
  const large = weatheredGranite(form, 1), distant = weatheredGranite(form, 0)
  const chips = weatheredGranite(Math.floor(random() * 6) as GraniteForm, 1, 'chip')
  const round = weatheredGranite(4, 1, true)
  const blocks: Stone[] = [], talus: Stone[] = [], gravel: Stone[] = []
  const up = new Vector3(0, 1, 0)
  const heading = new Quaternion().setFromAxisAngle(up, -Math.atan2(c.dirZ, c.dirX))
  const vertex = new Vector3()

  function seat(list: Stone[], s: number, side: number, offset: number, scale: Vector3, yaw: number) {
    const block = list === blocks, cobble = list === gravel
    const tumble = block ? 0.14 : cobble ? 0.06 : 0.32
    const normal = new Vector3(-along + between(-tumble, tumble), 1,
      -(cobble ? 0 : across) + between(-tumble, tumble)).normalize()
    const q = heading.clone().multiply(new Quaternion().setFromUnitVectors(up, normal))
      .multiply(new Quaternion().setFromAxisAngle(up, yaw))
    const pose = new Matrix4().makeRotationFromQuaternion(q).scale(scale)
    // Bound the whole footprint at BOTH levels. The centreline bends even under the lip.
    let inner = 0, reach = 0
    for (const geometry of block ? [large, distant] : [cobble ? round : chips]) {
      const attr = geometry.getAttribute('position')
      for (let i = 0; i < attr.count; i++) {
        vertex.fromBufferAttribute(attr, i).applyMatrix4(pose)
        inner = Math.max(inner, side * (vertex.x * c.dirZ - vertex.z * c.dirX))
        reach = Math.max(reach, Math.abs(vertex.x * c.dirX + vertex.z * c.dirZ))
      }
    }
    let bend = 0
    for (let u = -reach; u <= reach + 0.1; u += 0.1) bend = Math.max(bend, side * centreline(c, s + u))
    const t = side * (3.5 + bend + inner + offset)
    const { x, z } = toWorld(c, s, t, { x: 0, z: 0 })
    const lx = x - c.centreX, lz = z - c.centreZ
    const ceiling = floorAt(c, s) + 3.65
    let ground = Math.max(bankAt(volume.rock, lx, lz, ceiling), bankAt(volume.ground, lx, lz, ceiling))
    if (!Number.isFinite(ground)) ground = terrainSurfaceAt(data, x, z)
    if (ground > ceiling) return
    const water = lavaSurfaceAt(data.lava, x, z, -1e6)
    if (cobble && water - ground > scale.y * 0.84) return
    pose.setPosition(lx, ground + scale.y * (block ? 0.08 : 0.13), lz)
    list.push({ pose, ground, water })
  }

  // A single fall leaves a large toe against one cheek and a shorter, partly buried
  // companion overlapping it downstream. The opposite bank sheds at a different joint.
  const heavy = random() < 0.5 ? 1 : -1
  for (const side of [heavy, -heavy]) {
    const slot = side < 0 ? survey.slotLeft : survey.slotRight
    const toe = Math.min(1.9, (slot - 3.9) * between(0.16, 0.39))
    const s = c.portal - between(0.7, 4.8)
    const radius = between(1.75, 2.35) * (side === heavy ? 1 : 0.79)
    const height = radius * (0.72 + 0.39 * jointing)
    const yaw = between(-0.46, 0.46)
    seat(blocks, s, side, toe, new Vector3(radius, height, radius * 0.88), yaw)
    if (side === heavy) {
      seat(blocks, s - radius * 1.04, side, toe * 0.85,
        new Vector3(radius * 0.77, height * 0.62, radius * 0.67), yaw + between(-0.6, 0.6))
    }
    // Chips grade down in size as they fan out of the fall.
    for (let i = 0; i < 7; i++) {
      const f = (i + random()) / 7
      const r = (0.57 - f * 0.43) * between(0.71, 1.1)
      const alongBank = (i % 3 === 1 ? 1 : -1) * (0.6 + f * 4.9)
      seat(talus, s + alongBank, side, toe * (1 - f) + random() * (0.4 + f),
        new Vector3(r, r * between(0.51, 0.88), r * between(0.53, 1)), random() * Math.PI)
    }
  }

  // Two bars of water-worn stone. Stay on the margins even where the stream narrows
  // until the whole wet section belongs to the drive lane.
  for (let i = 0; i < 9; i++) {
    const side = i % 2 ? heavy : -heavy
    const r = between(0.2, 0.56)
    const s = c.portal - i * 1.32 + between(-0.65, 0.65)
    seat(gravel, s, side, random() * 0.34, new Vector3(r, r * 0.72, r * 0.8), between(-0.8, 0.8))
  }

  addBlocks(volume.collider, distant, blocks)
  const line = data.settings.look === LOOK_GLACIAL ? -1e6
    : data.settings.snowLine >= 2 ? 1e6 : data.layout.summitHeight * data.settings.snowLine
  const material = graniteMaterial(true, () => line)
  large.addEventListener('dispose', () => material.dispose())
  function batch(parent: Mesh, name: string, geo: BufferGeometry, list: Stone[]) {
    const mesh = new InstancedMesh(geo, material, list.length)
    mesh.name = 'spring-dressing-' + name
    const planes = new InstancedBufferAttribute(new Float32Array(list.length * 4), 4)
    const water = new InstancedBufferAttribute(new Float32Array(list.length), 1)
    geo.setAttribute('aStoneGround', planes)
    geo.setAttribute('aStoneWaterY', water)
    list.forEach((stone, i) => {
      mesh.setMatrixAt(i, stone.pose)
      planes.setXYZW(i, 0, 1, 0, -stone.ground)
      water.setX(i, stone.water)
    })
    mesh.receiveShadow = true
    mesh.visible = list.length > 0
    parent.add(mesh)
    return geo.getIndex()!.count / 3 * list.length
  }
  return {
    near: batch(near, 'fall', large, blocks) + batch(near, 'talus', chips, talus) + batch(near, 'cobbles', round, gravel),
    far: batch(far, 'fall-far', distant, blocks),
  }
}
