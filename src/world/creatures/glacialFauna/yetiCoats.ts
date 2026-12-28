import * as THREE from 'three/webgpu'
import type { LevelBudget, QualityProfile } from '../../../core/quality'

export function coatSlots(profile: QualityProfile, budget: LevelBudget) {
  return profile === 'desktop' && budget.shading >= 2 ? 4 : 2
}

interface Walker {
  pose: { x: number; y: number; z: number }
  member: { spec: { scale: number } }
}

const margin = THREE.MathUtils.degToRad(25)
const preference = .85

/** Keep full coats on the walkers the camera can see. A turn can prepare
 * the next walker in the margin but must not swap two visible bodies.
 * Walking closer, moving the camera or changing quality can re-rank them. */
export function yetiCoats<T extends Walker>(family: T[], carrier?: T) {
  const local = new THREE.Vector3(), inverse = new THREE.Quaternion()
  const selected: T[] = []
  const candidates = family.map(body => ({
    body, cost: body === carrier ? 2 : 1, distance: 0, previous: 0, score: 0,
    visible: false, held: false, eligible: false, centre: 0,
  }))
  let lastSlots = 0, lastRange = 0

  return (camera: THREE.PerspectiveCamera, offset: { x: number; z: number }, near2: number, slots: number) => {
    const halfY = THREE.MathUtils.degToRad(camera.getEffectiveFOV() / 2)
    const halfX = Math.atan(Math.tan(halfY) * camera.aspect)
    inverse.copy(camera.quaternion).invert()
    let rank = slots !== lastSlots || near2 !== lastRange
    lastSlots = slots
    lastRange = near2
    for (const c of candidates) {
      const { pose, member } = c.body
      local.set(pose.x + offset.x, pose.y, pose.z + offset.z).sub(camera.position)
      c.distance = local.lengthSq()
      local.y += 1.15 * member.spec.scale
      local.applyQuaternion(inverse)
      const x = Math.atan2(Math.abs(local.x), -local.z), y = Math.atan2(Math.abs(local.y), -local.z)
      const visible = x <= halfX && y <= halfY
      c.centre = Math.max(x / halfX, y / halfY)
      c.held = visible && c.visible
      c.visible = visible
      const eligible = near2 > 0 && c.distance <= near2 && local.z < 0 && x <= halfX + margin && y <= halfY + margin
      // Compare with the distance at the last choice. A slow approach is
      // just as important as crossing the same distance in a single frame.
      if (c.held && (eligible !== c.eligible || (eligible &&
        (c.distance < c.previous * preference || c.previous < c.distance * preference)))) rank = true
      c.eligible = eligible
    }
    for (const c of candidates) {
      const full = selected.includes(c.body)
      if (!c.eligible) c.score = Infinity
      else if (!rank && c.held) c.score = full ? -1 : Infinity
      else {
        c.previous = c.distance
        // Prefer the centre for similarly distant walkers. Any visible
        // candidate beats one waiting beyond the edge of the frame.
        const edge = Math.min(1, c.centre)
        c.score = c.distance * (1 + edge * edge) * (full ? preference : 1)
        if (!c.visible) c.score += 2 * near2
      }
    }
    candidates.sort((a, b) => a.score === b.score ? 0 : a.score - b.score)
    selected.length = 0
    for (const c of candidates) {
      if (c.score === Infinity || !slots) break
      if (c.cost > slots) continue
      selected.push(c.body)
      slots -= c.cost
    }
    return selected
  }
}
