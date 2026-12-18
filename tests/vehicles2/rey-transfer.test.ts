import { beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { System } from '../../src/core/Game'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Materialize } from '../../src/vehicles/effects/Materialize'
import { Omega } from '../../src/vehicles/omega/Omega'
import { loadOmegaShape } from '../../src/vehicles/omega/stockBase'
import { glassX } from '../../src/vehicles/omega/stockTrim'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { Rey } from '../../src/vehicles/rey/Rey'
import { canTransfer } from '../../src/vehicles/rey/omegaTransfer'
import { capturePlayerSwap, createVehicleSwapper } from '../../src/vehicles/swap'
import { harness } from './harness'

beforeAll(initPhysics)

async function setup() {
  const { game, terrain, world } = harness()
  const systems = new Set<System>()
  Object.assign(game, {
    add(system: System) { systems.add(system); return system },
    remove(system: System) { systems.delete(system) },
  })
  const rey = new Rey(game, terrain, new T.Vector3(10, .95, 5), .4)
  rey.isLocal = true
  systems.add(rey)
  const slot = new PlayerSlot(rey)
  const swapper = createVehicleSwapper(game, terrain, slot, () => () => {})
  const omega = swapper.swap('omega') as Omega
  const [base] = await loadOmegaShape(0)
  omega.mountSculpted(base)
  swapper.swap('rey')
  const presentation = { wasHeld: false, isHeld: () => false, permitted: () => true }
  const frame = (seconds: number) => {
    for (const system of systems) if (system !== slot.current) system.update?.(seconds, 1)
  }
  const dispose = () => { swapper.dispose(); slot.current.dispose(); world.free() }
  return { game, terrain, world, rey, omega, slot, swapper, presentation, frame, dispose }
}

