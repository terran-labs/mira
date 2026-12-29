import { Vector3, type PerspectiveCamera } from 'three/webgpu'
import { WorldArch } from '../../src/world/arch/WorldArch'
import type { PortalPose } from '../../src/world/arch/contract'

/** A ring that can run a camera frame without building stone or terrain. */
export function cameraRing(camera: PerspectiveCamera, aperture: PortalPose, fields: object): WorldArch {
  const light = () => ({ sun: null, site: null, recipe: '', next: 0 })
  return Object.assign(Object.create(WorldArch.prototype), {
    game: { camera }, terrain: {}, options: {}, v: new Vector3(), ax: new Vector3(),
    aperture, face: aperture, front: true, entered: true, publicViews: new Map(),
    light: light(), otherLight: light(), other: null,
  }, fields)
}
