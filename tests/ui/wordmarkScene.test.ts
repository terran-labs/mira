import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { MARK_PLANE_FEATHER, logoDamping, logoLag, logoPlaneFade, logoSpring, placeWordmark, planeCutApplies, planeCutAtHeight, planeWipeAtHeight, poseView, surfacePoint, wordmarkCurvature, WordmarkRig } from '../../src/ui/brand/wordmarkScene'

describe('wordmark in space', () => {
  // Bugs caught: the name pinned at a hard edge and snapping across when a turn reverses (the
  // owner, 25 November 2026: "a hard edge that it immediately slams left and right in"); a spring
  // that never quite settles and keeps a phone drawing; the rest pose moved. Limits come from the
  // registry, so retuning moves the expectation with it.
  it('trails the camera on a spring within its soft limits, never jumps on a reversal, and comes to rest exactly', () => {
    const rig = new WordmarkRig(), at = { yaw: 0.6, pitch: 0.4, reach: 16, target: [0, 0, 0] as [number, number, number] }
    expect(rig.step(at, 1 / 30, false)).toBe(false)
    const lag = logoLag.value, dt = 1 / 60
    let goal = { ...at }, before = 0, biggest = 0
    // A fast pan one way, then straight back the other.
    for (let i = 0; i < 120; i++) {
      goal = { ...goal, yaw: goal.yaw + (i < 60 ? 0.08 : -0.08), pitch: goal.pitch + (i < 60 ? 0.02 : -0.02) }
      rig.step(goal, dt, false)
      const shown = goal.yaw - rig.pose!.yaw
      expect(Math.abs(shown)).toBeLessThan(lag)
      expect(Math.abs(goal.pitch - rig.pose!.pitch)).toBeLessThan(lag)
      if (i > 0) biggest = Math.max(biggest, Math.abs(shown - before))
      before = shown
    }
    // On the reversal the trail swings round on the spring: no frame moves it by more than the pan
    // does plus what the spring itself can move in a frame.
    expect(biggest).toBeLessThanOrEqual(0.08 + 2 * logoSpring.value * lag * dt)
    // Let go: at rest exactly on the goal within a bound set by the spring's own decay.
    const bound = 12 / (logoDamping.value * logoSpring.value)
    let moving = true, t = 0
    for (; moving && t < bound; t += dt) moving = rig.step(goal, dt, false)
    expect(moving).toBe(false)
    expect(rig.pose).toEqual(goal)
    expect(rig.step(goal, dt, false)).toBe(false)
  })
  it('jumps straight to the goal under reduced motion', () => {
    const rig = new WordmarkRig(), at = { yaw: 0.6, pitch: 0.4, reach: 16, target: [0, 0, 0] as [number, number, number] }
    rig.step(at, 1 / 30, false)
    const swung = { ...at, yaw: 2.2, pitch: 0.9 }
    expect(rig.step(swung, 1 / 30, true)).toBe(false)
    expect(rig.pose).toEqual(swung)
  })
  // Issue 420. The owner, 7 December 2026: "when it's rising, I can see pixels below the galactic
  // plane some of the time." The sweep is timed by the real camera and the name's height follows
  // a camera that trails it, so rising the sweep called the name solid while half of it was still
  // under the plane. The cut is by each point's own height, so neither can leak it.
  it('draws nothing of the name at or below the galactic plane, rising and falling', () => {
    const screen = { x: 0, y: 0.5, unit: 0.3 }, system = 10
    // The name's own points: its letters from foot to head and the glow that reaches past them.
    const points: [number, number][] = []
    for (let y = -0.8; y <= 0.8 + 1e-9; y += 0.05) for (const x of [-1.4, -0.5, 0, 0.5, 1.4]) points.push([x, y])
    let below = 0, above = 0
    for (const mode of [4, 5, 6, 7]) for (const direction of ['rising', 'falling'] as const) {
      expect(planeCutApplies(mode)).toBe(true)
      for (let step = 0; step <= 60; step++) {
        // The real camera crosses the plane; the camera the name follows trails it by up to a third of a radian.
        const live = (direction === 'rising' ? -0.3 + step * 0.01 : 0.3 - step * 0.01)
        for (const lag of [0, 0.12, 0.36]) {
          const trailing = direction === 'rising' ? live - lag : live + lag
          const view = poseView({ yaw: 0.6, pitch: trailing, reach: 16, target: [0, 0, 0] }, 0.62)
          const liveView = poseView({ yaw: 0.6, pitch: live, reach: 16, target: [0, 0, 0] }, 0.62)
          const p = placeWordmark(mode, view, screen, system)
          const size = Math.hypot(...p.up)
          // The sweep as the shader has it: whatever it says, 0 to 1.
          const sweep = planeWipeAtHeight(liveView.eye[1], Math.hypot(...liveView.eye), logoPlaneFade.value)
          for (const [x, y] of points) {
            const worldY = p.centre[1] + p.right[1] * x + p.up[1] * y
            const drawn = sweep * planeCutAtHeight(worldY, size)
            if (worldY <= 0) { below++; if (drawn > 0) throw new Error(`${direction}, mode ${mode}, camera ${live.toFixed(2)}, lag ${lag}: a point ${worldY.toFixed(3)} under the plane is drawn at ${drawn}`) }
            else if (worldY >= MARK_PLANE_FEATHER * size) { above++; expect(planeCutAtHeight(worldY, size)).toBe(1) }
          }
        }
      }
    }
    // Both were met: points under the plane in both directions, and the name whole above it.
    expect(below).toBeGreaterThan(1000)
    expect(above).toBeGreaterThan(1000)
    // Rising with the sweep already calling the name solid is the owner's case: it happens, and is cut.
    const lagged = poseView({ yaw: 0.6, pitch: -0.2, reach: 16, target: [0, 0, 0] }, 0.62), ahead = poseView({ yaw: 0.6, pitch: 0.12, reach: 16, target: [0, 0, 0] }, 0.62)
    expect(planeWipeAtHeight(ahead.eye[1], Math.hypot(...ahead.eye), logoPlaneFade.value)).toBe(1)
    const rising = placeWordmark(5, lagged, screen, system)
    expect(rising.centre[1] + rising.up[1] * -0.5).toBeLessThan(0)
    expect(planeCutAtHeight(rising.centre[1] + rising.up[1] * -0.5, Math.hypot(...rising.up))).toBe(0)
  })

  it('cuts with a feather that is wholly above the plane, and leaves the other placements alone', () => {
    expect(planeCutAtHeight(0, 5)).toBe(0)
    expect(planeCutAtHeight(-1e-9, 5)).toBe(0)
    expect(planeCutAtHeight(-100, 5)).toBe(0)
    expect(planeCutAtHeight(MARK_PLANE_FEATHER * 5, 5)).toBe(1)
    expect(planeCutAtHeight(100, 5)).toBe(1)
    for (let y = 0, last = 0; y <= MARK_PLANE_FEATHER * 5; y += MARK_PLANE_FEATHER * 5 / 50) {
      const cut = planeCutAtHeight(y, 5)
      expect(cut).toBeGreaterThanOrEqual(last)
      // No step in it: it comes in smoothly over the feather.
      expect(cut - last).toBeLessThan(0.05)
      last = cut
    }
    for (const bad of [NaN, Infinity, -Infinity]) { expect(planeCutAtHeight(bad, 5)).toBe(0); expect(planeCutAtHeight(1, bad)).toBe(0) }
    expect(planeCutAtHeight(1, 0)).toBe(1)
    // The placements that do not cross the plane (the flat logo, behind or before the sun) take no cut.
    for (const mode of [0, 1, 2, 3]) expect(planeCutApplies(mode)).toBe(false)
  })

  it('stays at the plane seen from below, never under it', () => {
    for (const pitch of [-0.6, -0.2, -0.05, 0, 0.05, 0.4]) {
      const view = poseView({ yaw: 0.6, pitch, reach: 16, target: [0, 0, 0] }, 0.62)
      for (const mode of [4, 5, 6]) {
        const shown = placeWordmark(mode, view, { x: 0, y: 0.5, unit: 0.3 }, 10), gone = placeWordmark(mode, view, { x: 0, y: 0.5, unit: 0.3 }, 10, true)
        // The drawn placement is never lower than where it would have gone, and never below where it stands at the plane.
        expect(shown.centre[1]).toBeGreaterThanOrEqual(gone.centre[1] - 1e-9)
        expect(shown.centre[1]).toBeGreaterThanOrEqual(-1e-9)
      }
    }
  })
  it('projects at rest onto the box it was given', () => {
    const view = poseView({ yaw: 0.6, pitch: 0.4, reach: 16, target: [0, 0, 0] }, 0.62), box = { x: 0.1, y: 0.7, unit: 0.3 }
    for (const mode of [1, 2, 3]) {
      const p = placeWordmark(mode, view, box)
      const d = p.centre.map((v, i) => v - view.eye[i]), z = d.reduce((s, v, i) => s + v * view.forward[i], 0)
      expect(d.reduce((s, v, i) => s + v * view.right[i], 0) / (z * view.tan)).toBeCloseTo(box.x, 6)
      expect(d.reduce((s, v, i) => s + v * view.up[i], 0) / (z * view.tan)).toBeCloseTo(box.y, 6)
    }
  })
  it('curves with the galaxy at positive curvature, flat at 0, and away at negative curvature without flipping left-to-right', () => {
    const view = poseView({ yaw: 0.6, pitch: 0.4, reach: 16, target: [0, 0, 0] }, 0.62)
    const box = { x: 0, y: 0.5, unit: 0.3 }
    const dist = (pt: [number, number, number]) => Math.hypot(pt[0] - view.eye[0], pt[2] - view.eye[2])
    const prev = wordmarkCurvature.value
    try {
      params.set('lobby.logo.curvature', 1, 'preset')
      const pos = placeWordmark(7, view, box, 10)
      const posC = surfacePoint(pos, 0, 0), posR = surfacePoint(pos, 1, 0), posL = surfacePoint(pos, -1, 0)
      // Positive curvature curves with the orbit (edges bend closer to the camera than the centre).
      expect(pos.shape.kind).toBe(1)
      expect(dist(posR)).toBeLessThan(dist(posC))
      expect(dist(posL)).toBeLessThan(dist(posC))

      params.set('lobby.logo.curvature', 0, 'preset')
      const flat = placeWordmark(7, view, box, 10)
      expect(flat.shape.kind).toBe(0)
      const flatC = surfacePoint(flat, 0, 0), flatR = surfacePoint(flat, 1, 0)
      expect(flatC[0]).toBeCloseTo(posC[0], 5); expect(flatC[2]).toBeCloseTo(posC[2], 5)

      params.set('lobby.logo.curvature', -1, 'preset')
      const neg = placeWordmark(7, view, box, 10)
      const negC = surfacePoint(neg, 0, 0), negR = surfacePoint(neg, 1, 0), negL = surfacePoint(neg, -1, 0)
      // Negative curvature curves away from the galaxy (edges bend farther from the camera than the centre).
      expect(neg.shape.kind).toBe(-1)
      expect(negC[0]).toBeCloseTo(posC[0], 5); expect(negC[2]).toBeCloseTo(posC[2], 5)
      expect(dist(negR)).toBeGreaterThan(dist(negC))
      expect(dist(negL)).toBeGreaterThan(dist(negC))
      // Moving +x along the wordmark always moves in the camera's +right direction for all signs.
      const toRight = (a: [number, number, number], b: [number, number, number]) =>
        (b[0] - a[0]) * view.right[0] + (b[2] - a[2]) * view.right[2]
      expect(toRight(posC, posR)).toBeGreaterThan(0)
      expect(toRight(flatC, flatR)).toBeGreaterThan(0)
      expect(toRight(negC, negR)).toBeGreaterThan(0)
    } finally {
      params.set('lobby.logo.curvature', prev, 'preset')
    }
  })
  it('drives the holographic dissolve right as the letters cross the galactic plane', () => {
    const halfBand = logoPlaneFade.value
    // Fully solid while above the galactic plane (including resting 20 deg and low 10 deg views).
    expect(planeWipeAtHeight(Math.sin(20 * Math.PI / 180) * 16, 16, halfBand)).toBe(1)
    expect(planeWipeAtHeight(Math.sin(10 * Math.PI / 180) * 16, 16, halfBand)).toBe(1)
    expect(planeWipeAtHeight(halfBand * 16, 16, halfBand)).toBe(1)
    // Passes cleanly through 0.5 right as the letters cross y = 0, and reaches 0 below (-halfBand).
    expect(planeWipeAtHeight(0, 16, halfBand)).toBeCloseTo(0.5, 6)
    expect(planeWipeAtHeight(-halfBand * 16, 16, halfBand)).toBe(0)
    expect(planeWipeAtHeight(-4, 16, halfBand)).toBe(0)
    // Strictly monotonic scrub across [-halfBand, +halfBand].
    let prev = 0
    for (let i = 1; i <= 10; i++) {
      const h = -halfBand + (i / 10) * (2 * halfBand)
      const w = planeWipeAtHeight(h * 16, 16, halfBand)
      expect(w).toBeGreaterThan(prev)
      prev = w
    }
    expect(prev).toBe(1)
  })
})

