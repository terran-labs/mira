import { afterEach, beforeAll, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { hoverSkidFriction } from '../../shared/hoverSubParams'
import { hoverSubMode } from '../../shared/previewParams'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { Hovercraft, hoverPadDamping, hoverPadStrength } from '../../src/vehicles/Hovercraft'
import { Vehicle } from '../../src/vehicles/Vehicle'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const param of [hoverPadStrength, hoverPadDamping, hoverSubMode, hoverSkidFriction]) params.set(param.def.id, param.def.default)
})

const TERRAIN_GROUP = groups(GROUP_TERRAIN, GROUP_ALL)
const UP = new Vector3(0, 1, 0)
const ROLL_AXIS = new Vector3(0, 0, 1)

function scene(y: number, velocity: Vector3, roll = 0) {
  const h = harness(9.81, false)
  const craft = new Hovercraft(h.game, h.terrain, new Vector3(0, y, 0))
  craft.isLocal = false
  craft.body.setRotation(new Quaternion().setFromAxisAngle(ROLL_AXIS, roll), true)
  craft.body.setLinvel(velocity, true)
  const hull = craft.body.collider(0)
  return {
    ...h, craft, hull,
    slab(x: number, y: number, hx: number, hy: number, friction: number) {
      return h.world.createCollider(RAPIER.ColliderDesc.cuboid(hx, hy, 80)
        .setTranslation(x, y, 0).setFriction(friction).setCollisionGroups(TERRAIN_GROUP))
    },
    contactFriction(solid: RAPIER.Collider) {
      let friction: number | undefined
      h.world.contactPair(hull, solid, m => { if (m.numSolverContacts() > 0) friction = m.friction() })
      return friction
    },
    dispose() { craft.dispose(); h.world.free() },
  }
}

function sample(h: ReturnType<typeof scene>, solid: RAPIER.Collider, ticks: number, legacy = false) {
  let contacts = 0
  let firstContactSpeed = 0
  let firstContactFriction: number | undefined
  for (let step = 0; step < ticks; step++) {
    h.craft.fixedUpdate(FIXED_DT)
    // Beta contact material. Everything else, including the pose, pads and forces, is the same.
    if (legacy) {
      h.hull.setFriction(.1)
      h.hull.setFrictionCombineRule(RAPIER.CoefficientCombineRule.Average)
    }
    h.world.step()
    h.craft.postPhysics(FIXED_DT)
    const friction = h.contactFriction(solid)
    if (friction === undefined) continue
    if (contacts === 0) {
      firstContactSpeed = -h.craft.body.linvel().z
      firstContactFriction = friction
    }
    contacts++
  }
  const velocity = h.craft.body.linvel()
  return { contacts, firstContactSpeed, firstContactFriction, along: -velocity.z, normal: velocity.x }
}

function report(label: string, result: object): void {
  if (process.env.MIRA_HOVER_GLIDE_REPORT) console.log(`GLIDE ${label} ${JSON.stringify(result)}`)
}

it.each([
  ['cave', 'coasting', 1, 0], ['cave', 'under throttle', 1, 1],
  ['base', 'coasting', .9, 0], ['base', 'under throttle', .9, 1],
] as const)('keeps forward speed in a glancing %s wall contact %s', (name, driving, friction, throttle) => {
  function run(legacy: boolean) {
    const h = scene(4, new Vector3(5, 0, -12))
    try {
      h.craft.input.y = throttle
      return sample(h, h.slab(2.8, 4, .5, 4, friction), 22, legacy)
    } finally { h.dispose() }
  }
  const baseline = run(true)
  const result = run(false)
  report(`${name} ${driving}`, { baseline, result })
  expect(Math.min(baseline.contacts, result.contacts)).toBeGreaterThan(0)
  expect(result.firstContactFriction!).toBeLessThan(baseline.firstContactFriction!)
  expect(result.firstContactSpeed).toBeGreaterThan(baseline.firstContactSpeed)
  expect(result.along).toBeGreaterThan(baseline.along)
})

