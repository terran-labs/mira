/**
 * Whether a caster's shadow can land in view (#1007).
 *
 * Trees and plants off screen are left out of the draw, and their shadows used to go with them: a
 * tree just past the edge of the picture took its shadow off the meadow that was still in it, so dark
 * patches of grass came and went as a player drove beside a wood. A caster is kept while its bounds,
 * slid along the light to the ground, still meet the view.
 */
import type * as THREE from 'three/webgpu'

type Dir = { readonly x: number; readonly y: number; readonly z: number }

/** The ground may fall away from a plant's foot: its shadow is followed this many metres further down. */
export const SHADOW_DOWNHILL = 15
/** The least the light is taken to rise per metre along the ground: a longer shadow is followed no further. */
const LEAST_RISE = 0.1

/** How far a shadow slides from a caster `height` metres above its foot to the ground, away from the light. */
export function shadowSlide(light: Dir, height: number, out: THREE.Vector3): THREE.Vector3 {
  const across = Math.hypot(light.x, light.z)
  const drop = Math.max(0, height) + SHADOW_DOWNHILL
  const k = drop / Math.max(light.y, across * LEAST_RISE, 1e-6)
  return out.set(-light.x * k, -drop, -light.z * k)
}

/** Whether the sphere, or any place it passes on its way along `slide`, may be in view. Never misses one. */
export function slidSphereInView(frustum: THREE.Frustum, sphere: THREE.Sphere, slide: THREE.Vector3): boolean {
  for (const plane of frustum.planes) {
    if (plane.distanceToPoint(sphere.center) + Math.max(0, plane.normal.dot(slide)) < -sphere.radius) return false
  }
  return true
}

/** The same for a box. */
export function slidBoxInView(frustum: THREE.Frustum, box: THREE.Box3, slide: THREE.Vector3): boolean {
  for (const { normal: n, constant } of frustum.planes) {
    const x = n.x > 0 ? box.max.x : box.min.x, y = n.y > 0 ? box.max.y : box.min.y, z = n.z > 0 ? box.max.z : box.min.z
    if (n.x * x + n.y * y + n.z * z + constant + Math.max(0, n.dot(slide)) < 0) return false
  }
  return true
}