describe('local Rey / Omega transfer', () => {
  it('reuses one rider and a parked hull in reverse without changing the active swap pose', async () => {
    const { game, world, rey, omega, slot, swapper, presentation, frame, dispose } = await setup()
    try {
      const bones = rey.rig.object.children.slice()
      const pose = capturePlayerSwap(rey, world, true)
      const next = swapper.swap('omega', 0, pose, presentation)
      expect(next).toBe(omega)
      expect(omega.craft.driver.object.visible).toBe(false)
      expect(rey.rig.object.parent).toBe(game.scene)
      expect(rey.body.isEnabled()).toBe(false)
      expect(omega.body.isEnabled()).toBe(true)

      // A held or unlanded truck leaves the original rider waiting on the ground.
      const start = rey.rig.object.position.clone()
      frame(.25)
      expect(rey.rig.object.position).toEqual(start)
      omega.wheelsGrounded = 4
      for (let i = 0; i < 4; i++) frame(.05)
      frame(.49)
      expect(rey.rig.object.position.distanceTo(start)).toBeGreaterThan(.1)
      const sole = omega.object.worldToLocal(rey.rig.leftLeg.ankle.localToWorld(new T.Vector3(0, -.109, -.039)))
      const palm = omega.object.worldToLocal(rey.rig.leftArm.elbow.localToWorld(new T.Vector3(0, -.263, -.003)))
      expect(sole.distanceTo(new T.Vector3(-1.06, -.502, -.346))).toBeLessThan(.025)
      expect(palm.distanceTo(new T.Vector3(-.93, .52, -.48))).toBeLessThan(.035)
      frame(1.5)
      expect(rey.rig.object.parent).toBe(rey.object)
      expect(omega.craft.driver.object.visible).toBe(true)

      const exitPose = capturePlayerSwap(omega, world)
      const authoredPosition = rey.rig.object.position.clone()
      const authoredFacing = rey.rig.object.quaternion.clone()
      let held = true
      swapper.swap('rey', 0, exitPose, { ...presentation, isHeld: () => held })
      expect(slot.current).toBe(rey)
      expect(omega.body.isEnabled()).toBe(false)
      expect(omega.object.parent).toBe(game.scene)
      expect(omega.craft.driver.object.visible).toBe(false)
      expect(rey.rig.object.parent).toBe(game.scene)
      expect(rey.body.linvel()).toEqual(exitPose.linvel)
      expect(rey.body.translation().x).toBe(exitPose.position.x)
      expect(rey.body.translation().z).toBe(exitPose.position.z)

      frame(.50)
      expect(rey.rig.object.parent).toBe(game.scene)
      frame(1.5)
      expect(omega.object.parent).toBeNull()
      expect(omega.craft.driver.object.visible).toBe(true)
      expect(rey.rig.object.parent).toBe(game.scene)
      const landing = rey.rig.object.position.clone()
      const live = rey.object.localToWorld(authoredPosition.clone())
      frame(.50)
      expect(rey.rig.object.position.distanceTo(live)).toBeLessThan(landing.distanceTo(live))
      expect(rey.rig.object.position.distanceTo(live)).toBeGreaterThan(.25)
      frame(.50)
      expect(rey.rig.object.parent).toBe(game.scene)
      expect(rey.rig.object.position.x).toBeCloseTo(live.x)
      expect(rey.rig.object.position.z).toBeCloseTo(live.z)
      held = false
      frame(.35)
      expect(rey.rig.object.parent).toBe(rey.object)
      expect(rey.rig.object.position).toEqual(authoredPosition)
      expect(rey.rig.object.quaternion.equals(authoredFacing)).toBe(true)
      expect(rey.rig.object.children).toEqual(bones)
    } finally { dispose() }
  })

  it('clears the fixed cabin structure throughout entry and exit', async () => {
    const { game, world, rey, omega, swapper, presentation, frame, dispose } = await setup()
    try {
      // Interior cores of the stock header and B-pillar bow in stockTrim.ts and the
      // dash pad in stockHardware.ts. Test solid cores to leave bevels out of the assertion.
      const box = (a: [number, number, number], b: [number, number, number]) =>
        new T.Box3(new T.Vector3(...a), new T.Vector3(...b))
      const header = box([-.70, .903, -.714], [.70, .924, -.658])
      const bow = box([-.70, .939, .236], [.70, .952, .294])
      const dash = box([-.64, .350, -.97], [.64, .402, -.598])
      // Straighten the slanted left B-pillar with the same glass profile used to build it.
      const pillar = box([-.008, .477, .176], [.019, .851, .263])
      const head = rey.rig.object.getObjectByName('rey-sculpt-head')
      const cape = rey.rig.object.getObjectByName('rey-drape')
      if (!(head instanceof T.Mesh) || !(cape instanceof T.Mesh)) throw Error('Expected visible head and cape meshes')
      const body = rey.rig.object.getObjectByName('rey-sculpt-body')
      if (!(body instanceof T.SkinnedMesh)) throw Error('Expected the near skinned body')
      // The sculpt mirrors the two ankle joints in left/right order. The boot
      // surfaces, including the visible cuff rings, have a single ankle weight.
      const ankles = body.skeleton.bones.filter(bone =>
        bone.matrix.elements[13] === rey.rig.rightLeg.ankle.position.y)
      expect(ankles).toHaveLength(2)
      const rightAnkle = body.skeleton.bones.indexOf(ankles[1])
      const skin = body.geometry.getAttribute('skinIndex')
      const bodyIndex = body.geometry.getIndex()!
      const rightBoot: [number, number, number][] = []
      for (let i = 0; i < bodyIndex.count; i += 3) {
        const a = bodyIndex.getX(i), b = bodyIndex.getX(i + 1), c = bodyIndex.getX(i + 2)
        if (skin.getX(a) === rightAnkle && skin.getX(b) === rightAnkle && skin.getX(c) === rightAnkle) {
          rightBoot.push([a, b, c])
        }
      }
      expect(rightBoot.length).toBeGreaterThan(0)

      const ray = new T.Ray()
      const hit = new T.Vector3()
      const pierces = (a: T.Vector3, b: T.Vector3, face: T.Triangle) => {
        ray.origin.copy(a)
        ray.direction.subVectors(b, a).normalize()
        return ray.intersectTriangle(face.a, face.b, face.c, false, hit) !== null
          && a.distanceToSquared(hit) <= a.distanceToSquared(b)
      }
      const edgesPierce = (a: T.Triangle, b: T.Triangle) =>
        pierces(a.a, a.b, b) || pierces(a.b, a.c, b) || pierces(a.c, a.a, b)
      const bootBounds = new T.Box3()
      const capeTriangle = new T.Triangle()
      const bootTriangles = rightBoot.map(() => new T.Triangle())
      const cuffCrossesCape = () => {
        rey.rig.object.updateMatrixWorld(true)
        bootBounds.makeEmpty()
        for (const [i, [a, b, c]] of rightBoot.entries()) {
          const face = bootTriangles[i]
          body.getVertexPosition(a, face.a).applyMatrix4(body.matrixWorld)
          body.getVertexPosition(b, face.b).applyMatrix4(body.matrixWorld)
          body.getVertexPosition(c, face.c).applyMatrix4(body.matrixWorld)
          bootBounds.expandByPoint(face.a).expandByPoint(face.b).expandByPoint(face.c)
        }
        const position = cape.geometry.getAttribute('position')
        const index = cape.geometry.getIndex()!
        for (let i = 0; i < index.count; i += 3) {
          capeTriangle.a.fromBufferAttribute(position, index.getX(i)).applyMatrix4(cape.matrixWorld)
          capeTriangle.b.fromBufferAttribute(position, index.getX(i + 1)).applyMatrix4(cape.matrixWorld)
          capeTriangle.c.fromBufferAttribute(position, index.getX(i + 2)).applyMatrix4(cape.matrixWorld)
          if (bootBounds.intersectsTriangle(capeTriangle)
            && bootTriangles.some(face => edgesPierce(face, capeTriangle) || edgesPierce(capeTriangle, face))) return true
        }
        return false
      }
      const transform = new T.Matrix4()
      const truckInverse = new T.Matrix4()
      const triangle = new T.Triangle()
      const palm = new T.Vector3()
      const sweep = (direction: 'entry' | 'exit') => {
        for (let i = 0; i < 90; i++) {
          frame(FIXED_DT)
          expect(rey.rig.object.parent).toBe(game.scene)
          const elapsed = (i + 1) * FIXED_DT
          const climbTime = direction === 'entry' ? elapsed : 1.85 - elapsed
          if (climbTime >= .96 && climbTime <= 1.10) {
            expect(cuffCrossesCape(), `${direction} step ${i + 1}: right boot crosses cape`).toBe(false)
          }
          omega.object.updateWorldMatrix(true, false)
          truckInverse.copy(omega.object.matrixWorld).invert()
          for (const mesh of [head, cape]) {
            mesh.updateWorldMatrix(true, false)
            transform.multiplyMatrices(truckInverse, mesh.matrixWorld)
            const vertices = mesh.geometry.getAttribute('position')
            const index = mesh.geometry.getIndex()!
            let structure: string | undefined
            for (let j = 0; j < index.count && !structure; j += 3) {
              triangle.a.fromBufferAttribute(vertices, index.getX(j)).applyMatrix4(transform)
              triangle.b.fromBufferAttribute(vertices, index.getX(j + 1)).applyMatrix4(transform)
              triangle.c.fromBufferAttribute(vertices, index.getX(j + 2)).applyMatrix4(transform)
              if (header.intersectsTriangle(triangle)) structure = 'windshield header'
              else if (bow.intersectsTriangle(triangle)) structure = 'B-pillar bow'
              else if (dash.intersectsTriangle(triangle)) structure = 'dash'
              triangle.a.x += glassX(triangle.a.y)
              triangle.b.x += glassX(triangle.b.y)
              triangle.c.x += glassX(triangle.c.y)
              if (pillar.intersectsTriangle(triangle)) structure = 'left B-pillar'
            }
            expect(structure, `${direction} step ${i + 1}: ${mesh.name}`).toBeUndefined()
          }
          for (const { elbow } of [rey.rig.leftArm, rey.rig.rightArm]) {
            elbow.localToWorld(palm.set(0, -.263, -.003)).applyMatrix4(truckInverse)
            expect(dash.distanceToPoint(palm), `${direction} step ${i + 1}: palm near dash`).toBeGreaterThan(.025)
          }
        }
      }

      swapper.swap('omega', 0, capturePlayerSwap(rey, world, true), presentation)
      omega.wheelsGrounded = 4
      for (let i = 0; i < 4; i++) frame(.05)
      sweep('entry')
      frame(.1)
      expect(omega.craft.driver.object.visible).toBe(true)

      swapper.swap('rey', 0, capturePlayerSwap(omega, world), presentation)
      sweep('exit')
    } finally { dispose() }
  })

  it('returns directly to the regular swap when moving, remote, held, or in liquid', async () => {
    const { terrain, world, rey, dispose } = await setup()
    try {
      const pose = capturePlayerSwap(rey, world, true)
      expect(canTransfer(pose, rey, terrain, false)).toBe(true)
      expect(canTransfer({ ...pose, linvel: { x: 1, y: 0, z: 0 } }, rey, terrain, false)).toBe(false)
      expect(canTransfer(pose, rey, terrain, true)).toBe(false)
      rey.input.brakes = true
      expect(canTransfer(pose, rey, terrain, false)).toBe(false)
      rey.input.brakes = false
      expect(canTransfer(pose, rey, { heightAt: () => 0, liquidHeightAt: () => 2 }, false)).toBe(false)
      rey.isLocal = false
      expect(canTransfer(pose, rey, terrain, false)).toBe(false)
    } finally { dispose() }
  })

  it('waits through a resting arrival rebound and then completes the climb', async () => {
    const { game, terrain, world, rey, omega, swapper, presentation, frame, dispose } = await setup()
    const materialize = new Materialize(game, terrain)
    try {
      rey.wheelsGrounded = 2
      const pose = capturePlayerSwap(rey, world)
      swapper.swap('omega', 0, pose, { ...presentation, isHeld: v => materialize.isHeld(v) })
      void materialize.begin(omega, { swap: 'resting', holdSeconds: 2 * FIXED_DT, hover: 1.5 })
      const start = rey.rig.object.position.clone()
      frame(FIXED_DT)
      expect(materialize.isHeld(omega)).toBe(true)
      materialize.fixedUpdate(FIXED_DT)
      materialize.fixedUpdate(FIXED_DT)
      expect(materialize.isHeld(omega)).toBe(false)

      const q = omega.object.quaternion.clone()
      const p = omega.object.position.clone()
      const landingFrame = (height: number, velocity: number, contacts: number) => {
        omega.snapPose(p.setY(height), q)
        omega.update(FIXED_DT, 1)
        omega.body.setLinvel({ x: 0, y: velocity, z: 0 }, true)
        omega.wheelsGrounded = contacts
        frame(FIXED_DT)
        expect(rey.rig.object.parent).toBe(game.scene)
        expect(omega.craft.driver.object.visible).toBe(false)
      }

      // Browser trace: the same X/Z through the fall from 2.51 m to .93 m above ground.
      // Replay an apex with wheel contact, then renewed vertical motion before settling.
      landingFrame(1.8, -6 / 3.6, 0)
      landingFrame(.93, .04, 4)
      landingFrame(.95, .65, 4)
      expect(rey.rig.object.position).toEqual(start)
      for (let i = 0; i < Math.ceil(.3 / FIXED_DT); i++) landingFrame(1, 0, 4)

      frame(.49)
      expect(rey.rig.object.position.distanceTo(start)).toBeGreaterThan(.1)
      frame(1.5)
      expect(rey.rig.object.parent).toBe(rey.object)
      expect(omega.craft.driver.object.visible).toBe(true)
    } finally { materialize.dispose(); dispose() }
  })

  it('cancels on drive input during the hold without controlling the arrival physics', async () => {
    const { game, terrain, world, rey, omega, swapper, presentation, frame, dispose } = await setup()
    const materialize = new Materialize(game, terrain)
    try {
      const pose = capturePlayerSwap(rey, world, true)
      swapper.swap('omega', 0, pose, { ...presentation, isHeld: v => materialize.isHeld(v) })
      void materialize.begin(omega, { swap: 'resting' })
      expect(materialize.isHeld(omega)).toBe(true)
      const restingOnGround = rey.rig.object.position.clone()
      omega.update(.25, 1)
      frame(.25)
      expect(rey.rig.object.position).toEqual(restingOnGround)
      expect(rey.rig.object.parent).toBe(game.scene)
      expect(omega.craft.driver.object.visible).toBe(false)
      omega.input.y = 1
      frame(FIXED_DT)
      expect(rey.rig.object.parent).toBe(rey.object)
      expect(omega.craft.driver.object.visible).toBe(true)
      expect(materialize.isHeld(omega)).toBe(true)
      materialize.cancel(omega)
      swapper.swap('rey', 0, undefined, { ...presentation, wasHeld: true })
      expect(rey.rig.object.parent).toBe(rey.object)
      expect(omega.object.parent).toBeNull()
      expect(omega.craft.driver.object.visible).toBe(true)
    } finally { materialize.dispose(); dispose() }
  })
})
