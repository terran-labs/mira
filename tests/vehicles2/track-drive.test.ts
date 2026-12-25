import * as T from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import { OMEGA } from '../../src/vehicles/omega/omegaBody'
import { OMEGA_BUILDS } from '../../src/vehicles/omega/omegaChassis'
import { OmegaTrackBatches } from '../../src/vehicles/omega/omegaTrackBatches'
import { omegaVariantSpec } from '../../src/vehicles/omega/omegaVariantSpec'
import { OmegaWheels } from '../../src/vehicles/omega/omegaWheels'
import { buildStockTrim } from '../../src/vehicles/omega/stockTrim'
import { releaseVehicleGeometry } from '../../src/vehicles/skins/geometryLifetime'
import { mountTrackPodCorner, POD_PLATE_INNER, POD_PLATE_OUTER } from '../../src/vehicles/trackPod'
import { stockTrackPod } from '../../src/vehicles/tracks/stockTrackPod'

// The study drives are absent on a normal visit.
vi.mock('../../src/vehicles/skins/study1065', () => ({ take: '1' }))

it('backs the front Omega track drives with a solid wall clear of both steering belts', () => {
  const spec = omegaVariantSpec(2), build = OMEGA_BUILDS[2]
  const trim = buildStockTrim(spec, true)
  trim.updateMatrixWorld(true)
  const gear = new OmegaWheels('tracks', 2), material = new T.MeshStandardMaterial()
  const matrix = new T.Matrix4(), point = new T.Vector3()
  try {
    gear.adoptTrackPodGlb(stockTrackPod('compact'), () => material, [-1, 1])
    const belt = gear.object.getObjectByName('omega-track-pod:Track_Belt') as T.InstancedMesh
    const drives = gear.object.getObjectByName('Track_Drives') as T.InstancedMesh
    const position = belt.geometry.getAttribute('position')
    for (const side of [-1, 1]) {
      const i = side < 0 ? 0 : 1, x = side * (OMEGA.track + build.outset), z = -spec.axles[0]
      const lock = T.MathUtils.degToRad(build.maxSteerDeg!)
      let inside = Infinity
      for (const steer of [-lock, lock]) for (const rock of [-0.5, 0, 0.5]) {
        gear.set(i, x, spec.restHub, z, steer, rock, 1, 1)
        belt.getMatrixAt(i, matrix)
        for (let j = 0; j < position.count; j++) {
          inside = Math.min(inside, side * point.fromBufferAttribute(position, j).applyMatrix4(matrix).x)
        }
      }
      drives.getMatrixAt(i, matrix)
      const socket = new T.Vector3().setFromMatrixPosition(matrix)
      const ray = new T.Raycaster(new T.Vector3(x, socket.y, z), new T.Vector3(-side, 0, 0))
      const [wall] = ray.intersectObject(trim)
      expect(wall).toBeDefined()
      expect(side * wall.point.x).toBeGreaterThan(side * socket.x)
      expect(side * wall.point.x).toBeLessThan(inside)
    }
  } finally {
    gear.dispose()
    material.dispose()
    trim.traverse(o => {
      if (o instanceof T.Mesh) { o.geometry.dispose(); o.material.dispose() }
    })
  }
})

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
