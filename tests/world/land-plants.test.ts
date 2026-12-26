/**
 * Large land plants (issue 710, slice 3).
 *
 * Bugs these catch: a fern's fronds or a Mire rosette's leaves drawn standing in a hull's bodywork
 * (the rosette's long leaves passed into an Omega's bonnet while its trunk held it, v26.12.1505); a
 * bush or small cactus on a spring that tears or squeezes past recognition when it bends; a fern
 * stand that stops a vehicle or throws it, where the owner wants drivable jungle (#571).
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics, createWorld, FIXED_DT, RAPIER } from '../../src/core/physics'
import { addPartingPlants, clearLandHulls, landPartGap, partInMeshes, partingRows, partVertex, publishLandHulls, refreshPartingKeys, type PartHull } from '../../src/world/terrain/landParting'
import { buildFernGeometry } from '../../src/world/terrain/ArchipelagoFerns'
import { buildSucculentGeometries } from '../../src/world/terrain/SucculentGroves'
import { treeShape } from '../../src/world/terrain/trees'
import { SPECIES } from '../../src/world/terrain/forest'
import { chainBentPoint, chainShape, geometryPoints, plantChain, type PlantChain } from '../../src/world/terrain/plantChain'
import { SpringFlora } from '../../src/world/terrain/springFlora'

beforeAll(initPhysics)

const OMEGA: Omit<PartHull, 'x' | 'z'> = { y: 1.25, halfHeight: 0.95, fx: 0, fz: 1, halfLength: 2.4, halfWidth: 1.15 }
const GAP = landPartGap.value

/** Every vertex of `geometry` placed at `root` (yaw, uniform scale), parted round a hull at (hx, hz). */
function parted(geometry: THREE.BufferGeometry, root: { x: number; y: number; z: number }, yaw: number, scale: number, hx: number, hz: number, mode: 'part' | 'press' = 'part') {
  const pos = geometryPoints(geometry).position
  const hull: PartHull = { ...OMEGA, x: hx, z: hz }
  const cos = Math.cos(yaw), sin = Math.sin(yaw), out = { x: 0, y: 0, z: 0 }
  let worst = 0, moved = 0
  for (let i = 0; i < pos.length; i += 3) {
    const lx = pos[i] * scale, ly = pos[i + 1] * scale, lz = pos[i + 2] * scale
    const x = root.x + lx * cos + lz * sin, y = root.y + ly, z = root.z - lx * sin + lz * cos
    partVertex(hull, root.x, root.z, x, y, z, GAP, out, root.y, mode)
    expect(Number.isFinite(out.x + out.y + out.z)).toBe(true)
    if (Math.hypot(out.x - x, out.z - z) > 1e-3) moved++
    // Inside the hull's footprint and height band is a leaf in the bodywork.
    const along = (out.x - hull.x) * hull.fx + (out.z - hull.z) * hull.fz
    const across = (out.x - hull.x) * hull.fz - (out.z - hull.z) * hull.fx
    // Parted leaves must clear the wheels too; laid-down fronds lie under the floor, among the wheels, as grass does.
    if (out.y > hull.y - hull.halfHeight - (mode === 'press' ? 0 : 0.8) && out.y < hull.y + hull.halfHeight) {
      const inside = Math.min(hull.halfLength - Math.abs(along), hull.halfWidth - Math.abs(across))
      worst = Math.max(worst, inside)
    }
  }
  return { worst, moved }
}

