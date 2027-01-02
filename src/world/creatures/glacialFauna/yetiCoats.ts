import * as THREE from 'three/webgpu'
import type { LevelBudget, QualityProfile } from '../../../core/quality'
import { HERO_NEAR } from '../nearFloor'

/** Both fires use distance alone on desktop. The optional hero sculpt is
 * heavier than the usual coat, even when the family takes off its wool. */
export function coatSlots(profile: QualityProfile, budget: LevelBudget, detail = 1) {
  if (profile === 'mobile') return budget.shading === 0 ? 0 : detail > 1 ? 1 : 2
  return detail > 1 ? 5 : Infinity
}

/** Limited profiles choose their full coats once all the poses are ready. */
export function yetiLevel(distance2: number, near2: number, mid2: number, slots: number) {
  if (distance2 > Math.max(mid2, HERO_NEAR ** 2)) return 2
  return slots === Infinity && distance2 <= near2 ? 0 : 1
}

interface Walker {
  root: Pick<THREE.Object3D, 'position' | 'scale' | 'visible'>
}

/** Fraction of a projected interval within the picture. */
function coverage(centre: number, half: number, frame: number) {
  return Math.max(0, Math.min(frame, centre + half) - Math.max(-frame, centre - half)) / (2 * half)
}

/** Score the posed bodies on the same world copy as the eye, including
 * the child in the sling. An incumbent keeps its place until the newcomer
 * covers a quarter more of the picture. Reuse both lists on each update. */
export function yetiCoats<T extends Walker>(family: T[]) {
  const local = new THREE.Vector3(), inverse = new THREE.Quaternion()
  const selected: T[] = []
  const candidates = family.map(body => ({ body, score: 0 }))
  return (camera: THREE.PerspectiveCamera, near2: number, slots: number) => {
    const halfY = Math.tan(THREE.MathUtils.degToRad(camera.getEffectiveFOV() / 2))
    const halfX = halfY * camera.aspect
    inverse.copy(camera.quaternion).invert()
    for (const c of candidates) {
      const { position, visible, scale } = c.body.root
      c.score = 0
      if (!visible || position.distanceToSquared(camera.position) > near2) continue
      local.copy(position).sub(camera.position)
      local.y += 1.15 * scale.y
      local.applyQuaternion(inverse)
      if (local.z >= 0) continue
      // At arm's length the face can fill the view with the chest below it.
      // Count the part still in frame instead of rejecting the whole body.
      const w = -local.z * halfX, h = -local.z * halfY
      const across = coverage(local.x, .78 * scale.x, w)
      const tall = coverage(local.y, 1.4 * scale.y, h)
      const edge = Math.min(1, Math.max(Math.abs(local.x) / w, Math.abs(local.y) / h))
      c.score = across * tall * scale.x * scale.y / (local.lengthSq() * (1 + .25 * edge * edge))
      if (selected.includes(c.body)) c.score *= 1.25
    }
    candidates.sort((a, b) => b.score - a.score)
    selected.length = 0
    for (const c of candidates) {
      if (!c.score || selected.length >= slots) break
      selected.push(c.body)
    }
    return selected
  }
}
