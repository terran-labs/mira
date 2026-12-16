import { describe, expect, it } from 'vitest'
import { deepenWordmark, pitchWordmark, poseView, surfacePoint, wordmarkCameraElevation, type Placement, type Vec3, type View } from '../../src/ui/brand/wordmarkScene'
import { setWordmarkStudy, getWordmarkStudy, stepWordmarkStudy, subscribeWordmarkStudy, WORDMARK_STUDY_PRESETS, WORDMARK_STUDY_REST } from '../../src/ui/brand/wordmarkStudy'

const resting = poseView({ yaw: 0, pitch: Math.PI / 9, reach: 13, target: [0, 0, 0] }, 0.44)
const curved: Placement = {
  centre: [0, 3, -26], right: [5.5, 0, 0], up: [0, 5.5, 0],
  sunDistance: Math.hypot(3, 26),
  shape: { kind: 1, radius: 26, bearing: -Math.PI / 2, size: 5.5, offset: 3, flip: 1, axisX: 0, axisZ: 0 },
}

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
function project(p: Vec3, view: View): Vec3 {
  const d: Vec3 = [p[0] - view.eye[0], p[1] - view.eye[1], p[2] - view.eye[2]]
  const z = dot(d, view.forward)
  return [dot(d, view.right) / (z * view.tan), dot(d, view.up) / (z * view.tan), z]
}

describe('distant Mira wordmark', () => {
  it.each([false, true])('keeps the resting projection while increasing every ray distance (curved: %s)', cylinder => {
    const base: Placement = cylinder ? curved : { ...curved, shape: { ...curved.shape, kind: 0 } }
    const factor = WORDMARK_STUDY_PRESETS.far.depth
    const distant = deepenWordmark(base, resting.eye, factor)
    for (const x of [-1.1, 0, 1.1]) for (const y of [-0.5, 0, 0.5]) {
      const original = project(surfacePoint(base, x, y), resting)
      const point = surfacePoint(distant, x, y)
      const projected = project(point, resting)
      expect(projected[0]).toBeCloseTo(original[0], 10)
      expect(projected[1]).toBeCloseTo(original[1], 10)
      expect(projected[2]).toBeCloseTo(factor * original[2], 10)
      expect(Math.hypot(point[0], point[2])).toBeGreaterThan(10)
    }
    expect(deepenWordmark(base, resting.eye, 1)).toBe(base)
  })

  it('pitches vertically toward a raised camera and keeps the center and physical height', () => {
    const distant = deepenWordmark(curved, resting.eye, 3)
    const overhead = poseView({ yaw: 0, pitch: 0.75, reach: 13, target: [0, 0, 0] }, resting.tan)
    const correction = wordmarkCameraElevation(distant, resting.eye) - wordmarkCameraElevation(distant, overhead.eye)
    expect(correction).toBeLessThan(0)
    const pitched = pitchWordmark(distant, correction)
    const center = surfacePoint(pitched, 0, 0)
    const top = surfacePoint(pitched, 0, 0.5)
    expect(center[0]).toBeCloseTo(distant.centre[0])
    expect(center[1]).toBeCloseTo(distant.centre[1])
    expect(center[2]).toBeCloseTo(distant.centre[2])
    expect(top[2]).toBeLessThan(center[2])
    expect(Math.hypot(top[0] - center[0], top[1] - center[1], top[2] - center[2])).toBeCloseTo(Math.hypot(...distant.up) / 2)
  })

  it('eases depth, facing and dissolve independently and snaps for reduced motion', () => {
    const far = WORDMARK_STUDY_PRESETS.far
    const eased = stepWordmarkStudy(WORDMARK_STUDY_REST, far, 0.06, false)
    expect(eased.depth).toBeGreaterThan(1)
    expect(eased.depth).toBeLessThan(far.depth)
    expect(eased.facing).toBeGreaterThan(0)
    expect(eased.dissolve).toBeLessThan(1)
    expect(stepWordmarkStudy(eased, null, 0, true)).toBe(WORDMARK_STUDY_REST)
    expect(stepWordmarkStudy(eased, { ...far, dissolve: true }, 0, true)).toEqual({ depth: far.depth, facing: 1, dissolve: 1 })
  })

  it('notifies live readers without changing the default after reset', () => {
    let changes = 0
    const stop = subscribeWordmarkStudy(() => { changes++ })
    try {
      setWordmarkStudy(WORDMARK_STUDY_PRESETS.far)
      expect(getWordmarkStudy()).toEqual(WORDMARK_STUDY_PRESETS.far)
      setWordmarkStudy(WORDMARK_STUDY_PRESETS.far)
      setWordmarkStudy(null)
      expect(getWordmarkStudy()).toBeNull()
      expect(changes).toBe(2)
    } finally {
      stop()
      setWordmarkStudy(null)
    }
  })
})