describe('fern fronds and rosette leaves part round a hull', () => {
  const fern = buildFernGeometry(true)
  const rosette = buildSucculentGeometries('rosettes').lod0
  // A rosette's trunk (0.95 m a unit of scale) stops a hull short of its root, so a hull stands at
  // least that far off; a fern is soft and a hull may stand right over it, so its fronds are laid
  // down under the hull, as grass is, rather than parted.
  const cases: [string, THREE.BufferGeometry, number, 'part' | 'press', [number, number][]][] = [
    ['a giant fern', fern, 2, 'press', [[OMEGA.halfWidth + 0.6, 0], [0, -(OMEGA.halfLength + 0.6)], [0.4, 0], [1.6, -1.2]]],
    ['a Mire rosette', rosette, 0.8, 'part', [[OMEGA.halfWidth + 0.8, 0], [0, -(OMEGA.halfLength + 0.8)], [OMEGA.halfWidth + 0.6, -(OMEGA.halfLength + 0.6)]]],
  ]
  for (const [name, geometry, scale, mode, hulls] of cases) {
    it(`leaves no part of ${name} inside a hull ${mode === 'press' ? 'beside it, ahead of it or over it' : 'beside it or ahead of it'}`, () => {
      for (const [hx, hz] of hulls) for (const yaw of [0, 1.3, 2.9]) {
        const r = parted(geometry, { x: 0, y: 0, z: 0 }, yaw, scale, hx, hz, mode)
        expect(r.worst, `${name}, hull at ${hx}, ${hz}, yaw ${yaw}`).toBeLessThanOrEqual(1e-3)
      }
    })
  }

  it('moves nothing when no hull is near', () => {
    const r = parted(fern, { x: 0, y: 0, z: 0 }, 0.4, 2, 30, 30)
    expect(r.moved).toBe(0)
  })
})

/** A forest species' chain as the forest cuts it (trees.ts chainFor). */
function speciesChain(species: number, girth: number, scale: number, yaw: number): PlantChain {
  const { position, top } = geometryPoints(treeShape(species))
  return plantChain(chainShape(position, top), girth, scale, yaw)
}

describe('bushes and small cacti on their springs', () => {
  for (const [name, species, scale] of [['a bush', SPECIES.bush, 1.1], ['a small cactus', SPECIES.cactus, 0.8]] as const) {
    it(`cuts ${name} into bands and keeps every drawn edge within 2x of its rest length at full bend`, () => {
      const c = speciesChain(species, scale, scale, 0.7)
      expect(c.shape.bands.length).toBeGreaterThanOrEqual(2)
      const g = treeShape(species), pos = geometryPoints(g).position, index = g.getIndex()
      const n = pos.length / 3, cos = Math.cos(c.yaw), sin = Math.sin(c.yaw)
      const rest = new Float32Array(n * 3), bent = new Float32Array(n * 3), out = new THREE.Vector3()
      for (let i = 0; i < n; i++) {
        const x = pos[i * 3] * c.girth, z = pos[i * 3 + 2] * c.girth
        rest[i * 3] = x * cos + z * sin; rest[i * 3 + 1] = pos[i * 3 + 1] * c.scale; rest[i * 3 + 2] = -x * sin + z * cos
        chainBentPoint(c, c.bend, 0, { x: rest[i * 3], y: rest[i * 3 + 1], z: rest[i * 3 + 2] }, out)
        bent[i * 3] = out.x; bent[i * 3 + 1] = out.y; bent[i * 3 + 2] = out.z
      }
      const len = (a: Float32Array, i: number, j: number) => Math.hypot(a[i * 3] - a[j * 3], a[i * 3 + 1] - a[j * 3 + 1], a[i * 3 + 2] - a[j * 3 + 2])
      const tri = index ? (index.array as ArrayLike<number>) : Array.from({ length: n }, (_, i) => i)
      let worst = 1
      for (let t = 0; t + 2 < tri.length; t += 3) for (const [i, j] of [[0, 1], [1, 2], [2, 0]]) {
        const a = tri[t + i], b = tri[t + j], r = len(rest, a, b)
        if (r < 1e-4) continue
        const k = len(bent, a, b) / r
        worst = Math.max(worst, k, 1 / k)
      }
      expect(worst).toBeLessThan(2)
    })
  }
})

