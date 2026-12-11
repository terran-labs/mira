import type { BufferGeometry } from 'three/webgpu'
import { isSharedGeometry, markSharedGeometry } from '../skins/mergeStatic'

// Templates keep the CPU arrays. The last truck releases the GPU buffers, which
// Three uploads again if another truck later uses the cached geometry.
const users = new WeakMap<BufferGeometry, number>()

export function retainOmegaGeometry(geometry: BufferGeometry): BufferGeometry {
  markSharedGeometry(geometry)
  users.set(geometry, (users.get(geometry) ?? 0) + 1)
  return geometry
}

export function releaseOmegaGeometry(geometry: BufferGeometry): boolean {
  const count = users.get(geometry)
  if (count === undefined && isSharedGeometry(geometry)) return false
  if (count !== undefined && count > 1) {
    users.set(geometry, count - 1)
    return false
  }
  users.delete(geometry)
  geometry.dispose()
  return true
}
