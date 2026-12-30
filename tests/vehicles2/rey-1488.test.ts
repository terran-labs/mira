import { Vector3 } from 'three/webgpu'
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { Rey } from '../../src/vehicles/rey/Rey'
import { harness } from './harness'

beforeAll(initPhysics)

function scene(z = .4) {
  const h = harness()
  const rey = new Rey(h.game, h.terrain, new Vector3(0, 1, z))
  const input = h.game.input.state
  const solid = (y: number, depth = 1.75, width = 3) =>
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(width, depth, 3).setTranslation(0, y - depth, -3)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  onTestFinished(() => { rey.dispose(); h.world.free() })
  h.step(rey, 60)
  const tick = () => { h.step(rey); rey.update(FIXED_DT, 1) }
  const jump = () => { input.brakes = true; tick(); input.brakes = false }
  return { ...h, rey, input, solid, tick, jump }
}

it('uses the jump to catch with both palms and plants on the deck without writing the body position', () => {
  const { rey, solid, jump, tick } = scene()
  solid(3.5)
  const set = vi.spyOn(rey.body, 'setTranslation')
  const last = new Vector3().copy(rey.body.translation())
  jump()
  let frames = 0, held = 0
  for (let i = 0; i < 145; i++) {
    tick()
    const p = rey.body.translation()
    if (!Number.isFinite(p.x + p.y + p.z) || last.distanceTo(p) > .42 || Math.abs(p.x) > .05) throw Error('Body jumped')
    last.copy(p)
    if (!rey.climbing) continue
    frames++
    const wrists = [rey.rig.leftArm, rey.rig.rightArm].map(a => a.wrist.getWorldPosition(new Vector3()))
    if (wrists.every(v => Math.abs(v.z) < .06 && Math.abs(v.y - 3.53) < .05)) held++
  }
  expect(frames).toBeGreaterThan(0)
  expect(held).toBeGreaterThan(5)
  expect(set).not.toHaveBeenCalled()
  expect(rey.climbing).toBe(false)
  expect(last.z).toBeLessThan(-.35)
  expect(last.y - rey.restHeight()).toBeCloseTo(3.5, 1)
  expect(rey.wheelsGrounded).toBeGreaterThan(0)
})

it.each(['roof','narrow','water','lava','sensor','distant','no jump'])('refuses an unsafe catch or missing input (%s)', kind => {
  const { rey, solid, terrain, jump, tick } = scene(kind === 'distant' ? 1.9 : .4)
  const edge = solid(3.5, 1.75, kind === 'narrow' ? .1 : 3)
  // An overhang covers both Rey and the deck. A flush roof is itself another reachable edge.
  if (kind === 'roof') solid(4.92, .1).setTranslation({ x: 0, y: 4.82, z: -1 })
  if (kind === 'sensor') edge.setSensor(true)
  if (kind === 'water') terrain.liquidHeightAt = () => .1
  if (kind === 'lava') terrain.liquidKindAt = (_, z) => z < 0 ? 'lava' : null
  if (kind === 'no jump') rey.body.setLinvel({ x: 0, y: 9, z: 0 }, true)
  else jump()
  for (let i = 0; i < 100; i++) {
    tick()
    if (rey.climbing) throw Error('Unexpected catch at step ' + i)
  }
})

it.each(['jump','back','obstruction','lost support','reset'])('releases the edge on %s', kind => {
  const { rey, solid, jump, tick, world, input } = scene()
  const edge = solid(3.5)
  jump()
  for (let i = 0; i < 60 && !rey.climbing; i++) tick()
  expect(rey.climbing).toBe(true)
  if (kind === 'jump') input.brakes = true
  if (kind === 'back') input.y = -1
  if (kind === 'obstruction') solid(4.92, .1)
  if (kind === 'lost support') world.removeCollider(edge, true)
  if (kind === 'reset') rey.resetForWorld()
  for (let i = 0; i < 8; i++) tick()
  expect(rey.climbing).toBe(false)
  expect(rey.body.translation().z).toBeGreaterThan(0)
})
