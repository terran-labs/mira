import { describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import {
  MARK_PLANE_DISSOLVE_BOT, MARK_PLANE_DISSOLVE_CLEAR, MARK_PLANE_DISSOLVE_TOP, MARK_PLANE_FEATHER,
  followWordmarkAnchor, lobbyWordmarkWipe, logoDamping, logoLag, logoPlaneFade, logoPlaneFadeTop, logoSpring, placeWordmark, planeCutApplies, planeCutAtHeight,
  planeDissolveAtHeight, planeHeightAbove, planeWipeAtHeight, poseView, raisePlacement, surfacePoint,
  wordmarkCurvature, wordmarkDissolveFront, wordmarkDrawnShare, wordmarkGlobeWipe, wordmarkOverviewAnchor, wordmarkPlaneCrossingY, wordmarkRise,
  wordmarkRiseToViewY, wordmarkVisibleAbovePlane, WordmarkRig,
} from '../../src/ui/brand/wordmarkScene'
import { ORIGINAL_HOLOGRAM } from '../../src/ui/brand/hologramReveal'
import { BYTE_RANGE, FIELD_BOUNDS, FIELD_PAD, MARK_HALO_FADE_SPAN, MARK_HALO_REACH } from '../../src/ui/brand/wordmarkField'
import { ASPECT } from '../../src/ui/brand/wordmarkMesh'
import { selectPitch } from '../../src/ui/galaxy/cameraRest'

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
  // plane some of the time." Then issue 446, 8 December 2026: the name "doing a boring vertical
  // slide on the way back up". The name slid down to the plane and back as the camera crossed it,
  // and the cut by each point's height hid what was under the plane; coming back up the dissolve
  // had already finished, so the solid name slid up out of the plane. Now it never slides: it
  // stands at its resting height whichever side of the plane the camera is on, so no point of it
  // is ever under the plane, and the dissolve alone takes it away and brings it back.
  it('stands at one height whichever side of the plane the camera is on, with nothing under the plane', () => {
    const screen = { x: 0, y: 0.5, unit: 0.3 }, system = 10
    // The name's own letters, foot to head.
    const points: [number, number][] = []
    for (let y = -0.5; y <= 0.5 + 1e-9; y += 0.05) for (const x of [-1.4, -0.5, 0, 0.5, 1.4]) points.push([x, y])
    let checked = 0
    for (const mode of [4, 5, 6, 7]) {
      expect(planeCutApplies(mode)).toBe(true)
      const resting = placeWordmark(mode, poseView({ yaw: 0.6, pitch: 0.4, reach: 16, target: [0, 0, 0] }, 0.62), screen, system)
      for (let pitch = -0.4; pitch <= 0.4 + 1e-9; pitch += 0.02) {
        const p = placeWordmark(mode, poseView({ yaw: 0.6, pitch, reach: 16, target: [0, 0, 0] }, 0.62), screen, system)
        // The same height above the plane as at rest: it does not slide down as the camera nears the plane, or up as it leaves.
        expect(p.centre[1], `mode ${mode}, camera pitch ${pitch.toFixed(2)}`).toBeCloseTo(resting.centre[1], 9)
        expect(Math.hypot(...p.up)).toBeCloseTo(Math.hypot(...resting.up), 9)
        for (const [x, y] of points) {
          const worldY = p.centre[1] + p.right[1] * x + p.up[1] * y
          // No letter is under the plane, from any camera: there is nothing there for the cut to leak.
          if (worldY < -1e-9) throw new Error(`mode ${mode}, camera pitch ${pitch.toFixed(2)}: a point of the name is ${worldY.toFixed(3)} under the plane`)
          checked++
        }
      }
    }
    expect(checked).toBeGreaterThan(1000)
    // The dissolve is what hides it from below: solid well above the plane, nothing well below, by the live camera.
    const above = poseView({ yaw: 0.6, pitch: 0.3, reach: 16, target: [0, 0, 0] }, 0.62), under = poseView({ yaw: 0.6, pitch: -0.3, reach: 16, target: [0, 0, 0] }, 0.62)
    expect(planeWipeAtHeight(above.eye[1], Math.hypot(...above.eye), logoPlaneFade.value)).toBe(1)
    expect(planeWipeAtHeight(under.eye[1], Math.hypot(...under.eye), logoPlaneFade.value)).toBe(0)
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
  it('tracks the exact projected galactic plane crossing 1:1 across camera pitch sweeps (#548)', () => {
    const screen = { x: 0, y: 0.5, unit: 0.3 }, system = 10, tan = 0.62
    const restView = poseView({ yaw: 0.6, pitch: 0.35, reach: 22, target: [0, 0, 0] }, tan)
    const raw = placeWordmark(7, restView, screen, system)
    const markSize = Math.hypot(...raw.up)
    const rise = (0.5 + MARK_PLANE_FEATHER - wordmarkRise.def.default) * markSize
    const placed = raisePlacement(raw, rise)

    // While the camera is at or above the galactic plane (pitch >= 0), 100% of the logo sits above
    // the projected galactic plane and 0% of the letters dissolve (no premature holo-fade!).
    for (const deg of [30, 15, 5, 2, 0.5, 0]) {
      const view = poseView({ yaw: 0.6, pitch: deg * Math.PI / 180, reach: 22, target: [0, 0, 0] }, tan)
      const bottomPt = surfacePoint(placed, 0, -0.5)
      const topPt = surfacePoint(placed, 0, 0.5)
      expect(planeHeightAbove(bottomPt, view, placed.up, 0), `pitch ${deg} deg`).toBeGreaterThanOrEqual(MARK_PLANE_DISSOLVE_TOP - 1e-6)
      expect(planeDissolveAtHeight(planeHeightAbove(bottomPt, view, placed.up, 0), 0.1), `pitch ${deg} deg bottom`).toBe(1)
      expect(planeDissolveAtHeight(planeHeightAbove(topPt, view, placed.up, 0), 0.1), `pitch ${deg} deg top`).toBe(1)
      expect(wordmarkVisibleAbovePlane(placed, view, 0)).toBe(true)
    }

    // As camera pitch drops below 0, the dissolve frontier moves up the logo 1:1 with the exact
    // projected galactic plane line (never racing ahead of the logo dropping below the plane).
    let prevCrossY = -Infinity
    let sawMidCross = false
    for (let deg = -1; deg >= -16; deg -= 1) {
      const view = poseView({ yaw: 0.6, pitch: deg * Math.PI / 180, reach: 22, target: [0, 0, 0] }, tan)
      const crossY = wordmarkPlaneCrossingY(placed, view, 0)
      expect(crossY).toBeGreaterThan(prevCrossY)
      prevCrossY = crossY

      // Verify the projected screen height of the point at wordmark-y = crossY is identically 0 (on the galactic plane line).
      const ptAtCross = surfacePoint(placed, 0, crossY)
      const dx = ptAtCross[0] - view.eye[0], dy = ptAtCross[1] - view.eye[1], dz = ptAtCross[2] - view.eye[2]
      const screenZ = dx * view.forward[0] + dy * view.forward[1] + dz * view.forward[2]
      const screenY = (dx * view.up[0] + dy * view.up[1] + dz * view.up[2]) / (screenZ * view.tan)
      expect(screenY, `pitch ${deg} deg`).toBeCloseTo(0, 6)

      // Pixels strictly above the crossing point stay 100% solid; pixels strictly below the dissolve band reach 0.
      if (crossY > -0.35 && crossY < 0.35) {
        sawMidCross = true
        const above = planeHeightAbove(surfacePoint(placed, 0, crossY + 0.05), view, placed.up, 0)
        const below = planeHeightAbove(surfacePoint(placed, 0, crossY + MARK_PLANE_DISSOLVE_CLEAR - 0.02), view, placed.up, 0)
        expect(above).toBeCloseTo(0.05, 6)
        expect(planeDissolveAtHeight(above, 0.0)).toBe(1)
        expect(planeDissolveAtHeight(above, 1.0)).toBe(1)
        expect(planeDissolveAtHeight(below, 0.0)).toBe(0)
        expect(planeDissolveAtHeight(below, 1.0)).toBe(0)
        expect(wordmarkVisibleAbovePlane(placed, view, 0)).toBe(true)
      }
    }
    expect(sawMidCross).toBe(true)

    // Once the top of the star (+0.5) drops completely below the dissolve cutoff, the mark is hidden.
    const farBelow = poseView({ yaw: 0.6, pitch: -20 * Math.PI / 180, reach: 22, target: [0, 0, 0] }, tan)
    expect(wordmarkVisibleAbovePlane(placed, farBelow, 0)).toBe(false)
    expect(planeDissolveAtHeight(planeHeightAbove(surfacePoint(placed, 0, 0.5), farBelow, placed.up, 0))).toBe(0)
    expect(MARK_PLANE_DISSOLVE_BOT).toBeLessThan(0)
  })

  it('keeps wordmark halo fade strictly inside the SDF field bounds with generous margin (#548)', () => {
    // Bug caught: a tight FIELD_PAD or BYTE_RANGE clips the warm glow underneath the MIRA underline
    // into a hard horizontal cutoff line.
    expect(FIELD_PAD).toBeGreaterThanOrEqual(MARK_HALO_REACH + 0.05)
    expect(BYTE_RANGE).toBeGreaterThanOrEqual(FIELD_PAD)
    expect(MARK_HALO_FADE_SPAN).toBeGreaterThanOrEqual(0.15)
    // Underline bottom sits at y = -0.5; the SDF rectangle must reach at least MARK_HALO_REACH + 0.05 below it.
    expect(-0.5 - FIELD_BOUNDS[1]).toBeGreaterThanOrEqual(MARK_HALO_REACH + 0.05)
  })

  it('dissolves the midpoint-aligned logo gradually between its registry bounds, and reverses at the same tilt', () => {
    // Bug caught: the name popping out (a hard cutoff), fading in a flat framed view above the
    // solid bound, or a dissolve that does not retrace on the way back up.
    const tan = 0.62
    const samples = new Float64Array(36)
    const atPitch = (degrees: number) => {
      const view = poseView({ yaw: 0.6, pitch: degrees * Math.PI / 180, reach: 22, target: [0, 0, 0] }, tan)
      const mark = placeWordmark(7, view, { x: 0, y: 0.5, unit: 0.3 }, 10)
      const aligned = raisePlacement(mark, wordmarkRiseToViewY(mark, view, tan / 2, ASPECT, samples))
      return lobbyWordmarkWipe(aligned, view, 0)
    }
    const deg = (rad: number) => rad * 180 / Math.PI
    const original = { top: logoPlaneFadeTop.value, fade: logoPlaneFade.value }
    try {
      const bounds = () => {
        const top = logoPlaneFadeTop.value
        const clear = -deg(Math.asin(logoPlaneFade.value))
        return { top, clear }
      }
      const { top, clear } = bounds()
      // Fully solid above the bound, including a flat framed view a little above it and the selected
      // world's view (#747: the owner's flat framed Tropic view keeps the whole name).
      for (const pitch of [top + 0.5, top + 3, 20, deg(selectPitch.value)]) expect(atPitch(pitch), `${pitch} degrees`).toBe(1)
      // It dissolves through the plane, not above it (#747: slowly as the view approaches and crosses it).
      expect(clear).toBeLessThan(0)
      expect(atPitch(0)).toBeGreaterThan(0)
      expect(atPitch(0)).toBeLessThan(1)
      // Gradual between: strictly decreasing, never 0 or 1 inside the band.
      const between = [0.8, 0.6, 0.4, 0.2].map(k => clear + (top - clear) * k)
      const stages = between.map(atPitch)
      for (const [i, w] of stages.entries()) {
        expect(w, `${between[i]} degrees`).toBeGreaterThan(0)
        expect(w, `${between[i]} degrees`).toBeLessThan(1)
        if (i > 0) expect(w).toBeLessThan(stages[i - 1])
      }
      // Clear at and below the lower edge, and never back further down (no reappearance under the plane).
      for (let pitch = clear; pitch >= -40; pitch -= 0.5) expect(atPitch(pitch), `${pitch} degrees`).toBe(0)
      // Reversible: the same tilt gives the same dissolve going up as coming down.
      const path = [top + 3, ...between, clear, clear - 3]
      expect(path.slice().reverse().map(atPitch)).toEqual(path.map(atPitch).reverse())
      // Finite, bounded and never increasing on the way down at the extremes of both controls.
      for (const t of [logoPlaneFadeTop.def.min, logoPlaneFadeTop.def.max]) for (const f of [logoPlaneFade.def.min, logoPlaneFade.def.max]) {
        params.set('lobby.logo.planeFadeTop', t); params.set('lobby.logo.planeFade', f)
        const b = bounds()
        expect(b.clear).toBeLessThan(b.top)
        const descent = Array.from({ length: 25 }, (_, i) => b.top + 2 - (b.top - b.clear + 4) * i / 24).map(atPitch)
        for (const [i, w] of descent.entries()) {
          expect(Number.isFinite(w), `top ${t} fade ${f}`).toBe(true)
          expect(w).toBeGreaterThanOrEqual(0); expect(w).toBeLessThanOrEqual(1)
          if (i > 0) expect(w, `top ${t} fade ${f}`).toBeLessThanOrEqual(descent[i - 1] + 1e-12)
        }
        expect(descent[0]).toBe(1); expect(descent.at(-1)).toBe(0)
      }
    } finally {
      params.set('lobby.logo.planeFadeTop', original.top); params.set('lobby.logo.planeFade', original.fade)
    }
  })

  it('positions the overview mark halfway above the highest globe edge and holds it through a drag', () => {
    const glacial = { x: 668, y: 309, radius: 24 }
    const higherCenter = { x: 1100, y: 300, radius: 10 }
    const start = wordmarkOverviewAnchor(0, 504, [glacial, higherCenter], 132)
    expect(start).toBe(142.5)
    const target = wordmarkOverviewAnchor(0, 504, [{ ...glacial, y: 220 }, higherCenter], 132)
    expect(target).toBe(98)
    expect(followWordmarkAnchor(start, target, 1 / 30, true, false)).toBe(start)
    const released = followWordmarkAnchor(start, target, 1 / 30, false, false)
    expect(released).toBeGreaterThan(target)
    expect(released).toBeLessThan(start)
    expect(followWordmarkAnchor(start, target, 1 / 30, false, true)).toBe(target)
    expect(wordmarkOverviewAnchor(48, 190, [{ x: 40, y: 114, radius: 28 }], 64)).toBe(80)
  })

  it('starts the holographic sweep before a projected globe touches the mark and clears it at contact', () => {
    const mark = { x: 640, y: 76.5, width: 420, height: 132 }
    const wipe = (centre: number) => wordmarkGlobeWipe(mark, [{ x: 668, y: centre, radius: 24 }])
    const descent = [309, 280, 250, 232.5]
    const stages = descent.map(wipe)
    expect(stages[0]).toBe(1)
    expect(stages[1]).toBeLessThan(stages[0])
    expect(stages[2]).toBeGreaterThan(0)
    expect(stages[2]).toBeLessThan(stages[1])
    expect(stages[3]).toBe(0)
    expect(descent.slice().reverse().map(wipe)).toEqual(stages.slice().reverse())
    expect(wordmarkGlobeWipe(mark, [{ x: 400, y: 150, radius: 24 }])).toBe(1)
  })

  // Bug caught (#747, frames in 7796153390): a planet under letters the plane had already dissolved
  // took the rest of the name at once. Globes keep clear of what is still drawn, never less.
  it('keeps globes clear of the letters still drawn, not of letters the plane has dissolved', () => {
    const mark = { x: 640, y: 100, width: 300, height: 100 }
    const under = (gap: number) => [{ x: 790, y: 200 + 30 - gap, radius: 30 }]   // overlaps the box bottom by `gap`
    // Fully drawn: the original behaviour, a globe inside the box takes the name.
    expect(wordmarkDrawnShare(1)).toBe(1)
    expect(wordmarkGlobeWipe(mark, under(5), wordmarkDrawnShare(1))).toBe(0)
    expect(wordmarkGlobeWipe(mark, under(5), 1)).toBe(wordmarkGlobeWipe(mark, under(5)))
    // Part dissolved: the same globe sits under the dissolved part and leaves the rest.
    const wipe = [1, 0.8, 0.6, 0.4, 0.2, 0].find(w => wordmarkDrawnShare(w) < 0.6)!
    expect(wordmarkGlobeWipe(mark, under(5), wordmarkDrawnShare(wipe))).toBeGreaterThan(0)
    // A globe touching the letters still drawn takes them, however little is left.
    const drawnBottom = mark.y + mark.height * wordmarkDrawnShare(wipe)
    expect(wordmarkGlobeWipe(mark, [{ x: 790, y: drawnBottom + 25, radius: 30 }], wordmarkDrawnShare(wipe))).toBe(0)
    // The falloff is the whole name's: the same clearance gives the same value at any drawn share.
    const at = (drawn: number, clearance: number) => wordmarkGlobeWipe(mark, [{ x: 790, y: mark.y + mark.height * drawn + 30 + clearance, radius: 30 }], drawn)
    for (const c of [5, 20, 40]) expect(at(0.3, c)).toBeCloseTo(at(1, c), 12)
    // Nothing drawn, nothing to keep clear.
    expect(wordmarkGlobeWipe(mark, under(50), wordmarkDrawnShare(0))).toBe(1)
    // The drawn share matches the mean-grain letterform cutoff of the wide uMarkWipe dissolve: any
    // height the mean dissolve still covers is inside it, while dissolved lower letters clear globes (#747, #780).
    for (let w = 0; w <= 1.0001; w += 0.05) {
      const clamped = Math.min(1, w)
      const lowestDrawn = 0.5 - wordmarkDrawnShare(clamped)
      const wipeFront = ORIGINAL_HOLOGRAM.front.to + (ORIGINAL_HOLOGRAM.front.from - ORIGINAL_HOLOGRAM.front.to) * (1 - clamped)
      for (let y = -0.5; y <= 0.5; y += 0.01) {
        const wipeV = (y - FIELD_BOUNDS[1]) / FIELD_BOUNDS[3]
        const wipeDist = wipeV - wipeFront
        if (clamped > 0 && wipeDist > ORIGINAL_HOLOGRAM.floor) expect(y, `wipe ${clamped.toFixed(2)}`).toBeGreaterThanOrEqual(lowestDrawn - 1e-9)
      }
    }
  })

  it('sweeps the original plane dissolve through the underline, letters, star and outer field', () => {
    const coverage = (y: number, wipe: number) => planeDissolveAtHeight(y - wordmarkDissolveFront(wipe))
    const [bottom, height] = [FIELD_BOUNDS[1], FIELD_BOUNDS[3]]
    expect(coverage(bottom, 1)).toBeCloseTo(1)
    expect(coverage(-0.5, 0.5)).toBe(0)
    expect(coverage(0.5, 0.5)).toBe(1)
    expect(coverage(bottom + height, 0)).toBe(0)
  })

  it('drives the holographic dissolve right as the letters cross the galactic plane', () => {
    const halfBand = logoPlaneFade.value
    // Fully solid at and above +halfBand (including resting 20 deg and 10 deg views).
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

  it('dissolves the vertical pitch drag in one unified holographic layer with zero secondary seam or flash (#780)', async () => {
    const { readFileSync } = await import('node:fs')
    const { resolve } = await import('node:path')
    const { originalWipeSample } = await import('../../src/ui/brand/hologramBand')
    const galaxySrc = readFileSync(resolve(process.cwd(), 'src/ui/galaxy/Galaxy.ts'), 'utf8')

    // The fragment shader must drive the dissolve through uMarkWipe alone, with only a quiet
    // physical galactic-plane floor guard (no second pMask/pSeam/pSparks layer keyed on abovePlane).
    expect(galaxySrc).not.toMatch(/\bpSeam\b|\bpSparks\b|\bpMask\b|\blobbyMarkPlaneHeight\b/)
    expect(galaxySrc).toContain('wipeMask *= planeFloor;')
    expect(galaxySrc).toContain('wipeSeam *= planeFloor;')
    expect(galaxySrc).toContain('holoSparks *= planeFloor;')

    // Across a dense vertical downward and upward pitch drag (+20 deg -> -15 deg -> +20 deg),
    // the unified dissolve mask is strictly monotonic at fixed grain and never re-ignites a
    // bright seam/halo flash once the letters have dissolved.
    const tan = 0.62
    const samples = new Float64Array(36)
    const restView = poseView({ yaw: 0.6, pitch: 20 * Math.PI / 180, reach: 16.3, target: [0, 0, 0] }, tan)
    const base = placeWordmark(7, restView, { x: 0, y: 0.5, unit: 0.3 }, 10)
    const placed = raisePlacement(base, wordmarkRiseToViewY(base, restView, 0.25, ASPECT, samples))

    let prevWipe = 1
    const vSamples = [0.25, 0.5, 0.75]
    const prevMask = vSamples.map(() => 1)
    for (let deg = 20; deg >= -15; deg -= 0.5) {
      const view = poseView({ yaw: 0.6, pitch: deg * Math.PI / 180, reach: 16.3, target: [0, 0, 0] }, tan)
      const wipe = lobbyWordmarkWipe(placed, view, 0)
      expect(wipe, `pitch ${deg} deg monotonic wipe`).toBeLessThanOrEqual(prevWipe + 1e-12)
      prevWipe = wipe
      for (const [i, v] of vSamples.entries()) {
        const { mask, light } = originalWipeSample(0.5, v, 0, wipe)
        expect(mask, `pitch ${deg} deg v=${v} monotonic mask`).toBeLessThanOrEqual(prevMask[i] + 1e-12)
        prevMask[i] = mask
        // Once wipe drops near zero (e.g. -6.8 deg where the old Layer 2 flashed at 145%),
        // both mask and holographic seam glow must be strictly near zero (zero flash).
        if (wipe <= 0.08) {
          expect(mask, `pitch ${deg} deg v=${v} cleared`).toBeLessThan(0.01)
          expect(light[3], `pitch ${deg} deg v=${v} no residual flash`).toBeLessThan(0.02)
        }
      }
    }
    expect(prevWipe).toBe(0)
  })
})
