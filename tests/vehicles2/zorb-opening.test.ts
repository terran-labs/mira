import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { Tank } from '../../src/vehicles/Tank'
import { openEase, zorbRadius, ZorbShield, ZORB_DEFAULT_CAM_OFFSET } from '../../src/vehicles/zorb'
import { harness } from './harness'

beforeAll(initPhysics)
const settings = ['zorb.constantOpening', 'zorb.morph', 'zorb.morphTime', 'zorb.lively']
const saved = new Map<string, unknown>()
beforeEach(() => {
  for (const id of settings) saved.set(id, params.get(id)?.value)
  params.set('zorb.constantOpening', true)
})
afterEach(() => { for (const [id, value] of saved) params.set(id, value) })

type Site = 'air' | 'flat' | 'wall' | 'gully' | 'inverted slope' | 'water' | 'lava'
const up = new Vector3(0, 1, 0), zAxis = new Vector3(0, 0, 1)

/**
 * The opening's radius at time fraction `f`: steady with the preview off, the springy ease-out
 * (`zorb.lively`, fast styles only) with it on. The clearance checks below hold for both.
 */
function law(style: number, f: number): number {
  return params.get('zorb.lively')!.value && style > 0 ? openEase(f, Number(params.get('zorb.openEase')!.value)) : f
}

