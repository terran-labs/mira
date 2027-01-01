/**
 * Headlights (#176). Bugs these catch:
 *   - a beam that leaves the body below or ahead of the lamp a player sees (the buggy's came out
 *     of its bumper, 0.32 m under the lens; the tank's from inside its hull);
 *   - other vehicles' real-time headlights drawn below the top quality levels, or the player's
 *     own switched off by default;
 *   - a beam under water that is no wider, shorter or less than twice as bright as in air.
 */
import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { buggyBody } from '../../src/vehicles/buggygen/body'
import { buildParts } from '../../src/vehicles/buggygen/parts'
import { LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'
import { sherpa } from '../../src/vehicles/tank/shipped'
import { REST_HEIGHT } from '../../src/vehicles/Vehicle'
import { jetScale } from '../../src/vehicles/jetgen/size'
import { LAMP_POSES, beamWater, lampPoseFor, lampHere, poseSpot } from '../../src/vehicles/effects/lamps'
import { createConeBatch, createConeHaze, writeVehicleCones } from '../../src/vehicles/effects/cones'
import { headlightsEnabled } from '../../src/vehicles/effects/headlights'
import { presetCell, type QualityLevel } from '../../src/core/quality'
import '../../src/vehicles/effects/pools'
import { params } from '../../shared/params'

/** Centre of the right-hand headlight lens faces whose front lies within 6 cm of the lens's foremost point. */
function buggyLens(): T.Vector3 {
  const body = buggyBody.build(0).filter(p => p.part === 'body')
  const pieces = [...body, ...buildParts(0, body.map(p => p.geometry)).pieces].filter(p => p.role === 'lamp')
  const points: T.Vector3[] = []
  for (const p of pieces) {
    const pos = p.geometry.attributes.position
    for (let i = 0; i < pos.count; i++) if (pos.getZ(i) < 0 && pos.getX(i) > 0) points.push(new T.Vector3().fromBufferAttribute(pos, i))
  }
  const front = Math.min(...points.map(v => v.z))
  const cap = points.filter(v => v.z < front + .06)
  return cap.reduce((a, v) => a.add(v), new T.Vector3()).divideScalar(cap.length)
}

/** The tank's model sits half a track pod (1.37 m) below the vehicle's origin (Tank.ts GROUND). */
const TANK_MODEL_Y = -1.37 / 2

describe('each headlight beam leaves the lamp on the body', () => {
  it('buggy: at the lens of the generated body', () => {
    const lens = buggyLens(), pose = LAMP_POSES.buggy
    expect(Math.abs(pose.x - lens.x), `lens x ${lens.x.toFixed(3)}`).toBeLessThan(.06)
    expect(Math.abs(pose.y - lens.y), `lens y ${lens.y.toFixed(3)}`).toBeLessThan(.06)
    expect(Math.abs(pose.z - lens.z), `lens z ${lens.z.toFixed(3)}`).toBeLessThan(.06)
  })
  it('hovercraft: at the beam origins its body places on its lamp band', () => {
    const lamp = LOWWING_SPEC.build(1).beams.find(b => b[0] > 0)!, pose = LAMP_POSES.hovercraft
    expect(new T.Vector3(pose.x, pose.y, pose.z).distanceTo(new T.Vector3(...lamp))).toBeLessThan(.03)
  })
  it('tank: on one of its nose lamps', () => {
    const pose = LAMP_POSES.tank, at = new T.Vector3(pose.x, pose.y, pose.z)
    const nearest = Math.min(...sherpa.hull().headlamps.map(h => h.clone().setY(h.y + TANK_MODEL_Y).distanceTo(at)))
    expect(nearest).toBeLessThan(.05)
  })
  it.each(['buggy', 'hovercraft', 'jet', 'tank'] as const)('%s: aims from the lamp\'s height at rest', kind => {
    const pose = lampPoseFor(kind), scale = kind === 'jet' ? jetScale() : 1
    expect(Math.abs(pose.restHeight - (REST_HEIGHT[kind] + pose.y * scale))).toBeLessThan(.03)
  })
})

describe('real-time headlight defaults by quality level', () => {
  it('enables player real-time headlights at High+ on desktop and Cinematic+ on mobile', () => {
    expect(headlightsEnabled.def.default).toBe(true)
    const at = (level: number, profile: 'desktop' | 'mobile') => presetCell('light.headlights', level as QualityLevel, profile)
    for (const level of [0, 1, 2]) expect(at(level, 'desktop'), `desktop level ${level}`).toBe(false)
    for (const level of [3, 4, 5]) expect(at(level, 'desktop'), `desktop level ${level}`).toBe(true)
    for (const level of [0, 1, 2, 3]) expect(at(level, 'mobile'), `mobile level ${level}`).toBe(false)
    for (const level of [4, 5]) expect(at(level, 'mobile'), `mobile level ${level}`).toBe(true)
  })
  it('other vehicles\' headlights on the ground are off below the top two levels', () => {
    const def = params.get('light.groundPools')!.def.default as number
    expect(def).toBeGreaterThan(0)
    const at = (level: number) => presetCell('light.groundPools', level as QualityLevel) ?? def
    for (const level of [0, 1, 2, 3]) expect(at(level), `level ${level}`).toBe(0)
    for (const level of [4, 5]) expect(at(level), `level ${level}`).toBeGreaterThan(0)
  })
})

describe('underwater high beams', () => {
  const dry = beamWater.depthAt
  afterEach(() => { beamWater.depthAt = dry })
  /** A lamp `depth` metres under a sea at y 0. */
  const sea = () => { beamWater.depthAt = y => -y }

  it('leave a beam in air unchanged', () => {
    const pose = LAMP_POSES.buggy, air = { spread: pose.spread, reach: pose.reach, gain: 1, aim: 1 }
    expect({ ...lampHere(pose, -Infinity) }).toEqual(air)
    expect({ ...lampHere(pose, -2) }).toEqual(air)
  })

  it('make a deep beam wider, longer and at least twice as bright, easing in from the surface', () => {
    const pose = LAMP_POSES.buggy, deep = { ...lampHere(pose, 50) }, shallow = { ...lampHere(pose, .3) }
    expect(deep.gain).toBeGreaterThanOrEqual(2)
    expect(deep.spread).toBeGreaterThan(pose.spread); expect(deep.reach).toBeGreaterThan(pose.reach)
    expect(shallow.gain).toBeGreaterThan(1); expect(shallow.gain).toBeLessThan(deep.gain)
  })

  it('reach the player\'s spot lights through their rig\'s place in the world', () => {
    sea()
    const pose = LAMP_POSES.buggy, rig = new T.Group(), spot = new T.SpotLight()
    rig.add(spot)
    rig.position.set(0, 5, 0); rig.updateMatrixWorld(true); poseSpot(spot, pose, pose.x)
    const air = { angle: spot.angle, distance: spot.distance, light: spot.color.r }
    rig.position.set(0, -55, 0); rig.updateMatrixWorld(true); poseSpot(spot, pose, pose.x)
    expect(spot.angle).toBeGreaterThan(air.angle)
    expect(spot.angle).toBeLessThan(Math.PI / 2)
    expect(spot.distance).toBeGreaterThan(air.distance)
    expect(spot.color.r / air.light).toBeGreaterThanOrEqual(2)
    // Back in air it is the dry beam again.
    rig.position.set(0, 5, 0); rig.updateMatrixWorld(true); poseSpot(spot, pose, pose.x)
    expect(spot.angle).toBeCloseTo(air.angle, 9); expect(spot.color.r).toBeCloseTo(air.light, 9)
  })

  // The owner, 15 December 2026 (#732): "illuminate the terrain the same at night, but the beams
  // should be less blinding themselves." The extra underwater light is the spot light's, on what
  // the lamps light (the test above); the shaft in the water is wider but takes none of it.
  it('widens every vehicle\'s beam in the water, and keeps its shaft from the underwater boost', () => {
    sea()
    const pose = LAMP_POSES.hovercraft, cone = (y: number) => {
      const lamp = new T.Object3D(); lamp.position.set(0, y, 0); lamp.updateMatrixWorld(true)
      const mesh = createConeBatch(createConeHaze()), m = new T.Matrix4(), c = new T.Color()
      writeVehicleCones(mesh, 0, lamp, [lamp, lamp], new T.Color(1, 1, 1), 1, m, undefined, pose, [10])
      mesh.getMatrixAt(0, m)
      const colour = mesh.geometry.getAttribute('coneColour') as T.InstancedBufferAttribute
      c.setRGB(colour.getX(0), colour.getY(0), colour.getZ(0))
      const radius = new T.Vector3(1, 0, -1).applyMatrix4(m).distanceTo(new T.Vector3(0, 0, -1).applyMatrix4(m))
      return { radius, light: c.r }
    }
    const air = cone(3), deep = cone(-55)
    expect(deep.radius).toBeGreaterThan(air.radius)
    expect(deep.light).toBeGreaterThan(0)
    expect(deep.light).toBeLessThanOrEqual(air.light)
  })
})
