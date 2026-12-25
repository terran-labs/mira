import { beforeAll, describe, expect, it, onTestFinished } from 'vitest'
import * as T from 'three/webgpu'
import type { System } from '../../src/core/Game'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { Materialize } from '../../src/vehicles/effects/Materialize'
import { Omega } from '../../src/vehicles/omega/Omega'
import { loadOmegaShape } from '../../src/vehicles/omega/stockBase'
import { glassX } from '../../src/vehicles/omega/stockTrim'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { Rey } from '../../src/vehicles/rey/Rey'
import { canTransfer } from '../../src/vehicles/rey/omegaTransfer'
import { capturePlayerSwap, createVehicleSwapper } from '../../src/vehicles/swap'
import { harness } from './harness'
import { params } from '../../shared/params'
import { reyBootSize } from '../../src/vehicles/rey/params'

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
  it.each(['slope', 'slab', 'shallows', 'rim', 'hop'] as const)(
    'keeps the first dismount plant through the second contact and the walk on %s', async site => {
      const { game, terrain, world, rey, omega, swapper, presentation, frame, dispose } = await setup()
      try {
        // The height field stays flat. Only the real ground probe can see this slab.
        const angle = site === 'slope' ? .08 : 0
        const height = site === 'shallows' ? 0 : site === 'rim' ? 1.6 : .55
        const floor = (x: number) => height + (x - 10) * Math.tan(angle)
        if (height) {
          const extent = site === 'rim' ? 1.5 : 5
          world.createCollider(RAPIER.ColliderDesc.cuboid(extent, .1, 5)
            .setTranslation(10, height - .1 / Math.cos(angle), 5)
            .setRotation(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 0, 1), angle))
            .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
          world.step()
        } else terrain.liquidHeightAt = () => .12
        swapper.swap('omega')
        const position = new T.Vector3(10, height + (site === 'hop' ? 1.49 : .95), 5)
        omega.snapPose(position, new T.Quaternion())
        omega.object.position.copy(position)
        omega.object.quaternion.identity()
        omega.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        omega.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
        omega.wheelsGrounded = 4
        const start = rey.footfalls
        swapper.swap('rey', 0, capturePlayerSwap(omega, world), presentation)
        expect(rey.rig.object.parent).toBe(game.scene)
        const planted = new Map<number, T.Vector3>()
        const normal = new T.Vector3(-Math.sin(angle), Math.cos(angle), 0)
        const body = rey.body.translation()
        let pushedOff = false, after = 0
        for (let i = 0; i < 220 && after < 2; i++) {
          frame(1 / 60)
          const legs = [rey.rig.rightLeg, rey.rig.leftLeg]
          const soles = legs.map(leg => leg.ankle.localToWorld(new T.Vector3(0, -.109, -.039)))
          if (soles.every(p => p.x < 8.89 && p.y > floor(p.x) + .08)) pushedOff = true
          for (const [j, p] of soles.entries()) {
            if (Math.abs(p.y - floor(p.x)) < .0001 && !planted.has(j)) {
              if (site === 'rim') expect(p.x).toBeGreaterThan(8.5)
              planted.set(j, p)
            }
            if (!planted.has(j)) continue
            const q = legs[j].ankle.getWorldQuaternion(new T.Quaternion())
            expect(p.distanceTo(planted.get(j)!)).toBeLessThan(.0001)
            expect(new T.Vector3(0, 1, 0).applyQuaternion(q).distanceTo(normal)).toBeLessThan(.001)
            const hips = rey.rig.pelvis.getWorldQuaternion(new T.Quaternion())
            expect(new T.Vector3(0, 0, -1).applyQuaternion(q).dot(new T.Vector3(0, 0, -1).applyQuaternion(hips))).toBeGreaterThan(0)
          }
          expect(rey.footfalls - start).toBe(planted.size)
          if (!omega.object.parent) after++
        }
        expect([...planted.keys()]).toEqual([0, 1])
        if (site === 'hop') expect(pushedOff).toBe(true)
        expect(rey.body.translation()).toEqual(body)
        rey.input.y = 1
        frame(1 / 60)
        expect(rey.rig.object.parent).toBe(rey.object)
        expect(rey.body.translation()).toEqual(body)
        expect(rey.footfalls - start).toBe(2)
      } finally { dispose() }
    },
  )

  it.each(['cliff', 'rolling', 'disabled'] as const)('keeps the ordinary swap and records no false landing at a %s exit', async mode => {
    const { game, terrain, world, rey, omega, swapper, presentation, dispose } = await setup()
    const materialize = new Materialize(game, terrain)
    try {
      // The truck fits on top. Every candidate boot position is beyond the edge.
      const height = mode === 'cliff' ? 3 : 0
      if (height) {
        world.createCollider(RAPIER.ColliderDesc.cuboid(1.13, .1, 4)
          .setTranslation(10, height - .1, 5).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
        world.step()
      }
      swapper.swap('omega')
      const root = new T.Vector3(10, height + .95, 5)
      omega.snapPose(root, new T.Quaternion())
      omega.object.position.copy(root)
      omega.object.quaternion.identity()
      omega.body.setLinvel({ x: 0, y: 0, z: mode === 'rolling' ? -2 : 0 }, true)
      omega.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      omega.wheelsGrounded = 4
      const pose = capturePlayerSwap(omega, world)
      const before = rey.footfalls
      swapper.swap('rey', 0, pose, { ...presentation, permitted: () => mode !== 'disabled' })
      expect(rey.rig.object.parent).toBe(rey.object)
      expect(omega.object.parent).toBeNull()
      expect(rey.body.linvel()).toEqual(pose.linvel)
      expect(rey.body.translation().x).toBe(pose.position.x)
      expect(rey.body.translation().z).toBe(pose.position.z)
      expect(rey.footfalls).toBe(before)
      void materialize.begin(rey, swapper.arrivalOptions(rey, pose))
      expect(materialize.isHeld(rey)).toBe(pose.atRest)
      expect(materialize['looks'].some(look => look.active)).toBe(true)
    } finally { materialize.dispose(); dispose() }
  })

  it.each(['release', 'interrupt'] as const)('shows the dismount without a second arrival through %s', async end => {
    const { game, terrain, world, rey, omega, swapper, presentation, frame, dispose } = await setup()
    const materialize = new Materialize(game, terrain)
    try {
      swapper.swap('omega')
      omega.wheelsGrounded = 4
      const pose = capturePlayerSwap(omega, world)
      swapper.swap('rey', 0, pose, { ...presentation, isHeld: v => materialize.isHeld(v) })
      const finished = materialize.begin(rey, { ...swapper.arrivalOptions(rey, pose), holdSeconds: .5 })
      expect(materialize.isHeld(rey)).toBe(true)
      expect(rey.body.isKinematic()).toBe(true)
      materialize.update(.1)
      frame(.1)
      expect(rey.rig.object.parent).toBe(game.scene)
      expect(omega.object.visible && rey.rig.object.visible && rey.object.visible).toBe(true)
      expect(materialize['looks'].some(look => look.active)).toBe(false)
      if (end === 'interrupt') {
        rey.input.y = 1
        frame(FIXED_DT)
        expect(rey.rig.object.parent).toBe(rey.object)
        expect(rey.object.visible).toBe(true)
        expect(materialize.isHeld(rey)).toBe(true)
        materialize.cancel(rey)
      } else materialize.fixedUpdate(.5)
      await finished
      expect(materialize.cloud.emitted).toBe(0)
      expect(materialize.isHeld(rey)).toBe(false)
      expect(rey.body.isKinematic()).toBe(false)
      if (end === 'interrupt') {
        void materialize.begin(rey, swapper.arrivalOptions(rey, pose))
        expect(materialize['looks'].some(look => look.active)).toBe(true)
      }
    } finally { materialize.dispose(); dispose() }
  })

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

  // Boot size is the proportion slider that changes the climb's clearances: at its largest the
  // right boot passed through the tail over the sill and in the turn (#862).
  it.each([reyBootSize.def.default, reyBootSize.def.max!])('clears the fixed cabin structure throughout entry and exit at boot size %s', async (bootSize) => {
    const shipped = reyBootSize.value
    onTestFinished(() => { params.set(reyBootSize.def.id, shipped) })
    params.set(reyBootSize.def.id, bootSize)
    const { game, world, rey, omega, swapper, presentation, frame, dispose } = await setup()
    try {
      // Interior cores of the stock header and B-pillar bow in stockTrim.ts and the
      // dash pad in stockHardware.ts. Test solid cores to leave bevels out of the assertion.
      const box = (a: [number, number, number], b: [number, number, number]) =>
        new T.Box3(new T.Vector3(...a), new T.Vector3(...b))
      const header = box([-.70, .903, -.714], [.70, .924, -.658])
      const bow = box([-.70, .939, .236], [.70, .952, .294])
      const dash = box([-.64, .350, -.97], [.64, .402, -.598])
      // Solid core of the stock belt moulding on the left front window.
      const sill = box([-.943, .459, -.60], [-.907, .472, .14])
      // Straighten the slanted left B-pillar with the same glass profile used to build it.
      const pillar = box([-.008, .477, .176], [.019, .851, .263])
      const head = rey.rig.object.getObjectByName('rey-sculpt-head')
      const cape = rey.rig.object.getObjectByName('rey-drape')
      if (!(head instanceof T.Mesh) || !(cape instanceof T.Mesh)) throw Error('Expected visible head and cape meshes')
      const body = rey.rig.object.getObjectByName('rey-sculpt-body')
      if (!(body instanceof T.SkinnedMesh)) throw Error('Expected the near skinned body')
      // The first influence identifies each boot, including the flexible cuff.
      const ankles = body.skeleton.bones.filter(bone =>
        bone.matrix.elements[13] === rey.rig.rightLeg.ankle.position.y)
      expect(ankles).toHaveLength(2)
      const skin = body.geometry.getAttribute('skinIndex')
      const bodyIndex = body.geometry.getIndex()!
      const boots = ankles.map((bone, side) => {
        const ankleIndex = body.skeleton.bones.indexOf(bone)
        const indices: [number, number, number][] = []
        for (let i = 0; i < bodyIndex.count; i += 3) {
          const a = bodyIndex.getX(i), b = bodyIndex.getX(i + 1), c = bodyIndex.getX(i + 2)
          if (skin.getX(a) === ankleIndex && skin.getX(b) === ankleIndex && skin.getX(c) === ankleIndex) {
            indices.push([a, b, c])
          }
        }
        expect(indices.length).toBeGreaterThan(0)
        return { name: side === 0 ? 'left' : 'right', indices, faces: indices.map(() => new T.Triangle()) }
      })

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
      const poseBoot = (boot: (typeof boots)[number]) => {
        for (const [i, [a, b, c]] of boot.indices.entries()) {
          const face = boot.faces[i]
          body.getVertexPosition(a, face.a).applyMatrix4(body.matrixWorld)
          body.getVertexPosition(b, face.b).applyMatrix4(body.matrixWorld)
          body.getVertexPosition(c, face.c).applyMatrix4(body.matrixWorld)
        }
      }
      const clothContacts = (boot: (typeof boots)[number],
        onContact: (part: 'cape' | 'tail', bootFace: number[], clothFace: number[]) => void) => {
        bootBounds.makeEmpty()
        for (const face of boot.faces) bootBounds.expandByPoint(face.a).expandByPoint(face.b).expandByPoint(face.c)
        const position = cape.geometry.getAttribute('position')
        const index = cape.geometry.getIndex()!
        // The last triangle caps the tail root. Vertices before that index belong to the cape.
        const tailStart = index.getX(index.count - 3)
        const found = { cape: false, tail: false }
        for (let i = 0; i < index.count; i += 3) {
          const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2)
          const part = a < tailStart ? 'cape' : 'tail'
          if (found[part]) continue
          capeTriangle.a.fromBufferAttribute(position, a).applyMatrix4(cape.matrixWorld)
          capeTriangle.b.fromBufferAttribute(position, b).applyMatrix4(cape.matrixWorld)
          capeTriangle.c.fromBufferAttribute(position, c).applyMatrix4(cape.matrixWorld)
          if (!bootBounds.intersectsTriangle(capeTriangle)) continue
          const bootFace = boot.faces.findIndex(face =>
            edgesPierce(face, capeTriangle) || edgesPierce(capeTriangle, face))
          if (bootFace < 0) continue
          found[part] = true
          onContact(part, boot.indices[bootFace], [a, b, c])
          if (found.cape && found.tail) break
        }
      }
      const transform = new T.Matrix4()
      const truckInverse = new T.Matrix4()
      const triangle = new T.Triangle()
      const palm = new T.Vector3()
      const groups = [
        'right boot vs cape', 'right boot vs tail', 'left boot vs sill', 'right boot vs sill',
        'windshield header', 'B-pillar bow', 'dash', 'left B-pillar',
        'left palm near dash', 'right palm near dash', 'transfer ended early', 'seated driver handoff',
      ] as const
      type Group = typeof groups[number]
      type Direction = 'entry' | 'exit'
      type Finding = { count: number; lastStep: number; minClip?: number; maxClip?: number; witness: string }
      const findings = { entry: new Map<Group, Finding>(), exit: new Map<Group, Finding>() }
      const checked = { entry: 0, exit: 0 }
      const cabinCores = [
        ['windshield header', header], ['B-pillar bow', bow], ['dash', dash],
      ] as const
      const record = (direction: Direction, group: Group, step: number, clip: number | undefined, detail: () => string) => {
        const finding = findings[direction].get(group)
        if (finding) {
          if (finding.lastStep !== step) finding.count++
          finding.lastStep = step
          if (clip !== undefined) {
            finding.minClip = Math.min(finding.minClip ?? clip, clip)
            finding.maxClip = Math.max(finding.maxClip ?? clip, clip)
          }
          return
        }
        const sample = clip === undefined ? 'post-sweep' : `step ${step} (clip ${clip.toFixed(3)}s)`
        findings[direction].set(group, { count: 1, lastStep: step, minClip: clip, maxClip: clip, witness: `${sample}: ${detail()}` })
      }
      const coordinates = (point: T.Vector3) => point.toArray().map(value => Number(value.toFixed(4)))
      const sweep = (direction: Direction) => {
        for (let i = 0; i < 90; i++) {
          frame(FIXED_DT)
          const elapsed = (i + 1) * FIXED_DT
          const climbTime = direction === 'entry' ? elapsed : 1.85 - elapsed
          const fail = (group: Group, detail: () => string) => record(direction, group, i + 1, climbTime, detail)
          if (rey.rig.object.parent !== game.scene) {
            fail('transfer ended early', () => 'rider detached before the sweep finished')
            break
          }
          checked[direction]++
          omega.object.updateWorldMatrix(true, false)
          truckInverse.copy(omega.object.matrixWorld).invert()

          rey.rig.object.updateMatrixWorld(true)
          for (const boot of boots) {
            poseBoot(boot)
            if (boot.name === 'right') {
              clothContacts(boot, (part, bootFace, clothFace) => {
                fail(part === 'cape' ? 'right boot vs cape' : 'right boot vs tail', () => {
                  const anklePoint = rey.rig.rightLeg.ankle.worldToLocal(hit.clone())
                  const truckPoint = hit.clone().applyMatrix4(truckInverse)
                  return `boot face ${bootFace}, ${part} face ${clothFace}, ankle-local ${coordinates(anklePoint)}, truck-local ${coordinates(truckPoint)}`
                })
              })
            }
            for (const [j, face] of boot.faces.entries()) {
              triangle.a.copy(face.a).applyMatrix4(truckInverse)
              triangle.b.copy(face.b).applyMatrix4(truckInverse)
              triangle.c.copy(face.c).applyMatrix4(truckInverse)
              if (sill.intersectsTriangle(triangle)) {
                fail(boot.name === 'left' ? 'left boot vs sill' : 'right boot vs sill', () =>
                  `boot face ${boot.indices[j]}, truck-local triangle center ${coordinates(triangle.getMidpoint(new T.Vector3()))}`)
                break
              }
            }
          }
          const foundAtStep = (group: Group) => findings[direction].get(group)?.lastStep === i + 1
          let remainingCores = cabinCores.length + 1
          for (const mesh of [head, cape]) {
            mesh.updateWorldMatrix(true, false)
            transform.multiplyMatrices(truckInverse, mesh.matrixWorld)
            const vertices = mesh.geometry.getAttribute('position')
            const index = mesh.geometry.getIndex()!
            const recordCore = (group: Group, a: number, b: number, c: number, straightened: boolean) => {
              remainingCores--
              fail(group, () => {
                const center = triangle.getMidpoint(new T.Vector3())
                if (straightened) center.x -= (glassX(triangle.a.y) + glassX(triangle.b.y) + glassX(triangle.c.y)) / 3
                return `${mesh.name} face ${a},${b},${c}, truck-local triangle center ${coordinates(center)}`
              })
            }
            for (let j = 0; j < index.count && remainingCores > 0; j += 3) {
              const a = index.getX(j), b = index.getX(j + 1), c = index.getX(j + 2)
              triangle.a.fromBufferAttribute(vertices, a).applyMatrix4(transform)
              triangle.b.fromBufferAttribute(vertices, b).applyMatrix4(transform)
              triangle.c.fromBufferAttribute(vertices, c).applyMatrix4(transform)
              for (const [core, bounds] of cabinCores) {
                if (!foundAtStep(core) && bounds.intersectsTriangle(triangle)) recordCore(core, a, b, c, false)
              }
              if (!foundAtStep('left B-pillar')) {
                triangle.a.x += glassX(triangle.a.y)
                triangle.b.x += glassX(triangle.b.y)
                triangle.c.x += glassX(triangle.c.y)
                if (pillar.intersectsTriangle(triangle)) recordCore('left B-pillar', a, b, c, true)
              }
            }
          }
          for (const [side, { elbow }] of [rey.rig.leftArm, rey.rig.rightArm].entries()) {
            elbow.localToWorld(palm.set(0, -.263, -.003)).applyMatrix4(truckInverse)
            if (!(dash.distanceToPoint(palm) > .025)) fail(side === 0 ? 'left palm near dash' : 'right palm near dash', () =>
              `truck-local palm ${coordinates(palm)}`)
          }
        }
      }

      swapper.swap('omega', 0, capturePlayerSwap(rey, world, true), presentation)
      omega.wheelsGrounded = 4
      for (let i = 0; i < 4; i++) frame(.05)
      sweep('entry')
      frame(.1)
      if (!omega.craft.driver.object.visible) record('entry', 'seated driver handoff', 0, undefined, () => 'seated driver remained hidden')

      swapper.swap('rey', 0, capturePlayerSwap(omega, world), presentation)
      sweep('exit')
      const affectedGroups = findings.entry.size + findings.exit.size
      if (affectedGroups > 0) {
        const stats = (finding: Finding | undefined) => {
          if (!finding) return '0'
          const { count, minClip, maxClip } = finding
          if (minClip === undefined || maxClip === undefined) return `${count} (post-sweep)`
          return `${count} (${minClip.toFixed(3)} to ${maxClip.toFixed(3)}s)`
        }
        const lines = [
          'Affected poses and clip ranges per guard. Each contact class is counted independently.',
          `Contact | Entry (${checked.entry}/90 poses) | Exit (${checked.exit}/90 poses)`,
          ...groups.map(group => `${group} | ${stats(findings.entry.get(group))} | ${group === 'seated driver handoff' ? 'n/a' : stats(findings.exit.get(group))}`),
          'First witness per affected group',
        ]
        for (const direction of ['entry', 'exit'] as const) {
          for (const group of groups) {
            const finding = findings[direction].get(group)
            if (finding) lines.push(`${direction}, ${group}, ${finding.witness}`)
          }
        }
        throw new Error(lines.join('\n'))
      }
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
      void materialize.begin(omega, { ...swapper.arrivalOptions(omega, pose), holdSeconds: 2 * FIXED_DT, hover: 1.5 })
      expect(materialize['looks'].some(look => look.active)).toBe(true)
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
