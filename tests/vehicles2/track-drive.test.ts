import * as T from 'three/webgpu'
import { expect, it } from 'vitest'
import { OmegaTrackBatches } from '../../src/vehicles/omega/omegaTrackBatches'
import { releaseVehicleGeometry } from '../../src/vehicles/skins/geometryLifetime'
import { mountTrackPodCorner, POD_PLATE_INNER, POD_PLATE_OUTER } from '../../src/vehicles/trackPod'
import { stockTrackPod } from '../../src/vehicles/tracks/stockTrackPod'

it('keeps both ends of a track drive seated through steering, rocking and suspension travel', () => {
  const material = new T.MeshStandardMaterial()
  const socket = { x: .5, y: -.2, material }
  const owned: T.BufferGeometry[] = []
  const truck = new T.Group()
  truck.position.set(-3, 1, 8)
  truck.rotation.y = .72
  const pods = [-1, 1].map(side => mountTrackPodCorner({
    podScene: stockTrackPod(), side, targetRadius: .45, namePrefix: 'corner', mapMaterial: () => material, owned,
  }))
  const batch = new OmegaTrackBatches(pods[0], pods.length, 'cyber', socket)
  const transform = new T.Matrix4()
  try {
    for (const travel of [-.16, .19]) pods.forEach((pod, index) => {
      const side = pod.flipped ? -1 : 1
      truck.add(pod.root)
      pod.root.position.set(side * .955, -.47 + travel, -1.85)
      pod.root.rotation.y = side * .24
      pod.rock.rotation.x = travel
      pod.scaleNode.scale.set(.96, 1.08, 1.08)
      truck.updateMatrixWorld(true)
      batch.set(index, pod)
      batch.drives!.mesh.getMatrixAt(index, transform)
      const anchor = new T.Vector3(side * socket.x, socket.y, pod.root.position.z)
      expect(new T.Vector3().setFromMatrixPosition(transform).distanceTo(anchor)).toBeLessThan(1e-5)
      const end = new T.Vector3(0, 1, 0).applyMatrix4(transform)
      const local = pod.belts[0].parent!.worldToLocal(truck.localToWorld(end))
      expect(-local.x).toBeGreaterThan(POD_PLATE_INNER)
      expect(-local.x).toBeLessThan(POD_PLATE_OUTER)
      expect(Math.hypot(local.y, local.z)).toBeLessThan(1e-5)
    })
  } finally {
    batch.dispose()
    for (const g of owned) releaseVehicleGeometry(g)
    material.dispose()
  }
})
