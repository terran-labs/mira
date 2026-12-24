import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { bigfootSpecies, createBigfoot } from '../../src/world/creatures/bigfoot'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { roomSeconds } from '../../src/core/clock'
import type { Game } from '../../src/core/Game'
import { createForestWalker } from '../../src/world/creatures/bigfootAlpine'
import { planBigfoot } from '../../src/world/creatures/bigfootTrail'
import { approach, bigfootWalker } from '../../src/world/creatures/bigfootWalker'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { creaturePose, newCreaturePose } from '../../src/world/creatures/pose'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'

function edge() {
  const alpine = planetById('alpine')!
  const settings = settingsForRecipe({ ...alpine, values: { ...alpine.values, ...ALPINE_SIERRA_SETTINGS } })
  const data = sharedTerrain(373048, settings)
  const ctx = { data, sampler: new HeightSampler(data) }
  const trail = planBigfoot(ctx)
  if (!trail) throw Error('No walkable forest edge in the Alpine study')
  return { ctx, trail, data }
}

describe('Alpine tree line', () => {
  it('crosses the view of a parked driver at local dusk and walks behind a real tree', () => {
    const { ctx, trail, data } = edge()
    const { plan, world, group, member, tree, parking, crossing, dusk, line } = trail
    const start = crossing - group.phase
    const speed = member.spec.species.walk.speed
    const pose = newCreaturePose(2)
    expect(hourWhere(line.x, data.size, start)).toBeCloseTo(dusk)
    expect(planBigfoot(ctx)?.member.legs).toEqual(member.legs)
    const walker = bigfootWalker(trail, data.size)
    const car = { ...parking, id: 1, y: world.ground(parking.x, parking.z) }
    let turn = 0
    let left = false, right = false, behind = false
    const dx = tree.x - parking.x, dz = tree.z - parking.z
    const out = member.legs[0], cruiseEnd = out.start + out.pre + out.move - out.ramp
    for (let i = 0; i < (cruiseEnd - crossing) * 20; i++) {
      creaturePose(plan, 0, 0, start + i/20, world.ground, pose)
      walker.advance(start + i/20, [car], [car])
      expect(walker.pose.x).toBeCloseTo(pose.x)
      expect(walker.pose.z).toBeCloseTo(pose.z)
      if (!i) expect(Math.abs(walker.look.turn)).toBeLessThan(.4)
      turn = Math.max(turn, Math.abs(walker.look.turn))
      expect(pose.speed).toBeCloseTo(speed)
      expect(world.clear?.(pose.x, pose.z, member.spec.species.radius)).toBe(true)
      const x = pose.x - parking.x, z = pose.z - parking.z
      const side = (dx*z - dz*x) / Math.hypot(dx, dz)
      left ||= side < -1
      right ||= side > 1
      behind ||= Math.abs(side) < .06 && dx*x + dz*z > dx*dx + dz*dz
    }
    expect(left && behind && right).toBe(true)
    expect(turn).toBeGreaterThan(Math.PI/2)
    console.info('Alpine crossing', { seed: data.seed, tree, parking, start, dusk })
  })

  it('makes room for a crossing vehicle at walking speed and shortens the distance on later visits', () => {
    const { trail, data } = edge()
    const { member, crossing, group, world, line } = trail
    const start = crossing - group.phase
    const walker = bigfootWalker(trail, data.size)
    const speed = member.spec.species.walk.speed
    walker.advance(start, [], [])
    const { x, z } = walker.pose, { dx, dz } = line
    const car = { id: 2, x, z, y: world.ground(x, z), vx: -6*dz, vz: 6*dx }
    let previousX = x, previousZ = z, aside = false
    for (let i = 1; i <= 20*12; i++) {
      const t = i/20
      car.x = x + 5*speed*dx + (t - 5)*car.vx
      car.z = z + 5*speed*dz + (t - 5)*car.vz
      walker.advance(start + t, [car], [car])
      const { pose, state } = walker
      aside ||= !!state.trip && !state.trip.gaze
      expect(Math.hypot(pose.x - previousX, pose.z - previousZ)*20).toBeLessThanOrEqual(speed*1.05)
      previousX = pose.x
      previousZ = pose.z
    }
    expect(aside).toBe(true)
    expect(approach(12, 1)).toBeGreaterThan(approach(12, 0))
    expect(approach(12, 2)).toBeGreaterThan(approach(12, 1))
  })

  it('prepares the body, eyes and shield at entry and on a quality change, then releases them', () => {
    const { ctx, trail } = edge()
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    camera.position.set(trail.parking.x, trail.world.ground(trail.parking.x, trail.parking.z) + 2, trail.parking.z)
    type Warm = { precompileMeshes(): Iterable<THREE.Mesh>; precompileQualityMeshes(): Iterable<THREE.Mesh> }
    const systems = new Set<Warm>()
    const game = { scene, camera, isPaused: false, add: systems.add.bind(systems), remove: systems.delete.bind(systems) }
    setDayClock(() => trail.crossing - trail.group.phase)
    let actor: ReturnType<typeof createForestWalker> | undefined
    try {
      actor = createForestWalker({ ...ctx, game: game as unknown as Game, liquidHeightAt: () => -Infinity })
      if (!('root' in actor) || !actor.root) throw Error('The forest walker did not mount')
      const warm = [...systems][0]
      for (const pass of [warm.precompileMeshes(), warm.precompileQualityMeshes()]) {
        const warmed = Array.from(pass)
        expect(warmed.some(m => m instanceof THREE.SkinnedMesh)).toBe(true)
        expect(warmed.some(m => !(m instanceof THREE.SkinnedMesh))).toBe(true)
        const materials = new Set(warmed.map(m => m.material))
        actor.root.parent!.traverse(o => {
          if (o instanceof THREE.Mesh) expect(materials.has(o.material), o.name).toBe(true)
        })
        actor.update(1)
      }
    } finally {
      actor?.dispose()
      setDayClock(roomSeconds)
    }
    expect(systems.size).toBe(0)
    expect(scene.getObjectByName('Alpine tree line')).toBeUndefined()
  })

  it('keeps walking through the glance and lands on the same pose when scrubbed', () => {
    for (const study of [0, 1, 2] as const) {
      const model = createBigfoot({ study })
      try {
        const species = bigfootSpecies(study)
        const head = model.root.getObjectByName('Skull')!
        const facing = () => new THREE.Vector3(1, 0, 0).transformDirection(head.matrixWorld)
        const pose = (t: number) => {
          model.update(t)
          model.object.updateMatrixWorld(true)
          return facing()
        }
        const before = pose(6.5), z = model.root.position.z
        const turned = pose(8.5)
        expect(model.root.position.z - z).toBeCloseTo(2 * species.walk.speed)
        expect(before.dot(turned)).toBeLessThan(.7)
        pose(.3)
        expect(pose(8.5).distanceTo(turned)).toBeLessThan(1e-5)
        expect(species.fast.speed).toBe(species.walk.speed)
      } finally { model.dispose() }
    }
  })

  it('shows the same walker at all distances within the family budget', () => {
    for (const mobile of [false, true]) {
      const model = createBigfoot({ mobile })
      try {
        for (const level of [0, 1, 2] as const) {
          model.setLevel(level)
          const shown = model.object.children.filter(m => m instanceof THREE.SkinnedMesh && m.visible)
          expect(shown.length).toBeGreaterThan(0)
          expect(model.triangles[level]).toBeLessThanOrEqual([mobile ? 9000 : 24000, 3000, 1300][level])
        }
      } finally { model.dispose() }
    }
  })
})
