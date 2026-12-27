import { beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { BUGGY_CHASSIS } from '../../src/vehicles/MiraBuggy'
import { MiraBuggySkin } from '../../src/vehicles/skins/MiraBuggySkin'
import { TUB, buildInterior } from '../../src/vehicles/buggygen/parts/interior'
import { buggyEntry } from '../../src/vehicles/buggygen/entry'
import { BuggyClimb } from '../../src/vehicles/rey/buggyClimb'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'
import { cockpitDistance, cockpitVolumeOf } from '../../src/world/water/vehicleCutout'

beforeAll(initPhysics)

describe('Rey gets into the generated Buggy', () => {
  it('keeps the cabin above a bottomed hull and the driver dry, inside the field and looking out', async () => {
    const rig = new ReyRig(), skin = new MiraBuggySkin()
    const root = new T.Group()
    root.add(rig.object, skin.object)
    await skin.ready
    const mat = new T.MeshBasicMaterial({ side: T.DoubleSide })
    const bowl = new T.Mesh(buildInterior(0)[0].geometry, mat)
    try {
      const floor = Math.min(...BUGGY_CHASSIS.hull.filter((_, i) => i % 3 === 1))
      expect(TUB.floor - floor).toBeGreaterThanOrEqual(.03 - 1e-6)
      const climb = new BuggyClimb(rig, skin.entry!, [-.69, -.69])
      climb.pose(1, 0)
      root.updateMatrixWorld(true)
      const shell = skin.object.getObjectByName('Canopy')!.children[0] as T.Mesh
      const roof = new T.Mesh(shell.geometry, mat)
      roof.matrixWorld.copy(shell.matrixWorld)
      const ray = new T.Raycaster()
      const eye = rig.head.localToWorld(new T.Vector3(-.084, .262, -.098))
      expect(Math.abs(eye.y - BUGGY_CHASSIS.rideHeight)).toBeLessThan(.05)
      const down = new T.Vector3(0, -1, 0)
      const point = new T.Vector3()
      const volume = cockpitVolumeOf('buggy')!
      let skull = Infinity, low = Infinity, boots = 0, nearest = ''
      rig.object.traverseVisible(item => {
        if (!(item instanceof T.Mesh)) return
        if (item instanceof T.SkinnedMesh) item.skeleton.update()
        const head = item.name === 'rey-sculpt-head'
        for (let i = 0; i < item.geometry.attributes.position.count; i++) {
          item.getVertexPosition(i, point).applyMatrix4(item.matrixWorld)
          const { x, y, z } = point
          ray.set(ray.ray.origin.set(x, 2, z), down)
          if (head) {
            const top = ray.intersectObject(roof, false)[0]?.point.y
            skull = Math.min(skull, (top ?? -Infinity) - y)
          }
          if (y < TUB.deck - .13) {
            const base = ray.intersectObject(bowl, false)[0]?.point.y
            const clearance = y - (base ?? Infinity)
            if (clearance < low) nearest = [item.name, i, x, y, z, base].join(' ')
            low = Math.min(low, clearance)
          }
          if (y < TUB.floor + .05 && z < -.34) {
            boots++
            expect(cockpitDistance(x, y, z, volume)).toBeLessThan(0)
          }
        }
      })
      expect(boots).toBeGreaterThan(0)
      expect(low, nearest).toBeGreaterThanOrEqual(0)
      expect(skull).toBeGreaterThan(0)
    } finally {
      mat.dispose()
      bowl.geometry.dispose()
      rig.dispose()
      skin.dispose()
    }
  })

  it('keeps a grip through the first knee crossing even on a rotated body', () => {
    const root = new T.Group(), rig = new ReyRig()
    root.add(rig.object)
    root.position.set(13, 4, -8)
    root.rotation.set(.1, -.86, .04)
    const entry = buggyEntry(new T.Group())
    const climb = new BuggyClimb(rig, entry, [-.69, -.69])
    const point = new T.Vector3()
    let grip: T.Vector3 | undefined, over = false
    try {
      for (let i = 0; i <= 120; i++) {
        climb.pose(i / 120, 1 / 60)
        const wrist = root.worldToLocal(rig.rightArm.wrist.getWorldPosition(point))
        if (!grip && wrist.distanceTo(entry.rightHand.position) < .067 && i > 16) grip = wrist.clone()
        if (!grip) continue
        expect(wrist.distanceTo(grip)).toBeLessThan(.002)
        const knee = root.worldToLocal(rig.rightLeg.knee.getWorldPosition(point))
        if (knee.x > entry.rightHand.position.x && knee.y > entry.rightHand.position.y) {
          over = true
          break
        }
      }
      expect(over).toBe(true)
    } finally { rig.dispose() }
  })
})
