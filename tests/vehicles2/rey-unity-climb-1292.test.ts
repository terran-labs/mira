import * as T from 'three/webgpu'
import { beforeAll, describe, expect, it } from 'vitest'
import { defaultForChannel, params } from '../../shared/params'
import type { System } from '../../src/core/Game'
import { FIXED_DT, initPhysics, markTerrainFloor, RAPIER } from '../../src/core/physics'
import { ReyDriver } from '../../src/vehicles/drivers/ReyDriver'
import { Materialize } from '../../src/vehicles/effects/Materialize'
import { Omega } from '../../src/vehicles/omega/Omega'
import { OmegaBody, OMEGA_WHEEL } from '../../src/vehicles/omega/omegaBody'
import { STEERING_AXIS } from '../../src/vehicles/omega/omegaGlb'
import { loadOmegaShape } from '../../src/vehicles/omega/stockBase'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { Rey } from '../../src/vehicles/rey/Rey'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'
import { boardingPosition, OMEGA_TRANSFER_SECONDS } from '../../src/vehicles/rey/omegaTransfer'
import { reyBootSize } from '../../src/vehicles/rey/params'
import { DEFAULT_SKIN } from '../../shared/protocol'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { AstraFloraPhysics } from '../../src/world/terrain/astraFloraPhysics'
import { grow as ice } from '../../src/world/terrain/glacialFlora/glacialSpecies'
import { grow as mire } from '../../src/world/terrain/mireFlora/flora'
import { plantedSolidWithin } from '../../src/world/terrain/plantedSolids'
import { hullOf } from '../../src/world/terrain/seaShaft'
import { timberOf, timberSite } from '../../src/world/terrain/timber'
import { grow as tropic } from '../../src/world/terrain/tropicFlora/tropicSpecies'
import { capturePlayerSwap, createVehicleSwapper, swapPlacement } from '../../src/vehicles/swap'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { centreline, FLOOR_LIFT, floorAt, rockField, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { applyRealHoleOpenings, supportBelowAt } from '../../src/world/terrain/caves/realHoles'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { harness } from './harness'

beforeAll(initPhysics)

function mesh(rig: ReyRig, name: string): T.Mesh {
  const part = rig.object.getObjectByName(name)
  if (!(part instanceof T.Mesh)) throw Error(name)
  return part
}

/** The oversized right cuff used to cross the swept tail at the sill (#862).
 * Test the animated surfaces, including both directions of edge penetration. */
function checkTail(rig: ReyRig, omega: Omega) {
  const body = mesh(rig, 'rey-sculpt-body') as T.SkinnedMesh
  const drape = mesh(rig, 'rey-drape').geometry
  const skin = body.geometry.attributes.skinIndex
  const index = body.geometry.index!, cloth = drape.index!
  const ankle = body.skeleton.bones.filter(b => b.matrix.elements[13] === rig.rightLeg.ankle.position.y)[1]
  const bone = body.skeleton.bones.indexOf(ankle)
  const boot: { face: T.Triangle; i: number }[] = []
  for (let i = 0; i < body.geometry.drawRange.count; i += 3) {
    if ([0, 1, 2].every(k => skin.getX(index.getX(i + k)) === bone)) boot.push({ face: new T.Triangle(), i })
  }
  expect(boot.length).toBeGreaterThan(0)
  const ray = new T.Ray(), hit = new T.Vector3(), tail = new T.Triangle(), box = new T.Box3()
  const first = cloth.getX(cloth.count - 3)
  // Test the full sweep across the blue panel below the window, including
  // the narrow tip that can poke through after the hips have passed inside.
  const door = new T.Box3(new T.Vector3(-1.02, -.42, -.8), new T.Vector3(-.835, .479, .12))
  // The rear door stays in the truck frame.
  const rear = new T.Box3(new T.Vector3(-.96, -.38, .20), new T.Vector3(-.84, .44, .8))
  const toCabin = new T.Matrix4()
  function cut(p: T.Vector3, q: T.Vector3, f: T.Triangle) {
    ray.origin.copy(p)
    ray.direction.subVectors(q, p).normalize()
    return ray.intersectTriangle(f.a, f.b, f.c, false, hit) && p.distanceToSquared(hit) <= p.distanceToSquared(q)
  }
  const pierces = (a: T.Triangle, b: T.Triangle) => cut(a.a, a.b, b) || cut(a.b, a.c, b) || cut(a.c, a.a, b)
  return () => {
    rig.object.updateMatrixWorld(true)
    omega.object.updateWorldMatrix(true, false)
    toCabin.copy(omega.object.matrixWorld).invert().multiply(rig.object.matrixWorld)
    const toDoor = omega.craft.driverDoorMatrix!.clone().invert()
    box.makeEmpty()
    for (const { face, i } of boot) {
      body.getVertexPosition(index.getX(i), face.a)
      body.getVertexPosition(index.getX(i + 1), face.b)
      body.getVertexPosition(index.getX(i + 2), face.c)
      box.expandByPoint(face.a).expandByPoint(face.b).expandByPoint(face.c)
    }
    for (let i = 0; i < cloth.count; i += 3) {
      if (cloth.getX(i) < first) continue
      tail.a.fromBufferAttribute(drape.attributes.position, cloth.getX(i))
      tail.b.fromBufferAttribute(drape.attributes.position, cloth.getX(i + 1))
      tail.c.fromBufferAttribute(drape.attributes.position, cloth.getX(i + 2))
      if (box.intersectsTriangle(tail) && boot.some(({ face }) => pierces(face, tail) || pierces(tail, face))) {
        throw Error('Right boot intersects tail at ' + hit.toArray())
      }
      tail.a.applyMatrix4(toCabin)
      tail.b.applyMatrix4(toCabin)
      tail.c.applyMatrix4(toCabin)
      if (rear.intersectsTriangle(tail)) throw Error('Tail through rear door at ' + tail.a.toArray() +
        ', hips at ' + hit.setFromMatrixPosition(toCabin).toArray())
      tail.a.applyMatrix4(toDoor)
      tail.b.applyMatrix4(toDoor)
      tail.c.applyMatrix4(toDoor)
      if (door.intersectsTriangle(tail)) throw Error('Tail through door at ' + tail.a.toArray() +
        ', hips at ' + hit.setFromMatrixPosition(toCabin).toArray())
    }
  }
}

async function fixture(config = 0) {
  const { game, world, terrain } = harness()
  const systems = new Set<System>()
  Object.assign(game, {
    add(s: System) { systems.add(s); return s },
    remove(s: System) { systems.delete(s) },
  })
  // Construct directly so the lab-only Tracks build isn't normalized to Standard.
  const omega = new Omega(game, terrain, new T.Vector3(4, 1, 8), .37, config)
  omega.isLocal = true
  const slot = new PlayerSlot(omega)
  const swapper = createVehicleSwapper(game, terrain, slot, () => () => {})
  const [base, delta] = await loadOmegaShape(config)
  omega.mountSculpted(base, undefined, delta)
  const rey = swapper.swap('rey') as Rey
  const materialize = new Materialize(game, terrain)
  const presentation = { wasHeld: false, materialize, isHeld: v => materialize.isHeld(v), permitted: () => true } satisfies
    NonNullable<Parameters<typeof swapper.swap>[3]>
  const frame = () => {
    for (const s of systems) if (s !== slot.current) s.update?.(FIXED_DT, 1)
  }
  const enter = () => {
    rey.wheelsGrounded = 2
    swapper.swap('omega', config, capturePlayerSwap(rey, world, true), presentation)
  }
  const land = () => {
    for (let i = 0; i < 500 && materialize.isHeld(omega); i++) materialize.fixedUpdate(FIXED_DT)
    expect(materialize.isHeld(omega)).toBe(false)
    const q = omega.object.quaternion.clone()
    omega.snapPose(omega.object.position.clone().setY(1), q)
    omega.update(FIXED_DT, 1)
    omega.wheelsGrounded = 4
  }
  const exit = () => swapper.swap('rey', 0, capturePlayerSwap(omega, world, true), presentation)
  const dispose = () => { swapper.dispose(); materialize.dispose(); slot.current.dispose(); world.free() }
  return { rey, omega, game, terrain, frame, materialize, enter, exit, land, dispose, swapper }
}

describe('Rey and Omega on stacked ground', () => {
  it('swaps in place below a hill in both directions and still climbs on its surface', async () => {
    const { rey, omega, terrain, enter, land, exit, materialize, dispose } = await fixture()
    try {
      terrain.heightAt = () => 30
      terrain.meetClear = () => { throw Error('The tree on the hill cannot block the cave') }
      terrain.supportBelow = (_x, y) => y < 25 ? 0 : 30
      const { x, z } = rey.body.translation()
      enter()
      expect(omega.boarding).toBe(false)
      expect(omega.body.translation()).toMatchObject({ x, z })
      expect(omega.body.translation().y).toBeLessThan(3)
      land()
      exit()
      expect(rey.body.translation()).toMatchObject({ x, z })
      expect(rey.body.translation().y).toBeLessThan(3)
      expect(rey.rig.object.parent).toBe(rey.object)
      materialize.cancel(rey)
      terrain.meetClear = () => true
      rey.snapPose(new T.Vector3(x, 30 + rey.restHeight(), z), new T.Quaternion())
      enter()
      expect(omega.boarding).toBe(true)
    } finally { dispose() }
  })

  it.each([['ice', 526290], ['volcanic', 982014], ['alpine', 373048]] as const)(
    'keeps both directions below deep roofs on public %s %i', (planet, seed) => {
      const data = generateTerrain(seed, settingsForRecipe(planetById(planet)!))
      sealSeam(data)
      applyRealHoleOpenings(data)
      const sampler = new HeightSampler(data)
      const heightAt = (x: number, z: number) => sampler.heightAt(x, z)
      const supportBelow = (x: number, y: number, z: number) => supportBelowAt(data, x, y, z, heightAt(x, z)).y
      const terrain = { heightAt, supportBelow }
      const still = new T.Vector3()
      const up = new T.Vector3(0, 1, 0)
      let poses = 0
      for (const cave of data.caverns ?? []) {
        for (let i = 1; i < 20; i++) {
          const s = cave.length * i / 20
          const floor = floorAt(cave, s) + FLOOR_LIFT
          for (const side of [-.4, 0, .4]) {
            const t = centreline(cave, s) + side * cave.tunnelHalf
            const { x, z } = toWorld(cave, s, t, { x: 0, z: 0 })
            const hill = heightAt(x, z)
            if (hill - floor < 4) continue
            // Require open space at boot, body and head height along the curved bore.
            if ([.3, 1, 1.7].some(h => rockField(cave, s, t, floor + h,
              Math.max(hill, floor + h + 6), { value: 0, skin: 0 }).value > -.2)) continue
            for (let k = 0; k < 8; k++) {
              const rotation = new T.Quaternion().setFromAxisAngle(up, k * Math.PI / 4)
              const pose = { position: { x, y: floor + 1, z }, rotation, linvel: still, angvel: still, atRest: true }
              for (const entering of [true, false]) {
                const mark = boardingPosition(pose, rotation, entering, entering ? .95 : 1, terrain)
                const place = swapPlacement(pose, entering ? 'omega' : 'rey', terrain)
                if (mark || !(place.position.y < hill)) throw Error(JSON.stringify({ pose, entering, floor, hill, mark, place }))
              }
              poses++
            }
          }
        }
      }
      expect(poses).toBeGreaterThan(0)
    },
  )
})

describe('Rey in the cabin and on foot', () => {
  it('keeps the climb on an open bank and stays in place if a tree blocks the exit', async () => {
    const { rey, omega, terrain, game, enter, land, exit, dispose } = await fixture()
    try {
      const { x, z } = rey.body.translation()
      const angle = 8 * Math.PI / 180
      terrain.heightAt = (_, at) => (at - z) * Math.tan(angle)
      markTerrainFloor(game.world.createCollider(RAPIER.ColliderDesc.cuboid(20, .5, 20)
        .setRotation(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), -angle))
        .setTranslation(x, -.5 / Math.cos(angle), z)))
      game.world.step()
      rey.snapPose(new T.Vector3(x, rey.restHeight(), z), new T.Quaternion())
      rey.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
      enter()
      expect(omega.boarding).toBe(true)
      land()
      const truck = omega.body.translation()
      terrain.meetClear = () => false
      exit()
      expect(rey.body.translation()).toMatchObject({ x: truck.x, z: truck.z })
      expect(rey.rig.object.parent).toBe(rey.object)
    } finally { dispose() }
  })

  it.each(['fig', 'Crown', 'bristlecone'])('keeps the arriving truck clear of a %s beside Rey', async kind => {
    const { rey, omega, terrain, game, enter, dispose } = await fixture()
    const grove = new AstraFloraPhysics(game.world, 1024)
    try {
      const wood = kind === 'fig' ? timberOf(tropic, 1, 803)
        : kind === 'Crown' ? timberOf(mire, 'crown') : timberOf(ice, 'bristlecone')
      const start = new T.Vector3().copy(rey.body.translation())
      const facing = new T.Quaternion().copy(rey.body.rotation())
      const tree = (side: number) => {
        const site = timberSite({ x: 0, y: 0, z: 0, yaw: 0 }, wood, 1)
        const p = new T.Vector3(side * (site.radius + .9), 0, 0).applyQuaternion(facing).add(start)
        return { ...site, x: p.x, z: p.z }
      }
      const trees = kind === 'bristlecone' ? [tree(1), tree(-1)] : [tree(1)]
      grove.setSites(1024, trees, [])
      terrain.meetClear = (x, z, r) => !plantedSolidWithin(x, z, r)
      enter()
      const position = new T.Vector3().copy(omega.body.translation())
      const turn = new T.Quaternion().copy(omega.body.rotation())
      const { halfLength, halfWidth } = hullOf(omega.body)
      for (const t of trees) {
        const local = new T.Vector3(t.x, position.y, t.z).sub(position).applyQuaternion(turn.clone().invert())
        expect(Math.hypot(Math.max(0, Math.abs(local.x) - halfWidth),
          Math.max(0, Math.abs(local.z) - halfLength))).toBeGreaterThan(t.radius)
      }
      const step = start.sub(position).applyQuaternion(turn.invert())
      if (trees.length === 1) {
        expect(omega.boarding).toBe(true)
        expect(step.x).toBeLessThan(-halfWidth)
        expect(Math.abs(step.z)).toBeLessThan(halfLength)
      } else {
        expect(Math.abs(step.z)).toBeGreaterThan(halfLength / 2)
        expect(omega.boarding).toBe(false)
      }
    } finally { grove.dispose(); dispose() }
  })

  it('keeps Rey on foot when no nearby space fits the truck', async () => {
    const { rey, omega, terrain, enter, dispose } = await fixture()
    try {
      terrain.meetClear = () => false
      const start = rey.body.translation()
      enter()
      expect(rey.body.isEnabled()).toBe(true)
      expect(rey.body.translation()).toEqual(start)
      expect(omega.body.isEnabled()).toBe(false)
    } finally { dispose() }
  })

  it('also replaces the loading driver if the detailed shell fails to mount', () => {
    const body = new OmegaBody()
    try {
      const proxy = body.driver.object
      body.mountDriver()
      expect(proxy.parent).toBeNull()
      expect(body.driver).toBeInstanceOf(ReyDriver)
      body.setLevel(1)
      expect(body.driver.object.visible).toBe(false)
      body.setLevel(0)
      expect(body.driver.object.visible).toBe(true)
    } finally { body.dispose() }
  })

  it.each([0, 1, 2, 3])('uses the playable head, suit and limb lengths in Omega build %i', async config => {
    const { rey, omega, dispose } = await fixture(config)
    try {
      expect(omega.config).toBe(config)
      const driver = omega.craft.driver
      if (!(driver instanceof ReyDriver)) throw Error('Missing playable driver')
      expect(driver.rig).toBeInstanceOf(ReyRig)
      // Match the hand pose before comparing the actual vertex buffers.
      rey.rig.syncPose(0, 0, 0, 0, 1)
      for (const name of ['rey-sculpt-body', 'rey-sculpt-head']) {
        const a = mesh(rey.rig, name), b = mesh(driver.rig, name)
        expect(b.geometry.attributes.position.array).toEqual(a.geometry.attributes.position.array)
        expect(b.geometry.attributes.surfaceId.array).toEqual(a.geometry.attributes.surfaceId.array)
        expect(mergedSurfaces.get(b.material as T.Material)?.map(m => m.color.getHex()))
          .toEqual(mergedSurfaces.get(a.material as T.Material)?.map(m => m.color.getHex()))
      }
      for (const key of ['head', 'pelvis', 'torso'] as const) expect(driver.rig[key].position).toEqual(rey.rig[key].position)
      expect(driver.rig.leftLeg.ankle.position).toEqual(rey.rig.leftLeg.ankle.position)
      expect(driver.rig.leftArm.elbow.position).toEqual(rey.rig.leftArm.elbow.position)
      for (const turn of [1, -1, NaN]) {
        for (let i = 0; i < 10; i++) driver.update(turn, 0, .05)
        const centre = new T.Vector3(...OMEGA_WHEEL)
        for (const side of [-1, 1]) {
          const arm = side < 0 ? driver.rig.leftArm : driver.rig.rightArm
          const palm = omega.object.worldToLocal(arm.elbow.localToWorld(new T.Vector3(0, -.263, 0)))
          const grip = new T.Vector3(side * .17, 0, 0).applyAxisAngle(STEERING_AXIS, driver.pose.wheel).add(centre)
          expect(palm.distanceTo(grip)).toBeLessThan(.02)
          const leg = side < 0 ? driver.rig.leftLeg : driver.rig.rightLeg
          const foot = omega.object.worldToLocal(leg.ankle.localToWorld(new T.Vector3(0, -.109, -.039)))
          expect(foot.y).toBeCloseTo(-.49, 2)
        }
        const head = mesh(driver.rig, 'rey-sculpt-head')
        head.updateWorldMatrix(true, false)
        const bounds = head.geometry.boundingBox!.clone().applyMatrix4(
          omega.object.matrixWorld.clone().invert().multiply(head.matrixWorld))
        expect(bounds.max.y).toBeLessThan(.90)
        expect(bounds.min.x).toBeGreaterThan(-.86)
      }
    } finally { dispose() }
  })

  it('recesses the pupil behind the brow and covers it with skin through a blink', () => {
    const rig = new ReyRig()
    try {
      const head = mesh(rig, 'rey-sculpt-head')
      const { position, normal, surfaceId } = head.geometry.attributes
      const palette = mergedSurfaces.get(head.material as T.Material)!
      const skin = palette.findIndex(m => m.color.getHex() === new T.Color(DEFAULT_SKIN).getHex())
      const pupil = palette.findIndex(m => m.color.getHex() === 0x110906)
      for (const side of [-1, 1]) {
        const forward = new T.Vector3(0, 0, -1).applyEuler(new T.Euler(.34, -side * .46, 0, 'YXZ'))
        const centre = new T.Vector3(side * .084, .262, -.098)
        let brow = -Infinity, iris = -Infinity
        for (let i = 0; i < position.count; i++) {
          const v = new T.Vector3().fromBufferAttribute(position, i).sub(centre)
          if (v.length() > .065) continue
          if (surfaceId.getX(i) === skin && v.y > .03) brow = Math.max(brow, v.dot(forward))
          if (surfaceId.getX(i) === pupil) iris = Math.max(iris, v.dot(forward))
        }
        expect(Number.isFinite(iris) && brow > iris).toBe(true)
      }
      rig.object.updateMatrixWorld(true)
      const ray = new T.Raycaster(rig.head.localToWorld(new T.Vector3(.084, .262, -.4)), new T.Vector3(0, 0, 1))
      const hit = () => surfaceId.getX(ray.intersectObject(head, false)[0].face!.a)
      const open = hit()
      expect(open).not.toBe(skin)
      let covered = false
      for (let i = 0; i < 250; i++) {
        rig.syncPose(FIXED_DT)
        if (hit() === skin) covered = true
      }
      expect(covered).toBe(true)
      expect(hit()).toBe(open)
      expect(position.array.every(Number.isFinite) && normal.array.every(Number.isFinite)).toBe(true)
      for (const { def } of params.all().filter(p => p.def.id.startsWith('rey.'))) {
        expect(defaultForChannel(def, 'production')).toBe(defaultForChannel(def, 'beta'))
      }
    } finally { rig.dispose() }
  })

  it.each([1, reyBootSize.def.max!])('waits for the scan, clears the door and keeps a solid truck until both boots land at size %s', async size => {
    const { rey, omega, game, frame, enter, land, exit, materialize, dispose } = await fixture()
    const original = reyBootSize.value
    try {
      params.set(reyBootSize.def.id, size)
      enter()
      const mark = rey.rig.object.position.clone()
      for (let i = 0; i < 20; i++) frame()
      expect(materialize.isHeld(omega)).toBe(true)
      expect(rey.rig.object.position).toEqual(mark)
      expect(omega.craft.driver.object.visible).toBe(false)
      land()
      game.input.state.y = 1
      omega.fixedUpdate(FIXED_DT)
      expect(omega.input.y).toBe(0)
      expect(game.input.state.y).toBe(1)
      game.input.state.y = 0
      const tail = checkTail(rey.rig, omega)
      const knee = new T.Vector3()
      const clearance = () => {
        tail()
        // Compare against the moving door, including its outward travel.
        for (const leg of [rey.rig.leftLeg, rey.rig.rightLeg]) {
          omega.object.worldToLocal(leg.knee.getWorldPosition(knee)).applyMatrix4(omega.craft.driverDoorMatrix!.clone().invert())
          if (knee.z > -1 && knee.z < .2 && knee.y < .52 && knee.y > -.38 && knee.x > -1.08 && knee.x < -.82) {
            throw Error('Knee through door at ' + knee.toArray() + ', hips at ' +
              omega.object.worldToLocal(rey.rig.object.position.clone()).toArray())
          }
        }
      }
      let climbed = false
      for (let i = 0; i < 180 && omega.boarding; i++) {
        frame()
        if (omega.boarding) clearance()
        if (rey.rig.object.position.distanceTo(mark) > .1 && omega.boarding) climbed = true
      }
      expect(climbed && !omega.boarding && omega.craft.driver.object.visible).toBe(true)
      exit()
      expect(omega.object.parent).toBe(game.scene)
      expect(omega.body.isEnabled()).toBe(false)
      expect(rey.parkedSupport?.length).toBeGreaterThan(0)
      expect(materialize.isMaterializing(rey)).toBe(false)
      expect(materialize.isMaterializing(omega)).toBe(false)
      const exitSteps = Math.ceil(OMEGA_TRANSFER_SECONDS / FIXED_DT)
      for (let i = 0; i < exitSteps; i++) {
        frame()
        if (i < exitSteps - 1) clearance()
      }
      // Parked Omega remains physically in-world with closed door, empty cab, and zero dematerialization beam (#1613).
      expect(materialize.isMaterializing(omega)).toBe(false)
      for (const leg of [rey.rig.leftLeg, rey.rig.rightLeg]) {
        const sole = leg.ankle.localToWorld(new T.Vector3(0, -.109, -.039))
        expect(Math.abs(sole.y)).toBeLessThan(.025)
        expect(omega.object.worldToLocal(sole).x).toBeLessThan(-1.1)
      }
      for (let i = 0; i < 60; i++) frame()
      expect(rey.rig.object.parent).toBe(rey.object)
      expect(omega.object.parent).toBe(game.scene)
      expect(omega.craft.driverDoorMatrix!.equals(new T.Matrix4())).toBe(true)
      expect(omega.craft.driver.object.visible).toBe(false)
      expect(rey.parkedSupport?.length).toBeGreaterThan(0)
    } finally { params.set(reyBootSize.def.id, original); dispose() }
  })

  it.each([0, 1, 2, 3])('lets the suspension settle and finishes the climb before driving build %i', async config => {
    const { omega, rey, game, frame, enter, materialize, dispose } = await fixture(config)
    try {
      enter()
      expect(omega.boarding).toBe(true)
      const start = rey.rig.object.position.clone()
      game.input.state.y = 1
      let crossedSill = false
      // Run a real drop. A bounce must neither start the climb in the air
      // nor cancel it and send a held throttle straight to an empty seat.
      for (let i = 0; i < 500 && omega.boarding; i++) {
        materialize.fixedUpdate(FIXED_DT)
        omega.fixedUpdate(FIXED_DT)
        game.world.step()
        omega.postPhysics(FIXED_DT)
        omega.update(FIXED_DT, 1)
        frame()
        expect(omega.input.y).toBe(0)
        if (materialize.isHeld(omega)) expect(rey.rig.object.position).toEqual(start)
        if (omega.boarding && !materialize.isHeld(omega)) {
          const hips = omega.object.worldToLocal(rey.rig.object.position.clone())
          if (hips.x > -1 && hips.x < -.8) {
            expect(omega.wheelsGrounded).toBeGreaterThan(0)
            expect(omega.craft.driverDoorMatrix!.elements[8]).toBeLessThan(-.8)
            expect(hips.y).toBeLessThan(.05)
            expect(hips.z).toBeGreaterThan(-.65)
            expect(hips.z).toBeLessThan(.1)
            crossedSill = true
          }
        }
      }
      expect(crossedSill, JSON.stringify({
        start, p: omega.body.translation(), v: omega.body.linvel(), w: omega.body.angvel(),
        up: omega.body.rotation(), grounded: omega.wheelsGrounded, held: materialize.isHeld(omega),
      })).toBe(true)
      expect(omega.boarding).toBe(false)
      expect(omega.craft.driver.object.visible).toBe(true)
      omega.fixedUpdate(FIXED_DT)
      expect(omega.input.y).toBeGreaterThan(0)
    } finally { dispose() }
  })

  it('unwinds the rider and solid hull on a second switch during exit', async () => {
    const { rey, omega, game, frame, enter, land, exit, materialize, dispose, swapper } = await fixture()
    try {
      enter()
      land()
      for (let i = 0; i < 32; i++) frame()
      swapper.swap('rey')
      expect(omega.boarding).toBe(false)
      expect(rey.rig.object.parent).toBe(rey.object)
      swapper.swap('omega')
      exit()
      for (let i = 0; i < 40; i++) frame()
      expect(omega.object.parent).toBe(game.scene)
      expect(rey.parkedSupport?.length).toBeGreaterThan(0)
      swapper.swap('omega')
      expect(materialize.isMaterializing(omega)).toBe(false)
      expect(omega.object.parent).toBe(game.scene)
      expect(omega.body.isDynamic() && omega.body.isEnabled()).toBe(true)
      expect(omega.craft.driver.object.visible).toBe(true)
      expect(rey.parkedSupport).toBeUndefined()
    } finally { dispose() }
  })
})