describe('a fern stand is drivable jungle (#571)', () => {
  it('slows a vehicle pushing through it, never stops, turns or speeds it, and nothing goes non-finite', () => {
    const world = createWorld(9.81)
    try {
      const flora = new SpringFlora(world, 1000)
      const { position, top } = geometryPoints(buildFernGeometry(true))
      const c = plantChain(chainShape(position, top), 2, 2, 0.3)
      expect(c.soft, 'a fern is soft: sensors, not a wall').toBe(true)
      flora.register({ x: 0, y: 0, z: -6, yaw: 0.3, radius: 5, chain: c, wake: 24, visible: () => true, shapes: () => [], draw: () => {} })
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 1.25, 0).setGravityScale(0))
      world.createCollider(RAPIER.ColliderDesc.cuboid(1.15, 0.95, 2.4), body)
      body.setLinvel({ x: 0, y: 0, z: -5 }, true)
      const mass = body.mass()
      let slowest = 5, through = false
      for (let i = 0; i < Math.round(6 / FIXED_DT); i++) {
        // An engine holding 5 m/s with up to 4 m/s^2, as a driver's throttle would.
        const vz = body.linvel().z
        if (vz > -5) body.applyImpulse({ x: 0, y: 0, z: -Math.min(4 * FIXED_DT, 5 + vz) * mass }, true)
        const before = body.linvel()
        flora.step(body, FIXED_DT)
        world.step()
        const v = body.linvel()
        expect(Number.isFinite(v.x + v.y + v.z)).toBe(true)
        // The fern only ever slows it, and along its own line.
        expect(Math.hypot(v.x, v.z)).toBeLessThanOrEqual(Math.hypot(before.x, before.z) + 1e-6)
        expect(Math.abs(v.x)).toBeLessThan(1e-6)
        slowest = Math.min(slowest, Math.hypot(v.x, v.z))
        if (body.translation().z < -12) { through = true; break }
      }
      expect(slowest, 'it held the vehicle back').toBeLessThan(5)
      expect(through, 'and the vehicle came out the far side').toBe(true)
    } finally { world.free() }
  })
})

describe('the fern a hull stands on lies down, whichever level it is drawn at (#1015)', () => {
  it('finds the plant again when it changes place in a mesh after the hulls are published', () => {
    const world = createWorld(9.81)
    // Six plants 20 m apart, the car on the third.
    const plants = Array.from({ length: 6 }, (_, i) => ({ x: i * 20, y: 0, z: 0, reach: 4, keys: [] as number[] }))
    const meshes = [0, 1].map(() => new THREE.InstancedMesh(new THREE.BufferGeometry(), new THREE.MeshBasicMaterial(), 6))
    const moved = partInMeshes(meshes, plants)
    const stop = addPartingPlants(() => plants)
    // What the shader does: the rows whose key is this mesh's patch and this instance's place.
    const rootOf = (level: number, place: number) => partingRows().find(row => row.key === meshes[level].userData.partPatch * 4096 + place)?.x
    try {
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(40, 1.25, 0))
      world.createCollider(RAPIER.ColliderDesc.cuboid(1.15, 0.95, 2.4), body)
      for (let i = 0; i < 6; i++) moved(0, i, i)
      publishLandHulls([body], 1000)
      expect(partingRows()).toHaveLength(1)
      expect(rootOf(0, 2)).toBe(40)

      // It moves to the first place of the near mesh, and fades in as the far mesh's fourth.
      moved(0, 0, -1); moved(0, 2, 0); moved(1, 2, 3)
      refreshPartingKeys()
      expect(partingRows()).toHaveLength(2)
      expect(rootOf(0, 0)).toBe(40)
      expect(rootOf(1, 3)).toBe(40)
      expect(rootOf(0, 2)).toBeUndefined()

      moved(0, 2, -1)
      refreshPartingKeys()
      expect(partingRows()).toHaveLength(1)
      expect(rootOf(1, 3)).toBe(40)
    } finally {
      stop()
      clearLandHulls()
      world.free()
    }
  })
})