it.each([['coasting', 0], ['under throttle', 1]] as const)('keeps gliding after the skid pan bottoms out %s', (driving, throttle) => {
  // Isolate solid contact from the cushion that normally prevents a belly landing.
  params.set(hoverPadStrength.def.id, 0)
  params.set(hoverPadDamping.def.id, 0)
  function run(legacy: boolean) {
    const h = scene(.55, new Vector3(0, -5, -12))
    try {
      h.craft.input.y = throttle
      return sample(h, h.slab(0, -.5, 80, .5, 1), 24, legacy)
    } finally { h.dispose() }
  }
  const baseline = run(true)
  const result = run(false)
  report(`skid ${driving}`, { baseline, result })
  expect(Math.min(baseline.contacts, result.contacts)).toBeGreaterThan(0)
  expect(result.firstContactFriction!).toBeLessThan(baseline.firstContactFriction!)
  expect(result.along).toBeGreaterThan(baseline.along)
})

it('continues to block a direct impact into a solid wall', () => {
  const h = scene(5, new Vector3(0, 0, -16))
  try {
    const wall = h.world.createCollider(RAPIER.ColliderDesc.cuboid(80, 5, .5)
      .setTranslation(0, 5, -4).setFriction(.9).setCollisionGroups(TERRAIN_GROUP))
    const result = sample(h, wall, 24)
    report('direct', result)
    expect(result.contacts).toBeGreaterThan(0)
    expect(h.craft.body.translation().z).toBeGreaterThan(-3.5)
    expect(result.along).toBeLessThanOrEqual(0)
  } finally { h.dispose() }
})

it('retains roof grip through an inverted brush and still rights on dry ground', () => {
  const h = scene(1.8, new Vector3(0, -3, -5), Math.PI)
  try {
    const result = sample(h, h.slab(0, -.5, 80, .5, 1), 35)
    report('inverted', result)
    expect(result.contacts).toBeGreaterThan(0)
    expect(result.firstContactFriction).toBeCloseTo((.1 + 1) / 2)
    expect(result.along).toBeLessThan(result.firstContactSpeed)
    h.craft.isLocal = true
    h.step(h.craft, Math.ceil((Vehicle.STUCK_SECONDS + 1) / FIXED_DT))
    expect(UP.clone().applyQuaternion(h.craft.body.rotation()).y).toBeGreaterThan(0)
  } finally { h.dispose() }
})

it.each(['seabed', 'wall'] as const)('uses skid friction on the submerged %s', (surface) => {
  params.set(hoverSubMode.def.id, 1)
  const bottom = surface === 'seabed'
  const h = scene(bottom ? .08 : 3, new Vector3(5, bottom ? -7 : 0, -12))
  try {
    h.terrain.liquidKindAt = () => 'water'
    h.terrain.liquidHeightAt = () => 10
    h.craft.wingsOpen = true
    const solid = bottom ? h.slab(0, -.5, 80, .5, 1) : h.slab(2.6, 3, .5, 3, 1)
    const result = sample(h, solid, 28)
    report(`submerged ${surface}`, result)
    expect(h.craft.wingsOpen).toBe(true)
    expect(result.contacts).toBeGreaterThan(0)
    expect(result.firstContactFriction).toBeCloseTo(hoverSkidFriction.value)
  } finally { h.dispose() }
})

it('picks up roof grip during a continuous roll along the floor', () => {
  const h = scene(1.35, new Vector3(0, -1, -3), Math.PI * .55)
  try {
    const floor = h.slab(0, -.5, 80, .5, 1)
    let previousFriction: number | undefined
    let gripChange: [number, number] | undefined
    for (let i = 0; i < 70; i++) {
      h.craft.fixedUpdate(FIXED_DT)
      h.craft.body.setAngvel({ x: 0, y: 0, z: 2 }, true)
      h.craft.body.addForce({ x: 0, y: -300, z: 0 }, true)
      h.world.step()
      h.craft.postPhysics(FIXED_DT)
      const friction = h.contactFriction(floor)
      if (previousFriction !== undefined && friction !== undefined && friction > previousFriction) {
        gripChange = [previousFriction, friction]
        break
      }
      previousFriction = friction
    }
    report('rolling contact', { gripChange })
    expect(gripChange?.[0]).toBeCloseTo(hoverSkidFriction.value)
    expect(gripChange?.[1]).toBeCloseTo((.1 + 1) / 2)
  } finally { h.dispose() }
})

it('uses a changed skid friction setting on the existing collider', () => {
  const h = scene(4, new Vector3(5, 0, -12))
  try {
    const friction = hoverSkidFriction.def.max!
    const wall = h.slab(2.8, 4, .5, 4, 1)
    params.set(hoverSkidFriction.def.id, friction)
    const result = sample(h, wall, 22)
    expect(result.contacts).toBeGreaterThan(0)
    expect(result.firstContactFriction).toBeCloseTo(friction)
  } finally { h.dispose() }
})
