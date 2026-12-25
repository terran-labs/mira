import * as T from 'three/webgpu'
import { POD_PLATE_INNER, POD_PLATE_OUTER, type TrackPodHandle } from '../trackPod'

/** One fixed socket per well. The two sides mirror across the vehicle centre. */
export interface DriveSocket { x: number; y: number; material: T.Material }

/** Draw the telescoping shafts together. Both collars end inside their bearings. */
export function podDrives(count: number, socket: DriveSocket) {
  const profile = [[.074, 0], [.074, .18], [.052, .24], [.052, .58],
    [.035, .58], [.035, .84], [.066, .91], [.066, .97], [.029, 1]]
  const geometry = new T.LatheGeometry(profile.map(([r, y]) => new T.Vector2(r, y)), 8)
  const mesh = new T.InstancedMesh(geometry, socket.material, count)
  mesh.name = 'Track_Drives'
  const up = new T.Vector3(0, 1, 0), turn = new T.Quaternion()
  const root = new T.Vector3(), axis = new T.Vector3(), size = new T.Vector3()
  const matrix = new T.Matrix4()
  function set(index: number, pod: TrackPodHandle, carrier: T.Matrix4): void {
    // The carrier already includes the left side flip, steer, pitch and belt scale.
    // Take the bearing from it so the drive follows the actual pod through travel.
    root.set(pod.flipped ? -socket.x : socket.x, socket.y, pod.root.position.z)
    axis.set(-(POD_PLATE_INNER + POD_PLATE_OUTER) / 2, 0, 0).applyMatrix4(carrier).sub(root)
    const length = axis.length()
    if (length > 1e-6) turn.setFromUnitVectors(up, axis.multiplyScalar(1 / length))
    else turn.identity()
    matrix.compose(root, turn, size.set(1, Math.max(length, 1e-6), 1))
    mesh.setMatrixAt(index, matrix)
  }
  return { mesh, set }
}
