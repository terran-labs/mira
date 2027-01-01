/**
 * Regression suite for #1320: Lobby Mira logo holographic dissolve must sweep bottom-to-top
 * strictly once on one downward pan toward/through the galactic plane (zero rebound flash),
 * keep the horizontal rolling scanline / seam / sparks shader intact, and restore cleanly when
 * panning back up.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { Galaxy, chaseWipe, bodyOf, orbitalPaths } from '../../src/ui/galaxy/Galaxy'
import {
  WordmarkRig,
  poseView,
  stepWordmarkWipe,
  type WordmarkWipeState,
} from '../../src/ui/brand/wordmarkScene'
import { WORDMARK_STUDY_REST } from '../../src/ui/brand/wordmarkStudy'

function makeTestGalaxy(width = 1440, height = 900) {
  const worlds = ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'swamp', 'moon'].map(id => ({ id, seed: 1 }))
  const paths = orbitalPaths(worlds.map(world => bodyOf(world as Parameters<typeof bodyOf>[0])))
  const orbits = paths.map(path => ({ ...path, position: path.positionAt(0) }))
  const arrival = new Float32Array(orbits.length).fill(1)
  const galaxy: Galaxy = Object.assign(Object.create(Galaxy.prototype), {
    hostWidth: width,
    hostHeight: height,
    framing: [0.5, 0.5, 1] as [number, number, number],
    canvas: { width: width * 2, height: height * 2 },
    options: {
      worlds,
      safeTop: () => 12,
      logo: () => ({ box: { x: width / 2 - 140, y: 64, width: 280, height: 120 }, level: 2 }),
    },
    chosen: -1,
    flight: undefined,
    diving: false,
    dive: 0,
    markStudyBlend: WORDMARK_STUDY_REST,
    detailsPanShown: 0,
    landscapeLens: 0,
    screen: [],
    drag: null,
    pointers: new Map(),
    reduced: { matches: false },
    logo: { distanceField: { ok: true } },
    markRig: new WordmarkRig(),
    markMode: 7,
    markLift: 0,
    liftShown: 0,
    returnTo: null,
    returning: null,
    opening: null,
    present: { now: 5000 },
    markStart: 0,
    markWipe: NaN,
    overviewMarkRise: 0,
    overviewZoomScale: 1,
    markSamples: new Float64Array(36),
    selectedBiome: undefined,
    screenDetailsPan: 0,
    yaw: 0.35,
    pitch: 20 * Math.PI / 180,
    reach: 16.3,
    target: [0, 0, 0] as [number, number, number],
  })
  return { galaxy, orbits, arrival }
}

describe('lobby Mira wordmark single monotonic downward-pan wipe (#1320)', () => {
  it.each([[1440, 900], [1920, 1080], [390, 844]])('keeps the automatic view solid and centered at %i by %i', (width, height) => {
    const { galaxy, orbits, arrival } = makeTestGalaxy(width, height)
    const top = 12, limb = height * 0.3
    galaxy['wordmarkDiscs'] = () => [{ x: width / 2, y: limb + 18, radius: 18 }]
    const draw = () => {
      const view = poseView({ yaw: 0.35, pitch: galaxy['pitch'], reach: 16.3, target: [0, 0, 0] }, 0.62)
      return galaxy['stepMark'](1 / 60, true, view, top, orbits, arrival, true)
    }
    expect(draw().wipe).toBe(1)
    galaxy['selectedBiome'] = 'ice'
    galaxy['pitch'] = 0.06
    const { box, wipe } = draw()
    expect(wipe).toBe(1)
    expect(box!.y + box!.height / 2).toBeCloseTo((top + limb) / 2, 0)
    expect(box!.y).toBeGreaterThan(top)
    expect(box!.y + box!.height).toBeLessThan(limb)
    galaxy['drag'] = { id: 1, x: 40, y: 80, moved: false }
    expect(draw().wipe).toBe(1)
    galaxy['drag'].moved = true
    expect(draw().wipe).toBeLessThan(1)
    galaxy['drag'] = null
    expect(draw().wipe).toBe(1)
  })

  it('reproduces the pre-7-deg planet-clearance rebound scenario in Galaxy.stepMark with zero upward reversals and clean upward recovery', () => {
    const { galaxy, orbits, arrival } = makeTestGalaxy(1440, 900)
    const dt = 1 / 60
    const deg2rad = Math.PI / 180

    // Position the volcanic planet right beneath the wordmark's far-side bearing so that as the
    // camera tilts down from 20 deg toward 7 deg, the planet rises into the wordmark's clearance
    // band BEFORE tiltWipe leaves 1.0, then continues past as the camera crosses 7 deg -> -10 deg.
    const restPose = { yaw: 0.35, pitch: 20 * deg2rad, reach: 16.3, target: [0, 0, 0] as [number, number, number] }
    const restView = poseView(restPose, 0.62)
    galaxy['stepMark'](dt, false, restView, 12, orbits, arrival, true)

    // Place a globe directly on the logo's screen column, just below the resting wordmark box,
    // rising upward relative to the wordmark as pitch drops from 20 deg to 8 deg, then clearing.
    const restBox = galaxy['stepMark'](dt, false, restView, 12, orbits, arrival, true).box!
    expect(restBox).toBeDefined()

    // Override wordmarkDiscs to replay the exact screen geometry of a planet rising under the
    // logo before 7 deg (causing globeWipe -> 0 around 10-8 deg), staying near the lower edge as
    // tilt crosses 7 deg (where wordmarkDrawnShare used to snap clearance back to 1.0), and
    // clearing further below the plane.
    let currentPitchDeg = 20
    let lastBox = restBox
    galaxy['wordmarkDiscs'] = () => {
      // Planet top rises right into the lower quarter of the resting box around 9.5 deg -> 6 deg,
      // then moves clear below/aside as pitch goes negative.
      const box = lastBox
      const cx = box.x + box.width * 0.5
      const radius = 36
      let gapFromBoxBottom: number
      if (currentPitchDeg > 13) {
        gapFromBoxBottom = 140
      } else if (currentPitchDeg >= 6) {
        // Approaches from +140 px down to -8 px overlap between 13 deg and 8 deg, holds near bottom across 7 deg.
        const t = Math.min(1, (13 - currentPitchDeg) / 5)
        gapFromBoxBottom = 140 * (1 - t) - 8 * t
      } else if (currentPitchDeg >= 1) {
        // Clears out from underneath while still descending toward the galactic plane.
        const t = (6 - currentPitchDeg) / 5
        gapFromBoxBottom = -8 + 160 * t
      } else {
        gapFromBoxBottom = 180
      }
      return [{ x: cx, y: box.y + box.height + radius + gapFromBoxBottom, radius }]
    }

    // Active downward pan: 20 deg -> -10 deg over 1.5 s (90 frames at 60 fps).
    galaxy['drag'] = { id: 1, x: 720, y: 450, moved: true }
    const downWipes: number[] = []
    let downReversals = 0
    let maxUpwardJump = 0
    const downFrames = 90
    for (let i = 0; i <= downFrames; i++) {
      currentPitchDeg = 20 - (30 * i) / downFrames
      galaxy['pitch'] = currentPitchDeg * deg2rad
      galaxy['present'].now += dt * 1000
      const view = poseView({ yaw: 0.35, pitch: galaxy['pitch'], reach: 16.3, target: [0, 0, 0] }, 0.62)
      const res = galaxy['stepMark'](dt, false, view, 12, orbits, arrival, true)
      if (res.box) lastBox = res.box
      downWipes.push(res.wipe)
      if (i > 0) {
        const delta = res.wipe - downWipes[i - 1]
        if (delta > 1e-6) {
          downReversals++
          maxUpwardJump = Math.max(maxUpwardJump, delta)
        }
      }
    }
    // Let the ease settle at -10 deg for 1.5 s (90 frames).
    for (let i = 0; i < 90; i++) {
      galaxy['present'].now += dt * 1000
      const view = poseView({ yaw: 0.35, pitch: -10 * deg2rad, reach: 16.3, target: [0, 0, 0] }, 0.62)
      const res = galaxy['stepMark'](dt, false, view, 12, orbits, arrival, true)
      if (res.box) lastBox = res.box
      const delta = res.wipe - downWipes[downWipes.length - 1]
      if (delta > 1e-6) {
        downReversals++
        maxUpwardJump = Math.max(maxUpwardJump, delta)
      }
      downWipes.push(res.wipe)
    }

    // Strictly monotonic downward sweep: zero upward reversals, exactly 1 smooth scan from 1 -> 0.
    expect(downWipes[0]).toBe(1)
    expect(downWipes[downWipes.length - 1]).toBe(0)
    expect(downReversals, `upward reversals during downward pan (max jump ${maxUpwardJump.toFixed(4)})`).toBe(0)
    // Eased sweep passes smoothly through intermediate stages (never a hard instant pop).
    const midStages = downWipes.filter(w => w > 0.05 && w < 0.95)
    expect(midStages.length).toBeGreaterThan(15)
    // Count distinct passes through 0.5 (must be exactly 1).
    let halfCrossings = 0
    for (let i = 1; i < downWipes.length; i++) {
      if ((downWipes[i - 1] >= 0.5 && downWipes[i] < 0.5) || (downWipes[i - 1] < 0.5 && downWipes[i] >= 0.5)) {
        halfCrossings++
      }
    }
    expect(halfCrossings).toBe(1)

    // Pan back UP from -10 deg to +20 deg: must restore cleanly back to 1.0.
    const upWipes: number[] = []
    for (let i = 1; i <= 90; i++) {
      currentPitchDeg = -10 + (30 * i) / 90
      galaxy['pitch'] = currentPitchDeg * deg2rad
      galaxy['present'].now += dt * 1000
      const view = poseView({ yaw: 0.35, pitch: galaxy['pitch'], reach: 16.3, target: [0, 0, 0] }, 0.62)
      const res = galaxy['stepMark'](dt, false, view, 12, orbits, arrival, true)
      if (res.box) lastBox = res.box
      upWipes.push(res.wipe)
    }
    galaxy['drag'] = null
    // Settle at +20 deg.
    for (let i = 0; i < 120; i++) {
      galaxy['present'].now += dt * 1000
      const view = poseView({ yaw: 0.35, pitch: 20 * deg2rad, reach: 16.3, target: [0, 0, 0] }, 0.62)
      const res = galaxy['stepMark'](dt, false, view, 12, orbits, arrival, true)
      upWipes.push(res.wipe)
    }
    expect(upWipes[upWipes.length - 1]).toBe(1)
  })

  it('prevents mid-pan upward rebound in stepWordmarkWipe when a planet clears while descending, and releases cleanly on stop above plane or upward reversal', () => {
    const dt = 1 / 60
    let state: WordmarkWipeState | undefined
    const step = (tiltWipe: number, globeWipe: number, deg: number, dragging: boolean, snap = false) => {
      const res = stepWordmarkWipe(state, {
        tiltWipe,
        globeWipe,
        elevation: Math.sin(deg * Math.PI / 180),
        elapsed: dt,
        dragging,
        snap,
      }, chaseWipe)
      state = res.state
      return res
    }

    // Start settled at +20 deg.
    expect(step(1, 1, 20, false).wipe).toBe(1)

    // Pan down from 20 deg to 10 deg: planet hits logo (globeWipe drops to 0.1).
    let prev = 1
    for (let i = 1; i <= 15; i++) {
      const deg = 20 - (10 * i) / 15
      const globe = deg < 13 ? Math.max(0.1, (deg - 10) / 3) : 1
      const { wipe } = step(1, globe, deg, true)
      expect(wipe).toBeLessThanOrEqual(prev + 1e-12)
      prev = wipe
    }
    expect(prev).toBeLessThan(0.95)

    // Planet clears completely (globeWipe = 1.0) while camera keeps descending from 10 deg to 7.5 deg.
    for (let i = 1; i <= 15; i++) {
      const deg = 10 - (2.5 * i) / 15
      const { wipe } = step(1, 1, deg, true)
      expect(wipe, `must not rebound at ${deg.toFixed(2)} deg`).toBeLessThanOrEqual(prev + 1e-12)
      prev = wipe
    }

    // Stop dragging at +9 deg (well above 7 deg plane band) with clear sky: after settle window,
    // logo cleanly re-appears.
    state = undefined
    step(1, 1, 14, false)
    step(1, 0.0, 12, true)
    step(1, 0.0, 11, true)
    const afterDip = step(1, 1.0, 10, true).wipe
    expect(afterDip).toBeLessThan(1)
    // Release drag and hold still at +10 deg for 1.5 s.
    let recovered = afterDip
    for (let i = 0; i < 90; i++) {
      recovered = step(1, 1.0, 10, false).wipe
    }
    expect(recovered).toBeGreaterThan(0.95)

    // Horizontal / idle planet pass (no downward pan): eases down and back up smoothly without locking.
    state = undefined
    expect(step(1, 1, 20, false).wipe).toBe(1)
    let dipped = 1
    for (let i = 0; i < 12; i++) dipped = step(1, 0.0, 20, false).wipe
    expect(dipped).toBeLessThan(0.7)
    let restored = dipped
    for (let i = 0; i < 120; i++) restored = step(1, 1.0, 20, false).wipe
    expect(restored).toBe(1)
  })

  it('keeps the horizontal rolling scanline, glowing frontier seam, sparks, and MARK_ONLY shared uMarkWipe intact', () => {
    const galaxySrc = readFileSync(resolve(process.cwd(), 'src/ui/galaxy/Galaxy.ts'), 'utf8')
    expect(galaxySrc).toContain('holoScan = 0.5 + 0.5 * sin(markAt.y * 140.0 - uTime * 11.0);')
    expect(galaxySrc).toContain('wipeSeam = exp(-(wSeamT * wSeamT)) * wipeActive * wipeFade;')
    expect(galaxySrc).toContain('holoSparks = hermite(holoN2, 0.64, 1.0 / 0.26) * exp(-(wSparkT * wSparkT)) * wipeActive * wipeFade;')
    // No wordmarkDrawnShare(...) feedback loop in Galaxy.ts stepMark.
    expect(galaxySrc).not.toMatch(/wordmarkDrawnShare\s*\(/)
  })
})