function open(kind: VehicleKind, site: Site, style: number) {
  params.set('zorb.morph', style)
  const duration = style === 0 ? 1 : Number(params.get('zorb.morphTime')!.value)
  const h = harness(9.81, false)
  const contacts: RAPIER.Collider[] = []
  // A solid tilted slab whose top face goes through the origin. Opposing slabs form an open V.
  const slab = (angle: number) => {
    const q = new Quaternion().setFromAxisAngle(zAxis, angle)
    const c = h.world.createCollider(RAPIER.ColliderDesc.cuboid(70, .5, 70)
      .setTranslation(.5 * Math.sin(angle), -.5 * Math.cos(angle), 0)
      .setRotation(q).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    contacts.push(c)
  }
  const slope = site === 'gully' ? Math.PI / 4 : site === 'inverted slope' ? Math.PI / 7 : 0
  slab(slope)
  if (site === 'gully') slab(-slope)
  h.terrain.heightAt = x => Math.tan(slope) * (site === 'gully' ? Math.abs(x) : x)
  h.terrain.normalAt = (x, _z, out) => out.set(-Math.tan(slope) * (site === 'gully' && x < 0 ? -1 : 1), 1, 0).normalize()
  const wet = site === 'water' || site === 'lava'
  if (wet) Object.assign(h.terrain, { liquidKindAt: () => site, liquidHeightAt: () => 12 })
  const position = new Vector3(0, site === 'air' ? 150 : wet ? 13 : 3, 0)
  const v = kind === 'tank' ? new Tank(h.game, h.terrain, position) : createVehicle(h.game, h.terrain, kind, position)
  const shield = new ZorbShield(h.game.scene)
  try {
    v.isLocal = false
    if (site === 'inverted slope') v.body.setRotation(new Quaternion().setFromAxisAngle(zAxis, Math.PI + slope), true)
    if (site === 'inverted slope') {
      // The overturned hull is actually resting on the sloping rock when the player opens.
      const touchesSlope = () => Array.from({ length: v.body.numColliders() }, (_, i) =>
        contacts[0].contactCollider(v.body.collider(i), .02)).some(Boolean)
      for (let i = 0; i < 100 && !touchesSlope(); i++) h.step(v)
      expect(touchesSlope()).toBe(true)
      expect(up.clone().applyQuaternion(new Quaternion().copy(v.body.rotation())).y).toBeLessThan(0)
    } else h.step(v, site === 'air' || wet ? 1 : 40)
    if (site === 'wall') {
      // Bring the wall up to the actual resting hull. Its shape and clearance differ by vehicle.
      const wall = h.world.createCollider(RAPIER.ColliderDesc.cuboid(.5, 30, 40)
        .setTranslation(50, 15, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
      let gap = Infinity
      for (let i = 0; i < v.body.numColliders(); i++) {
        const contact = v.body.collider(i).contactCollider(wall, 100)
        if (contact) gap = Math.min(gap, contact.distance)
      }
      expect(Number.isFinite(gap)).toBe(true)
      wall.setTranslation(new Vector3(50 - gap + .01, 15, 0))
      contacts.push(wall)
      h.step(v)
    }

    const start = new Vector3().copy(v.body.translation())
    v.input.zorb = true
    const steps = Math.ceil(duration / FIXED_DT)
    let worstGap = 0, startWallGap = Infinity, peakMove = 0
    let radiusError = 0, shieldError = 0
    for (let step = 1; step <= steps; step++) {
      const before = new Vector3().copy(v.body.translation())
      v.fixedUpdate(FIXED_DT)
      // Separation may change velocity, but only the physics step moves the vehicle.
      expect(new Vector3().copy(v.body.translation()).distanceTo(before)).toBeLessThan(1e-5)
      const ball = v.zorb.collider!
      if (step === 1 && site === 'wall') {
        startWallGap = contacts[1].contactCollider(ball, v.zorb.target)!.distance + ball.radius()
        expect(startWallGap).toBeLessThan(v.zorb.target)
      }
      h.world.step()
      const integrated = new Vector3().copy(v.body.translation())
      v.postPhysics(FIXED_DT)
      expect(integrated.distanceTo(v.body.translation())).toBeLessThan(1e-5)
      peakMove = Math.max(peakMove, before.distanceTo(integrated))
      for (const face of contacts) {
        const contact = face.contactCollider(ball, 0)
        if (contact) worstGap = Math.min(worstGap, contact.distance)
      }
      const expectedRadius = v.zorb.target * law(style, Math.min(1, step * FIXED_DT / duration))
      shield.update(FIXED_DT, v.zorb, v.object, 0xffffff, false)
      radiusError = Math.max(radiusError, Math.abs(ball.radius() - expectedRadius))
      // The springy lock's wobble springs the drawn shell past its size on purpose, from the lock on.
      shieldError = Math.max(shieldError, Math.abs(shield.mesh.scale.x / (1 + shield.wobble) - expectedRadius))
    }
    expect(v.zorb.collider!.radius(), `${site} final radius`).toBeCloseTo(v.zorb.target, 4)
    if (kind === 'tank') {
      expect(v.kind).toBe('tank')
      expect(v.zorb.target).toBeCloseTo(zorbRadius(Number(params.get('zorb.size')!.value), ZORB_DEFAULT_CAM_OFFSET))
    }
    expect(radiusError, `${site} collider growth`).toBeLessThan(1e-4)
    expect(shieldError, `${site} rendered growth`).toBeLessThan(1e-4)
    // A tolerance of one growth step permits discrete contact resolution but catches an
    // embedded sphere. Two V faces require more vertical travel per step than a flat floor.
    // The largest single step's growth: the first, for an ease-out.
    const growthStep = v.zorb.target * law(style, FIXED_DT / duration)
    expect(worstGap, site).toBeGreaterThan(-growthStep - .02)
    expect(peakMove, site).toBeLessThan(3 * growthStep + .1)
    if (site === 'wall') expect(start.x - v.body.translation().x).toBeGreaterThan(v.zorb.target - startWallGap - growthStep)
    if (site === 'gully') {
      const center = v.zorb.centre(new Vector3())
      expect(center.y * Math.cos(slope) - Math.abs(center.x) * Math.sin(slope)).toBeGreaterThan(v.zorb.target - growthStep)
    }
    if (site !== 'air' && !wet && kind === 'buggy') {
      // A stationary player must not leave the obstacle at the expansion speed.
      h.step(v, 4)
      const vel = v.body.linvel()
      const away = site === 'wall' ? -vel.x : vel.y
      // Springy, the ball is let go upward at no more than its pop: the speed that rises
      // `zorb.deployBounce` plus what the ball still had to grow, at most one step's growth.
      const pop = params.get('zorb.lively')!.value && style > 0 && site !== 'wall'
        ? Math.sqrt(2 * 9.81 * (Number(params.get('zorb.deployBounce')!.value) + growthStep)) : 0
      expect(away, `${site} residual launch`).toBeLessThan(Math.max(pop, v.zorb.target / duration / 2))
    }
    for (const pose of [v.body.translation(), v.body.linvel(), v.body.angvel()]) {
      expect([pose.x, pose.y, pose.z].every(Number.isFinite)).toBe(true)
    }
  } finally { shield.dispose(); v.dispose(); h.world.free() }
}

/** A thin rock shell standing at `x`, its front toward `facing` x. */
const wall = (h: ReturnType<typeof harness>, x: number, facing: number) => h.world.createCollider(RAPIER.ColliderDesc.trimesh(
  new Float32Array([x, -60, -60, x, 60, -60, x, 60, 60, x, -60, 60]), new Uint32Array(facing > 0 ? [0, 1, 2, 0, 2, 3] : [0, 2, 1, 0, 3, 2]),
  RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))

/** One large thin rock face through `at`, whose front looks along `n`. */
function facing(h: ReturnType<typeof harness>, at: Vector3, n: Vector3): RAPIER.Collider {
  const a = zAxis.clone().cross(n).normalize().multiplyScalar(80), b = n.clone().cross(a).normalize().multiplyScalar(80)
  const corners = [[-1, -1], [1, -1], [1, 1], [-1, 1]].flatMap(([i, j]) => at.clone().addScaledVector(a, i).addScaledVector(b, j).toArray())
  return h.world.createCollider(RAPIER.ColliderDesc.trimesh(new Float32Array(corners), new Uint32Array([0, 1, 2, 0, 2, 3]),
    RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
}

for (const lively of [false, true]) describe(`constant Zorb opening${lively ? ', springy (zorb.lively)' : ''}`, () => {
  beforeEach(() => { params.set('zorb.lively', lively) })
  it.each(['air', 'flat', 'wall', 'gully', 'inverted slope', 'water', 'lava'] as const)(
    'opens at the configured rate with physical clearance in %s', site => open('buggy', site, 1))
  for (const { kind } of VEHICLE_KINDS.filter(v => v.kind !== 'buggy' && v.kind !== 'tank')) {
    it(`pushes the ${kind} clear of the wall on schedule`, () => open(kind, 'wall', 2))
  }
  it('pushes the real tank clear of the wall on schedule', () => open('tank', 'wall', 2))
  it('keeps the classic shield on its one-second opening', () => open('buggy', 'flat', 0))
  it('follows a retuned fast opening across a partial last step', () => {
    params.set('zorb.morphTime', .25)
    open('buggy', 'wall', 3)
  })
  it('keeps the chassis between opposing solids when the full shell cannot fit', () => {
    params.set('zorb.morph', 1)
    const h = harness(9.81, false), roof = 7
    const faces = [-.5, roof + .5].map(y => h.world.createCollider(
      RAPIER.ColliderDesc.cuboid(80, .5, 80).setTranslation(0, y, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))))
    const v = createVehicle(h.game, h.terrain, 'buggy', new Vector3(0, 2, 0))
    try {
      v.isLocal = false
      h.step(v, 100)
      const hull = Array.from({ length: v.body.numColliders() }, (_, i) => v.body.collider(i))
      v.input.zorb = true
      const seconds = Number(params.get('zorb.morphTime')!.value)
      for (let i = 0; i < Math.ceil(seconds / FIXED_DT) + 100; i++) {
        h.step(v)
        const center = v.zorb.centre(new Vector3()), speed = new Vector3().copy(v.body.linvel()).length()
        expect(center.y).toBeGreaterThan(0)
        expect(center.y).toBeLessThan(roof)
        expect(speed).toBeLessThan(3 * v.zorb.target / seconds)
        for (const part of hull) for (const face of faces) {
          expect(face.contactCollider(part, 0)?.distance ?? 0).toBeGreaterThan(-.1)
        }
      }
      expect(2 * v.zorb.target).toBeGreaterThan(roof)
    } finally { v.dispose(); h.world.free() }
  })
  it('opens fully in a gap too narrow for it, then eases to the room there is and grows back once there is more (#1176)', () => {
    params.set('zorb.morph', 1)
    const h = harness(), room = 4, v = createVehicle(h.game, h.terrain, 'buggy', new Vector3(0, 2, 0))
    // Thin shells, as the rocks are: past one, the same contact would push the ball on through.
    const walls = [-1, 1].map(side => wall(h, side * room, -side))
    const x = () => v.zorb.centre(new Vector3()).x
    try {
      v.isLocal = false; h.step(v, 100); v.input.zorb = true
      let full = -1, steps = 0
      for (; steps < 500; steps++) {
        h.step(v); expect(Math.abs(x())).toBeLessThan(room)
        if (full < 0 && v.zorb.radius === v.zorb.target) full = steps
        // The push that frees a jammed vehicle: full size on time, and held there before anything eases.
        if (full >= 0 && steps <= full + Math.floor(0.4 / FIXED_DT)) expect(v.zorb.radius).toBe(v.zorb.target)
      }
      expect(full * FIXED_DT).toBeLessThan(Number(params.get('zorb.morphTime')!.value) + 0.1)
      expect(v.zorb.radius, 'it fits between the walls').toBeLessThan(room + 0.05)
      expect(v.zorb.radius, 'it takes the room there is').toBeGreaterThan(room - 0.1)
      const at = v.zorb.centre(new Vector3()); h.step(v, 50)
      expect(v.zorb.centre(new Vector3()).distanceTo(at), 'it lies still').toBeLessThan(0.01)
      for (const w of walls) h.world.removeCollider(w, true)
      h.step(v, 300)
      expect(v.zorb.radius, 'resting on the ground, it still grows back').toBe(v.zorb.target)
      expect(v.zorb.guarding).toBe(false)
    } finally { v.dispose(); h.world.free() }
  })
  it('never eases below the hull inside it (#1176)', () => {
    params.set('zorb.morph', 1)
    const h = harness(), v = createVehicle(h.game, h.terrain, 'buggy', new Vector3(0, 2, 0))
    try {
      v.isLocal = false; h.step(v, 100); v.input.zorb = true; h.step(v, 40)
      for (const side of [-1, 1]) wall(h, side * 0.5, -side)
      h.step(v, 600)
      const c = v.zorb.centre(new Vector3())
      for (let i = 0; i < v.body.numColliders(); i++) {
        const hull = v.body.collider(i)
        if (hull.isSensor() || hull.handle === v.zorb.collider!.handle) continue
        // No part of the hull lies outside the ball, looked at from far away on every side.
        for (let k = 0; k < 200; k++) {
          const a = k * 2.399963, y = 1 - 2 * (k + 0.5) / 200, q = Math.sqrt(1 - y * y), d = new Vector3(Math.cos(a) * q, y, Math.sin(a) * q)
          const t = hull.castRay(new RAPIER.Ray(c.clone().addScaledVector(d, 20), d.clone().negate()), 20, true)
          if (t >= 0) expect(20 - t).toBeLessThan(v.zorb.radius + 1e-3)
        }
      }
    } finally { v.dispose(); h.world.free() }
  })
  it('eases only between rock on opposite sides, never off one wall or a wall and the ground (#1176)', () => {
    params.set('zorb.morph', 1)
    const h = harness(), v = createVehicle(h.game, h.terrain, 'buggy', new Vector3(0, 2, 0))
    try {
      v.isLocal = false; h.step(v, 100); v.input.zorb = true; h.step(v, 40)
      wall(h, 6, -1)
      const press = () => { h.step(v); const c = v.zorb.centre(new Vector3()), p = v.body.translation()
        // Held 0.2 m into the wall and 0.1 m into the ground, whatever the solver does about it.
        v.body.setTranslation({ x: p.x + 6 - v.zorb.target + 0.2 - c.x, y: p.y + v.zorb.target - 0.1 - c.y, z: p.z }, true); v.body.setLinvel({ x: 0, y: 0, z: 0 }, true) }
      for (let i = 0; i < 100; i++) { press(); expect(v.zorb.radius).toBe(v.zorb.target) }
      expect(v.zorb.guarding).toBe(true)
      wall(h, -3, 1)
      for (let i = 0; i < 100; i++) press()
      expect(v.zorb.radius, 'a second wall opposite the first').toBeLessThan(v.zorb.target)
    } finally { v.dispose(); h.world.free() }
  })
  it('a press of Space opens a pinned ball again, once, and is a hop everywhere else (#1176)', () => {
    params.set('zorb.morph', 1)
    const h = harness(), v = createVehicle(h.game, h.terrain, 'buggy', new Vector3(0, 2, 0)), sizes: number[] = []
    const run = (steps: number) => { sizes.length = 0; for (let i = 0; i < steps; i++) { h.step(v); sizes.push(v.zorb.radius) } }
    let walls: RAPIER.Collider[] = []
    try {
      v.isLocal = false; h.step(v, 100); v.input.zorb = true
      walls = [-1, 1].map(side => wall(h, side * 4, -side)); run(500)
      expect(v.zorb.eased).toBe(true); expect(v.zorb.pinned, 'it fits at this size').toBe(false)
      v.input.special = !v.input.special; run(150)
      expect(Math.max(...sizes), 'there a press does not open it').toBeLessThan(4.1)
      for (const w of walls) h.world.removeCollider(w, true)
      run(400); expect(v.zorb.radius).toBe(v.zorb.target); const hops = v.zorb.hops
      v.input.special = !v.input.special; run(150); expect(v.zorb.hops, 'on the ground Space hops').toBe(hops + 1)
      // Opened between walls narrower than the ball that just holds the hull.
      v.input.zorb = false; run(200)
      const x = v.body.translation().x; walls = [-1, 1].map(side => wall(h, x + side * 2.3, -side))
      v.input.zorb = true; run(500)
      expect(v.zorb.pinned).toBe(true)
      const least = v.zorb.radius; run(300)
      expect(Math.max(...sizes), 'nothing opens it but a press').toBe(least)
      v.input.special = !v.input.special; run(500)
      expect(sizes.findIndex(r => r === v.zorb.target) * FIXED_DT, 'full size, at the rate of any opening').toBeLessThan(Number(params.get('zorb.morphTime')!.value) + 0.1)
      expect(Math.max(...sizes)).toBe(v.zorb.target)
      expect(v.zorb.pinned, 'still wedged, it eased again').toBe(true); expect(v.zorb.hops, 'that press was no hop').toBe(hops + 1)
      run(300); expect(Math.max(...sizes), 'Space left down does not repeat it').toBeCloseTo(least, 3)
    } finally { v.dispose(); h.world.free() }
  })
  it("another player's copy of a wedged ball comes to the same size (#1176)", () => {
    params.set('zorb.morph', 1)
    const h = harness(), own = createVehicle(h.game, h.terrain, 'buggy', new Vector3(0, 2, 0))
    const far = harness(), copy = createVehicle(far.game, far.terrain, 'buggy', new Vector3(0, 2, 0))
    for (const side of [-1, 1]) { wall(h, side * 4, -side); wall(far, side * 4, -side) }
    try {
      own.isLocal = copy.isLocal = false; copy.zorb.followsRemotePose = true
      h.step(own, 100); own.input.zorb = copy.input.zorb = true
      for (let i = 0; i < 500; i++) {
        h.step(own)
        copy.body.setTranslation(own.body.translation(), true); copy.body.setRotation(own.body.rotation(), true); copy.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        copy.fixedUpdate(FIXED_DT); far.world.step()
      }
      expect(own.zorb.radius).toBeLessThan(own.zorb.target)
      expect(copy.zorb.radius).toBeCloseTo(own.zorb.radius, 1)
    } finally { own.dispose(); copy.dispose(); h.world.free(); far.world.free() }
  })
  it.each([10, 30, 45, 60])('a ball turned along a rock %i degrees off keeps none of the speed its opening lent it (#1176)', degrees => {
    params.set('zorb.morph', 1)
    const a = degrees * Math.PI / 180, n = new Vector3(-Math.cos(a), Math.sin(a), 0)
    const h = harness(0), v = createVehicle(h.game, h.terrain, 'buggy', new Vector3(0, 60, 0))
    const ball = v.zorb as unknown as { openingPush: Vector3; openingBaseSpeed: number }
    try {
      for (const own of [new Vector3(), new Vector3(0, 0, 3)]) {
        v.isLocal = false; v.input.zorb = false; h.step(v, 100); v.input.zorb = true; h.step(v, 5)
        const face = facing(h, v.zorb.centre(new Vector3()).addScaledVector(n, -0.1), n), hits = v.zorb.faceGuardHits
        h.world.step()
        // One growing step, as the opening makes it: the ball's own speed, and 19 m/s lent into the rock.
        ball.openingPush.set(19, 0, 0); ball.openingBaseSpeed = 0
        const p = v.body.translation(), lent = own.clone().add(ball.openingPush)
        v.body.setLinvel(lent, true); v.body.setTranslation(lent.clone().multiplyScalar(FIXED_DT).add(p as Vector3), true)
        v.postPhysics(FIXED_DT)
        expect(v.zorb.faceGuardHits, 'the guard turned it').toBe(hits + 1)
        v.input.zorb = false; v.zorb.releaseOpeningCarry()
        const kept = v.body.linvel()
        expect(Math.hypot(kept.x - own.x, kept.y - own.y, kept.z - own.z)).toBeLessThan(1e-3)
        h.world.removeCollider(face, true)
      }
    } finally { v.dispose(); h.world.free() }
  })
  it('a centre that creeps up to a rock face far out is held off it, and never slips through on the next step (#1176)', () => {
    params.set('zorb.morph', 1)
    // 600 m out the engine's own numbers are 0.06 mm apart: a ray that starts nearer than that to a face does not see it.
    const X = -600
    for (const short of [3e-3, 4e-6]) {
      const h = harness(0), v = createVehicle(h.game, h.terrain, 'buggy', new Vector3(X + 3, 30, 0))
      wall(h, X, 1)
      try {
        v.isLocal = false; h.step(v, 5); v.input.zorb = true; h.step(v, 5)
        const shift = (x: number) => { const c = v.zorb.centre(new Vector3()), p = v.body.translation(); v.body.setTranslation({ x: p.x + x - c.x, y: p.y, z: p.z }, true); v.body.setLinvel({ x: -1, y: 0, z: 2 }, true); v.postPhysics(FIXED_DT); return v.zorb.centre(new Vector3()).x }
        expect(shift(X + short), 'held off the face').toBeGreaterThan(X + 0.015)
        expect(v.body.linvel().x).toBeCloseTo(0, 3); expect(v.body.linvel().z).toBeCloseTo(2, 3)
        expect(shift(X - 0.08), 'and still in front of it after the next step').toBeGreaterThan(X + 0.015)
      } finally { v.dispose(); h.world.free() }
    }
  })
  it.each([['put back when it met the front', 1], ['let through when it met the back', -1]] as const)('a centre thrown through a rock face is %s (#1176)', (_, facing) => {
    params.set('zorb.morph', 1)
    const h = harness(0), v = createVehicle(h.game, h.terrain, 'buggy', new Vector3(0, 30, 0))
    wall(h, -3, facing)
    try {
      v.isLocal = false; h.step(v, 5); v.input.zorb = true; h.step(v, 5)
      const before = v.zorb.centre(new Vector3()), p = v.body.translation()
      expect(before.x, 'it starts on the open side').toBeGreaterThan(-3)
      v.body.setTranslation({ x: p.x - 4, y: p.y, z: p.z + 1 }, true); v.body.setLinvel({ x: -20, y: 0, z: 5 }, true)
      v.postPhysics(FIXED_DT)
      const after = v.zorb.centre(new Vector3()), speed = v.body.linvel()
      if (facing > 0) {
        // Back on its own side, just off the face, with what slides along it kept.
        expect(after.x).toBeGreaterThan(-3); expect(after.x).toBeLessThan(-2.9); expect(after.z).toBeCloseTo(before.z + 1, 2)
        expect(speed.x).toBeCloseTo(0, 4); expect(speed.z).toBeCloseTo(5, 4)
      } else {
        // The back of a face: the ball opened inside the rock, and may leave it.
        expect(after.x).toBeCloseTo(before.x - 4, 4); expect(speed.x).toBeCloseTo(-20, 4)
      }
    } finally { v.dispose(); h.world.free() }
  })
  it('opens on time in a notch 60 degrees steep that is open to the sky (#1176)', () => {
    params.set('zorb.morph', 1)
    const h = harness(9.81, false), a = Math.PI / 3, v = createVehicle(h.game, h.terrain, 'buggy', new Vector3(0, 6, 0))
    h.terrain.heightAt = () => -100
    for (const side of [-1, 1]) h.world.createCollider(RAPIER.ColliderDesc.cuboid(70, .5, 70).setTranslation(side * .5 * Math.sin(a), -.5 * Math.cos(a), 0)
      .setRotation(new Quaternion().setFromAxisAngle(zAxis, side * a)).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    try {
      v.isLocal = false; h.step(v, 150); v.input.zorb = true
      h.step(v, Math.ceil(Number(params.get('zorb.morphTime')!.value) / FIXED_DT) + 5)
      expect(v.zorb.radius).toBeCloseTo(v.zorb.target, 4)
    } finally { v.dispose(); h.world.free() }
  })
})
