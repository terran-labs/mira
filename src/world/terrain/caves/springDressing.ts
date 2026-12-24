import {
  Color, InstancedBufferAttribute, InstancedMesh, Matrix4, Quaternion, Vector3,
  type BufferGeometry, type Mesh,
} from 'three/webgpu'
import { graniteMaterial } from '../graniteBoulders/surface'
import { weatheredGranite } from '../graniteBoulders/weathered'
import { lavaSurfaceAt } from '../lava'
import { rng, smoothstep } from '../noise'
import { terrainSnowHeight } from '../alpineIce'
import { LOOK_GLACIAL } from '../glacialFields'
import type { HeightSampler } from '../sampler'
import { centreline, floorAt, toWorld, type CavernPlacement } from './cavernShape'
import type { CavernVolume } from './cavernVolume'
import { terrainSurfaceAt } from './realHoles'
import { springBrow } from './springBrow'

interface Stone {
  pose: Matrix4
  ground: number
  water: number
  light: number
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
function addBlocks(collider: CavernVolume['collider'], shape: BufferGeometry, blocks: Stone[], rim?: BufferGeometry) {
  const pos = shape.getAttribute('position'), idx = shape.getIndex()!
  const vertices = new Float32Array(collider.vertices.length + 3 * pos.count * blocks.length + (rim?.getAttribute('position').array.length ?? 0))
  const indices = new Uint32Array(collider.indices.length + idx.count * blocks.length + (rim?.index?.count ?? 0))
  vertices.set(collider.vertices)
  indices.set(collider.indices)
  const point = new Vector3()
  let vi = collider.vertices.length, ii = collider.indices.length
  for (const { pose } of blocks) {
    const base = vi / 3
    for (let i = 0; i < pos.count; i++, vi += 3) point.fromBufferAttribute(pos, i).applyMatrix4(pose).toArray(vertices, vi)
    for (let i = 0; i < idx.count; i++) indices[ii++] = base + idx.getX(i)
  }
  if (rim) {
    vertices.set(rim.getAttribute('position').array, vi)
    for (let i = 0; i < rim.index!.count; i++) indices[ii++] = vi / 3 + rim.index!.getX(i)
    rim.dispose()
  }
  collider.vertices = vertices
  collider.indices = indices
}

/** Built with the spring under cover of world entry. Only solid rock persists at distance. */
export function dressSpring(c: CavernPlacement, sampler: HeightSampler, volume: CavernVolume, near: Mesh, far: Mesh) {
  const survey = c.springSurvey!
  const { data } = sampler
  const random = rng(c.seed ^ 0x51a776)
  const between = (lo: number, hi: number) => lo + (hi - lo) * random()
  const { jointing, along, across } = survey
  const ice = data.settings.look === LOOK_GLACIAL
  const form = jointing < 0.55 ? 6 : 7
  const large = weatheredGranite(form, 3), distant = weatheredGranite(form, 0)
  // Granite forms are scaled by their longest radius. Use the actual joint extents for
  // fallen beds so that thickness is independent of span. Both levels use the same box.
  large.computeBoundingBox()
  const centre = large.boundingBox!.getCenter(new Vector3())
  const size = large.boundingBox!.getSize(new Vector3())
  for (const geometry of [large, distant]) {
    geometry.translate(-centre.x, -centre.y, -centre.z)
    geometry.scale(1 / size.x, 1 / size.y, 1 / size.z)
  }
  const chips = weatheredGranite(form === 6 ? 7 : 6, 1, 'chip')
  const round = weatheredGranite(4, 1, true)
  const blocks: Stone[] = [], talus: Stone[] = [], gravel: Stone[] = []
  const up = new Vector3(0, 1, 0)
  const heading = new Quaternion().setFromAxisAngle(up, -Math.atan2(c.dirZ, c.dirX))
  const vertex = new Vector3()

  function seat(list: Stone[], s: number, side: number, offset: number, scale: Vector3, yaw: number, pitch = 0, roll = 0) {
    const block = list === blocks, cobble = list === gravel
    const tumble = block ? 0.045 : cobble ? 0.06 : 0.32
    const normal = new Vector3(-along - pitch + between(-tumble, tumble), 1,
      -(cobble ? 0 : across) - side * roll + between(-tumble, tumble)).normalize()
    const q = heading.clone().multiply(new Quaternion().setFromUnitVectors(up, normal))
      .multiply(new Quaternion().setFromAxisAngle(up, yaw))
    const pose = new Matrix4().makeRotationFromQuaternion(q).scale(scale)
    // Bound the whole footprint at BOTH levels. The centreline bends even under the lip.
    let inner = 0, reach = 0, low = Infinity, high = -Infinity
    const levels = block ? [large, distant] : [cobble ? round : chips]
    for (const geometry of levels) {
      const attr = geometry.getAttribute('position')
      for (let i = 0; i < attr.count; i++) {
        vertex.fromBufferAttribute(attr, i).applyMatrix4(pose)
        low = Math.min(low, vertex.y)
        high = Math.max(high, vertex.y)
        inner = Math.max(inner, side * (vertex.x * c.dirZ - vertex.z * c.dirX))
        reach = Math.max(reach, Math.abs(vertex.x * c.dirX + vertex.z * c.dirZ))
      }
    }
    // A narrow cut can hide a block inside solid hillside. Follow the trench downhill
    // until there is floor for its toe. Keep a companion on the same fall.
    for (let step = 0; step <= (block ? 5 : 0); step++, s -= 1.2) {
      let bend = 0
      for (let u = -reach; u <= reach + 0.1; u += 0.1) bend = Math.max(bend, side * centreline(c, s + u))
      const t = side * (3.5 + bend + inner + offset)
      const { x, z } = toWorld(c, s, t, { x: 0, z: 0 })
      const lx = x - c.centreX, lz = z - c.centreZ
      const ceiling = floorAt(c, s) + 3.65
      let ground = Math.max(bankAt(volume.rock, lx, lz, ceiling), bankAt(volume.ground, lx, lz, ceiling))
      const hill = terrainSurfaceAt(data, x, z)
      if (!Number.isFinite(ground)) ground = hill
      if (ground > ceiling) continue
      const water = lavaSurfaceAt(data.lava, x, z, -1e6)
      const depth = (high - low) * (block ? 0.37 : 0.48)
      let base = ground - low - depth
      // The uphill corner can be several metres higher than the downhill
      // corner. Sink the whole rigid block until both meshes fit the old hill.
      for (const geometry of levels) {
        const attr = geometry.getAttribute('position')
        for (let i = 0; i < attr.count; i++) {
          vertex.fromBufferAttribute(attr, i).applyMatrix4(pose)
          base = Math.min(base, terrainSurfaceAt(data, x + vertex.x, z + vertex.z) + 0.26 - vertex.y)
        }
      }
      if (base + high < ground + 0.06) continue
      if (cobble && base + high < water) return
      pose.setPosition(lx, base, lz)
      // Match the cut's shade below the old hillside (cavernVolume). Instance colour
      // is applied once by Three, leaving the granite's ledge snow and wet feet intact.
      const light = 1 - 0.5 * smoothstep(0.4, 4.5, hill - ground) * smoothstep(-6, c.portal - 2, s)
      list.push({ pose, ground, water, light })
      return s
    }
  }

  // One end of a detached bed digs in. The other rises over the broken toe.
  // Jointed beds leave thicker, shorter wedges, bedded slopes long tilted sheets.
  const heavy = survey.slotLeft + between(-1.3, 1.3) > survey.slotRight ? -1 : 1
  const fall = between(0.21, 0.42) + 0.12 * jointing
  for (const side of [heavy, -heavy]) {
    const main = side === heavy
    const slot = side < 0 ? survey.slotLeft : survey.slotRight
    const toe = Math.max(0, slot - 6.2) * (main ? 0.46 : 0.31)
    const start = c.portal - (main ? between(2.3, 4.3) : between(1, 5.1))
    const length = (main ? 4.95 : between(3.1, 4.25)) - jointing * 0.46
    const thickness = between(0.83, 1) + 0.2 * jointing
    // The long edge follows the joint trace. The uphill end leans into the cut
    // instead of jutting over the downhill approach at wheel height.
    const yaw = across + side * (survey.skew + between(-0.52, 0.23) + jointing * 0.43)
    const s = seat(blocks, start, side, toe, new Vector3(length, thickness, between(1.9, 2.6)),
      yaw, main ? fall : -fall * 0.42, main ? 0.56 : 0.31 + jointing * 0.24) ?? start
    if (main) {
      seat(blocks, s - length * 0.35, side, toe * 0.81,
        new Vector3(2.85, thickness * 0.78, 1.73), yaw - side * 0.78, -0.19, 0.32)
    }
    // A heap at each broken end, with the largest spalls high against the wall.
    // Leave the rest of the bank bare. Ice has no loose stones on the frozen stream.
    const count = (main ? 4 : 3) + (ice ? 2 : 0)
    const base = s - (main ? 2.56 : 1.29)
    for (let i = 0; i < count; i++) {
      const f = (i + random()) / count
      const r = (0.94 - f * 0.72) * between(0.84, 1.13)
      const at = base + between(-0.74, 0.74) - 1.12 * f
      seat(talus, at, side, (toe + 0.84) * (1 - f) + random() * 0.36,
        new Vector3(r, r * between(0.48, 0.83), r * between(0.65, 0.98)),
        yaw + between(-0.63, 0.63), between(-0.4, 0.24), 0.38)
    }
  }
  if (!ice) {
    for (const side of [heavy, -heavy]) {
      const bar = c.portal - (side === heavy ? between(6, 10) : between(0, 3))
      for (const r of [between(0.54, 0.72), between(0.26, 0.42)]) {
        seat(gravel, bar - 2 * r, side, random() * 0.23, new Vector3(r, r * 0.67, r * 0.76), between(-0.8, 0.8))
      }
    }
  }

  const line = ice ? -1e6 : terrainSnowHeight(data)
  const material = graniteMaterial(true, () => line)
  material.vertexColors = true
  const rim = springBrow(data, c, near, far, material)
  addBlocks(volume.collider, distant, blocks, rim?.collision)
  near.geometry.addEventListener('dispose', () => material.dispose())
  function batch(parent: Mesh, name: string, geo: BufferGeometry, list: Stone[]) {
    if (!list.length) {
      geo.dispose()
      return 0
    }
    const mesh = new InstancedMesh(geo, material, list.length)
    mesh.name = 'spring-dressing-' + name
    const planes = new InstancedBufferAttribute(new Float32Array(list.length * 4), 4)
    const water = new InstancedBufferAttribute(new Float32Array(list.length), 1)
    geo.setAttribute('aStoneGround', planes)
    geo.setAttribute('aStoneWaterY', water)
    list.forEach((stone, i) => {
      mesh.setMatrixAt(i, stone.pose)
      mesh.setColorAt(i, new Color().setScalar(stone.light))
      planes.setXYZW(i, 0, 1, 0, -stone.ground)
      water.setX(i, stone.water)
    })
    mesh.receiveShadow = true
    parent.add(mesh)
    return geo.getIndex()!.count / 3 * list.length
  }
  return {
    near: (rim?.near ?? 0) + batch(near, 'fall', large, blocks) + batch(near, 'talus', chips, talus) + batch(near, 'cobbles', round, gravel),
    far: (rim?.far ?? 0) + batch(far, 'fall-far', distant, blocks),
  }
}