describe('wordmark developer overrides', () => {
  it('sets the placement and opening from ?wordmark= and ?intro=, clamped, and nothing without them', async () => {
    const { applyWordmarkQuery } = await import('../../src/ui/brand/wordmarkFlags')
    const { wordmarkPlacement } = await import('../../src/ui/brand/wordmarkScene')
    const { introMode } = await import('../../src/ui/galaxy/opening')
    expect(applyWordmarkQuery('?room=a')).toBe(false); expect(wordmarkPlacement.value).toBe(7); expect(introMode.value).toBe(2)
    expect(applyWordmarkQuery('?wordmark=99')).toBe(true); expect(wordmarkPlacement.value).toBe(7)
    applyWordmarkQuery('?wordmark=-2&intro=0'); expect(wordmarkPlacement.value).toBe(0); expect(introMode.value).toBe(0)
    // The placements that were removed fall back to the lobby's own.
    applyWordmarkQuery('?wordmark=5'); expect(wordmarkPlacement.value).toBe(7)
  })
})

describe('wordmark portrait illumination and raised placement', () => {
  it('places the wordmark higher above the galactic plane and keeps elevated portrait letters lit', async () => {
    const { wordmarkRise, markLightVector, markShaftEffectiveDistance } = await import('../../src/ui/brand/wordmarkScene')
    expect(wordmarkRise.def.default).toBeGreaterThan(0.6)
    expect(wordmarkRise.def.default).toBeLessThanOrEqual(wordmarkRise.def.max!)

    // Compresses tall portrait shaft falloff cleanly while leaving desktop aspect unchanged.
    expect(markShaftEffectiveDistance(0, 1.0, 1440, 900)).toBeCloseTo(1.0, 6)
    expect(markShaftEffectiveDistance(0, 1.0, 390, 844)).toBeCloseTo(390 / 844, 6)

    // Elevated logo faces the sun horizontally enough to preserve key light and metallic sheen.
    const rawVecLen = Math.hypot(26, 20)
    const rawNdl = 26 / rawVecLen
    const litDir = markLightVector([0, 20, -26])
    const litNdl = Math.max(0, litDir[2])
    expect(litNdl).toBeGreaterThan(rawNdl + 0.15)
    expect(litNdl).toBeGreaterThan(0.9)
  })
})
