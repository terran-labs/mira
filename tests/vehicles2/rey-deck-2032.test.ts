import { Vector3 } from 'three/webgpu'
import { beforeAll, expect, it, onTestFinished, vi } from 'vitest'
import { FIXED_DT, initPhysics, RAPIER } from '../../src/core/physics'
import { onRescue } from '../../src/core/rescueLog'
import { bungeeLength, bungeeMinLength, bungeeReelSpeed } from '../../src/gear/bungee/params'
import { reyGrappleReelMult } from '../../src/vehicles/rey/params'
import { Rey } from '../../src/vehicles/rey/Rey'
import { generateBaseArchetype } from '../../src/world/architecture/archetypes'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { harness } from './harness'

beforeAll(initPhysics)

const deck = { kind: 'deck' as const, x: 0, y: 9, z: 0, radius: 18, thickness: 1, sides: 24,
  yaw: -Math.PI / 24, guardRails: true, railHeight: 1.15 }
const bottom = deck.y - deck.thickness
const edge = deck.radius * Math.cos(Math.PI / deck.sides)

function grapple(innerRadius: number) {
  const h = harness()
  const built = buildSpaceBaseGeometry({
    ...generateBaseArchetype('mire-spire-atrium', 7), primitives: [{ ...deck, innerRadius }],
  }, 1, true)
  attachSpaceBaseCollider(h.world, built)
  const crown = built.collider.rails![0].points[1]
  const start = new Vector3(0, 1, -edge + 5)
  const rey = new Rey(h.game, h.terrain, start)
  const rescue = vi.fn(), stop = onRescue(rescue)
  onTestFinished(() => { stop(); rey.dispose(); h.world.free() })
  h.step(rey, 50)
  const translate = vi.spyOn(rey.body, 'setTranslation')
  const up = new Vector3(0, 1, 0)
  const hit = h.world.castRayAndGetNormal(new RAPIER.Ray(start, up), deck.y, true,
    RAPIER.QueryFilterFlags.ONLY_FIXED)!
  const anchor = start.clone().addScaledVector(up, hit.timeOfImpact)
  const move = rey.traversal
  move.hook(rey.body.translation(), anchor, bungeeReelSpeed.value * reyGrappleReelMult.value, bungeeMinLength.value, bungeeLength.value, () => move.detach())
  const tick = () => {
    h.step(rey)
    rey.update(FIXED_DT, 1)
    return rey.body.translation()
  }
  return { rey, tick, anchor, crown, input: h.game.input.state, move, cliff: move.cliff, rescue, translate }
}

it.each([0, 8])('stops a reeled grapple below the solid deck (inner radius %s)', inner => {
  const { tick, anchor, move, cliff, translate, rescue } = grapple(inner)
  let peak = -Infinity
  for (let i = 0; i < 100; i++) peak = Math.max(peak, tick().y)
  expect.soft(peak).toBeLessThan(bottom)
  expect.soft(anchor.y).toBeCloseTo(bottom)
  expect(move.attached).toBe(false)
  expect(cliff.mode).toBe('crawl')
  expect(cliff.normal.y).toBeLessThan(-.5)
  expect(cliff.contacts.every(c => c.supported)).toBe(true)
  expect(translate).not.toHaveBeenCalled()
  expect(rescue).not.toHaveBeenCalled()
})

it('crawls below the deck, rounds its rim once and clears the guard before landing', () => {
  const { rey, tick, crown, input, cliff, translate, rescue } = grapple(0)
  for (let i = 0; i < 80; i++) tick()
  const start = tick()
  input.x = 1
  for (let i = 0; i < 15; i++) {
    const p = tick()
    expect(p.y).toBeLessThan(bottom)
    expect(cliff.normal.y).toBeLessThan(-.5)
    expect(cliff.mode).toBe('crawl')
  }
  // Facing -Z, right input must still move toward +X while inverted.
  expect(tick().x - start.x).toBeGreaterThan(.1)
  input.x = 0
  input.y = 1
  let outside = false, over = false, landed = false
  let peak = -Infinity
  for (let i = 0; i < 300; i++) {
    const p = tick()
    peak = Math.max(peak, p.y)
    if (-p.z > edge && cliff.normal.z < -.5) outside = true
    if (outside) expect(cliff.normal.y).toBeGreaterThan(-.95)
    if (p.y > crown && outside) over = true
    if (!over && -p.z < edge * .96) expect(p.y).toBeLessThan(bottom)
    if (over && -p.z < edge - 1 && p.y > deck.y) {
      input.y = 0
      for (let j = 0; j < 150 && !rey.wheelsGrounded; j++) peak = Math.max(peak, tick().y)
      const feet = tick()
      landed = rey.wheelsGrounded > 0 && feet.y > deck.y && -feet.z < edge - 1 && !cliff.mode
      break
    }
  }
  expect(landed, JSON.stringify({
    outside, over, position: rey.body.translation(), mode: cliff.mode, normal: cliff.normal.toArray(),
  })).toBe(true)
  // A climb over the guard must not launch Rey a body length above it.
  expect(peak - crown).toBeLessThan(2 * rey.restHeight())
  expect(translate).not.toHaveBeenCalled()
  expect(rescue).not.toHaveBeenCalled()
})
