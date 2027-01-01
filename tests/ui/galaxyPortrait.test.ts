import { WordmarkRig, placeWordmark, wordmarkGlobeWipe, poseView, raisePlacement, wordmarkRiseToViewY } from '../../src/ui/brand/wordmarkScene'
import { ASPECT } from '../../src/ui/brand/wordmarkMesh'
import { WORDMARK_STUDY_REST } from '../../src/ui/brand/wordmarkStudy'
import { describe, expect, it } from 'vitest'
import { Galaxy, bodyOf, lobbyBannerFit, lobbyBannerFrame, lobbyDrawnPositions, lobbyFrameY, lobbyInkSunFloor, lobbyMarkInkAbove, lobbyOrbitExtent, lobbyOrbitTransform, lobbyWordmarkCenter, orbitalPaths, orbitLayout, overviewProjection, portraitBannerFitTop, restingSceneFit, sceneBottomKeyOf, shortLandscapeOrbitView, wordmarkInkTop } from '../../src/ui/galaxy/Galaxy'
import { captionBlocked, captionFadeHeld, captionKey, captionLayout, captionMove, captionOptions, captionRows, compactCaptionReturn, discClearance, preferPrevious, type CaptionOption } from '../../src/ui/galaxy/labels'
import { orbitLineOpacity } from '../../src/ui/galaxy/orbitSpacing'

describe('lobby portrait framing and subtle orbital traces', () => {
  // #747, phone QA 17 December 2026: settled close views of alpine, archipelago and the Moon had their planets
  // millions of pixels to the side. The portrait width squeeze was applied with the Sun behind the camera.
  it('applies no width squeeze when the Sun is not ahead, so a world in its close view stays where it is', () => {
    type Place = Parameters<typeof lobbyOrbitTransform>[0][number]
    const places = [
      { position: [5, 0, 0], radius: 1 }, { position: [-6, 0, 3], radius: 0.8 }, { position: [30, 0, 0], radius: 1 },
    ] as unknown as Place[]
    // A close view of the world at x = 30, from whichever side has the Sun behind the camera.
    const close = [0, Math.PI / 2, Math.PI, Math.PI * 1.5].map(yaw => poseView({ yaw, pitch: 0, reach: 2.5, target: [30, 0, 0] }, 0.62))
      .find(view => -(view.eye[0] * view.forward[0] + view.eye[1] * view.forward[1] + view.eye[2] * view.forward[2]) < 0)!
    expect(close).toBeDefined()
    const transform = lobbyOrbitTransform(places, close, 390, 844, [0.5, 0.5, 1], 390)
    expect(transform.horizontal).toBe(1)
    const drawn = lobbyDrawnPositions(places, close, transform, 1, true)
    for (const [i, p] of drawn.entries()) expect(p).toEqual(places[i].position)
    // Over the system (the lobby and a world's card) the squeeze still acts, and stays finite.
    const overview = poseView({ yaw: 0.7, pitch: 0.2, reach: 16.263, target: [0, 0, 0] }, 0.62)
    const squeezed = lobbyOrbitTransform(places, overview, 390, 844, [0.5, 0.5, 1], 390)
    expect(squeezed.horizontal).toBeGreaterThan(0); expect(squeezed.horizontal).toBeLessThanOrEqual(1)
    for (const p of lobbyDrawnPositions(places, overview, squeezed, 1, true)) for (const v of p) expect(Math.abs(v)).toBeLessThan(100)
  })

  it('vertically centers the sun on portrait and landscape screens', () => {
    expect(lobbyFrameY(390, 844)).toBe(0.5)
    expect(lobbyFrameY(744, 1133)).toBe(0.5)
    expect(lobbyFrameY(1440, 900)).toBe(0.5)
    expect(lobbyFrameY(844, 390)).toBe(0.5)
  })

  it.each([[1440, 900, 2], [1440, 900, 8], [390, 844, 8], [844, 390, 8]])('anchors the mark flush on the galactic plane at %i by %i (%i worlds)', (width, height, count) => {
    const all = [{ id: 'alpine' }, { id: 'desert' }, { id: 'archipelago' }, { id: 'volcanic' }, { id: 'mire' }, { id: 'badlands' }, { id: 'snow' }, { id: 'moon' }]
    const worlds = all.slice(0, count)
    const safe = 12
    const galaxy: Galaxy = Object.assign(Object.create(Galaxy.prototype), {
      options: { worlds, safeTop: () => safe }, hostWidth: width, hostHeight: height, framing: [0.5, 0.5, 1],
    })
    const paths = orbitalPaths(worlds.map(world => bodyOf({ ...world, seed: 1 } as Parameters<typeof bodyOf>[0])))
    const outer = paths.reduce((a, b) => a.orbit > b.orbit ? a : b)
    const system = Math.max(...paths.map(p => p.reach + p.radius))
    const rest = galaxy.freshPose()
    const view = poseView({ ...rest, reach: rest.distance, target: [0, 0, 0] }, 0.62)
    const edgeView = poseView({ ...rest, pitch: 0, reach: rest.distance, target: [0, 0, 0] }, 0.62)
    const delta = galaxy['restMarkRise'](system, { ...outer, position: outer.positionAt(0) })
    const mark = raisePlacement(placeWordmark(7, view, { x: 0, y: 0, unit: 1 }, system), delta)
    const top = Math.min(...galaxy['projectLine'](mark, view, 0.55, 8).map(p => p[1]))
    // Rest framing: safely below safeTop.
    expect(top).toBeGreaterThanOrEqual(safe)
    // Edge-on mid-dissolve at pitch = 0: bottom sits flush right on top of the y = 0 galactic plane (within 2.5 px on desktop and phone, 2 or 8 worlds).
    const edgeBottom = Math.max(...galaxy['projectLine'](mark, edgeView, -0.5, 8).map(p => p[1]))
    const planeY = height / 2
    expect(edgeBottom).toBeLessThan(planeY)
    expect(planeY - edgeBottom).toBeLessThanOrEqual(2.5)
  })


  it.each([[390, 844, 385], [375, 667, 253], [289, 625, 233]])('fits the phone scene between the notice and banner at %i by %i', (width, height, bannerTop) => {
    const top = 72, above = 105, below = 116, markHalf = 28, sunSlope = 0.1, globeRadius = 18
    const start: [number, number, number] = [0.5, 0.5, 0.89]
    const fit = (w: number, h: number, banner?: number) =>
      lobbyBannerFrame(start, w, h, top, banner, sunSlope, above, below, markHalf, globeRadius)
    const { frame, compression } = fit(width, height, bannerTop)
    const sun = height * (1 - frame[1]) - sunSlope * width * frame[2] / 2
    expect(frame[2]).toBe(start[2])
    expect(sun - (above * compression + globeRadius) * frame[2]).toBeGreaterThan(lobbyWordmarkCenter(top, sun) + markHalf)
    expect(sun + below * compression * frame[2] + Math.max(22, globeRadius * frame[2])).toBeLessThan(bannerTop)
    expect(fit(width, height).frame).toBe(start)
    expect(fit(1440, 900, bannerTop).frame).toBe(start)
  })

  // #747: a two-finger spread with a world's card open takes the camera to the zoom floor (6), inside
  // the outer orbits, where a globe's projected radius can exceed the screen. On a phone the fit once
  // put the Sun far above the screen and took the scene and the card (with its close) with it.
  it('keeps the phone fit on screen for oversized globes and at the zoom floor, and leaves the normal view room', () => {
    const bodies = ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'moon', 'swamp']
      .map(id => bodyOf({ id, seed: 1 } as Parameters<typeof bodyOf>[0]))
    const width = 390, height = 844, top = 12, bannerTop = 374, markHalf = 24
    const start: [number, number, number] = [0.5, 0.5, 1]
    const half = Math.min(width, height) / 2
    const sunOf = (fit: ReturnType<typeof lobbyBannerFrame>, slope: number) =>
      height * (1 - fit.frame[1]) - slope * Math.min(width, height) * fit.frame[2] / 2
    const onScreen = (fit: ReturnType<typeof lobbyBannerFrame>, slope: number) => {
      const sun = sunOf(fit, slope)
      expect(fit.frame.every(Number.isFinite)).toBe(true)
      expect(fit.compression).toBeGreaterThan(0)
      expect(fit.compression).toBeLessThanOrEqual(1)
      expect(sun).toBeGreaterThanOrEqual(top)
      expect(sun).toBeLessThan(bannerTop)
      return sun
    }
    const real = (distance: number, yaw: number, time: number) => {
      const view = poseView({ yaw, pitch: 0.16, reach: distance, target: [0, 0, 0] }, 0.62)
      const [above, below, globe] = lobbyOrbitExtent(orbitLayout(bodies, time, false, 'lobby-display'), view, half)
      const depth = -(view.eye[0] * view.forward[0] + view.eye[1] * view.forward[1] + view.eye[2] * view.forward[2])
      const slope = -(view.eye[0] * view.up[0] + view.eye[1] * view.up[1] + view.eye[2] * view.up[2]) / depth / view.tan
      return { slope, above, below, globe, fit: lobbyBannerFrame(start, width, height, top, bannerTop, slope, above, below, markHalf, globe) }
    }
    // Globes larger than the screen, given directly: the Sun stays between the top inset and the card,
    // and a runaway radius does not move it.
    for (const [above, below] of [[105, 116], [400, 900]]) {
      const suns = [2 * height, 1e5, 1e9].map(globe =>
        onScreen(lobbyBannerFrame(start, width, height, top, bannerTop, 0.1, above, below, markHalf, globe), 0.1))
      expect(Math.abs(suns[2] - suns[1])).toBeLessThan(1)
    }
    // The real formation at the zoom floor, across headings and moments.
    for (const yaw of [0, 1, 2, 3, 4, 5]) for (const time of [0, 37, 75, 112]) {
      const at = real(6, yaw, time)
      onScreen(at.fit, at.slope)
    }
    // The resting view: the Sun on screen, the globes' reach above it clear of the name's band, and
    // their reach below it clear of the card.
    for (const yaw of [0, 2, 4]) {
      const at = real(16.263, yaw, 0)
      const sun = onScreen(at.fit, at.slope), scale = at.fit.frame[2], c = at.fit.compression
      expect(sun - (at.above * c + at.globe) * scale).toBeGreaterThanOrEqual(top + 2 * markHalf)
      expect(sun + at.below * c * scale + Math.max(22, at.globe * scale)).toBeLessThan(bannerTop)
    }
  })

  // #747: a world's card raises the name toward the top edge on a phone; the fit reserves the name's
  // real ink (the star's tip and the letters' tops, from the path), never the glow.
  it('keeps the name\'s ink on screen above an automatic portrait card and leaves a fitting view as it was', () => {
    const ink = wordmarkInkTop()
    // The star's tip is the box's top edge; the letters' tops come next; nothing lower is read.
    expect(Math.max(...ink.map(([, y]) => y))).toBeCloseTo(0.5, 6)
    expect(Math.min(...ink.map(([, y]) => y))).toBeGreaterThan(0.3)
    expect(Math.min(...ink.map(([x]) => x))).toBeLessThan(-1)
    expect(Math.max(...ink.map(([x]) => x))).toBeGreaterThan(1)

    const ids = ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'moon', 'swamp']
    const bodies = ids.map(id => bodyOf({ id, seed: 1 } as Parameters<typeof bodyOf>[0]))
    const width = 390, height = 844, top = 12, bannerTop = 354, markHalf = 24
    const frame: [number, number, number] = [0.5, 0.5, 1]
    const system = Math.max(...orbitalPaths(bodies, false, 'lobby-display').map(p => p.reach + p.radius))
    const places = orbitLayout(bodies, 40, false, 'lobby-display')
    const view = poseView({ yaw: 0.7, pitch: 0.2, reach: 16.263, target: [0, 0, 0] }, 0.62)
    const above = (rise: number, v = view) => lobbyMarkInkAbove(raisePlacement(placeWordmark(7, v, { x: 0, y: 0, unit: 1 }, system), rise), v, width, height, frame[2])
    const sunOf = (fit: ReturnType<typeof lobbyBannerFrame>) => {
      const depth = -(view.eye[0] * view.forward[0] + view.eye[1] * view.forward[1] + view.eye[2] * view.forward[2])
      const slope = -(view.eye[0] * view.up[0] + view.eye[1] * view.up[1] + view.eye[2] * view.up[2]) / depth / view.tan
      return height * (1 - fit.frame[1]) - slope * Math.min(width, height) * fit.frame[2] / 2
    }
    const plain = lobbyBannerFit(frame, places, view, width, height, top, bannerTop, markHalf)
    // The name stands on the camera's bearing: the turn does not change its height over the Sun.
    const turned = poseView({ yaw: 2.4, pitch: 0.2, reach: 16.263, target: [0, 0, 0] }, 0.62)
    expect(above(3, turned)).toBeCloseTo(above(3), 6)
    // A name standing high enough that the plain fit cuts its ink at the top edge.
    let rise = 0
    while (sunOf(plain) - above(rise) >= top - 10 && rise < 40) rise += 0.25
    const high = above(rise)
    expect(sunOf(plain) - high).toBeLessThan(top - 10)
    const reserved = lobbyBannerFit(frame, places, view, width, height, top, bannerTop, markHalf, high)
    expect(reserved.frame.every(Number.isFinite)).toBe(true)
    expect(reserved.compression).toBeGreaterThan(0)
    expect(reserved.compression).toBeLessThanOrEqual(1)
    expect(sunOf(reserved) - high).toBeGreaterThanOrEqual(top)
    expect(sunOf(reserved)).toBeLessThan(bannerTop)
    // A name already below the top edge: the fit is exactly the one without the reserve.
    const low = above(0)
    expect(sunOf(plain) - low).toBeGreaterThanOrEqual(top)
    expect(lobbyBannerFit(frame, places, view, width, height, top, bannerTop, markHalf, low)).toEqual(plain)
  })

  // #747: on a phone, the selection's ease starts at the overview's steeper tilt, where the name held
  // over the Sun stands higher than the fit reserved for the settled tilt; its top left the screen for
  // about half a second (390x844 Glacial). The applied framing keeps the ink in, and lands on the goal.
  it('keeps the name\'s ink on screen through an automatic portrait ease and lands on the settled fit', () => {
    const bodies = ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'moon', 'swamp']
      .map(id => bodyOf({ id, seed: 1 } as Parameters<typeof bodyOf>[0]))
    const width = 390, height = 844, top = 12, bottom = 354 - 6
    const system = Math.max(...orbitalPaths(bodies, false, 'lobby-display').map(p => p.reach + p.radius))
    const inkAt = (pitch: number, rise: number) => {
      const view = poseView({ yaw: 0.7, pitch, reach: 16.263, target: [0, 0, 0] }, 0.62)
      return lobbyMarkInkAbove(raisePlacement(placeWordmark(7, view, { x: 0, y: 0, unit: 1 }, system), rise), view, width, height, 1)
    }
    const rise = 3, settled = 0.17, inkGoal = inkAt(settled, rise)
    // A steeper tilt stands the name higher over the Sun: what the settled reserve does not price.
    expect(inkAt(0.48, rise)).toBeGreaterThan(inkGoal)
    // A fit that just clears the name at the settled tilt, and a Sun easing down onto it from above.
    const goalSun = top + inkGoal + 4
    let previous: { sun: number; eased: number; inkLive: number } | undefined
    for (let k = 0; k <= 40; k++) {
      const t = k / 40, pitch = 0.48 + (settled - 0.48) * t, inkLive = inkAt(pitch, rise)
      const eased = goalSun - 60 * (1 - t) * (1 - t)
      const sun = lobbyInkSunFloor(eased, goalSun, top, bottom, inkLive, inkGoal)
      // Never raises the Sun, keeps the ink at or below the top, never reaches the card.
      expect(sun).toBeGreaterThanOrEqual(eased)
      expect(sun - inkLive).toBeGreaterThanOrEqual(top - 1e-9)
      expect(sun).toBeLessThanOrEqual(bottom)
      // Continuous through intermediate tilts: with the bounds fixed, a max and min of the two moving
      // inputs cannot step further than the larger of their own steps.
      if (previous) expect(Math.abs(sun - previous.sun)).toBeLessThanOrEqual(
        Math.max(Math.abs(eased - previous.eased), Math.abs(inkLive - previous.inkLive)) + 1e-9)
      previous = { sun, eased, inkLive }
    }
    // Landed: tilt and framing on the goal, nothing asked of it.
    expect(lobbyInkSunFloor(goalSun, goalSun, top, bottom, inkGoal, inkGoal)).toBe(goalSun)
    // A settled fit that cuts the name anyway is never made worse on the way, and never pushed into the card.
    const cutSun = top + inkGoal - 20
    const way = lobbyInkSunFloor(cutSun - 30, cutSun, top, bottom, inkAt(0.4, rise), inkGoal)
    expect(way - inkAt(0.4, rise)).toBeCloseTo(cutSun - inkGoal, 6)
    expect(lobbyInkSunFloor(0, 200, top, bottom, 10_000, 10)).toBe(bottom)
  })

  // #747: on a phone the card's centring used a scene bottom projected with the overview framing still
  // drawn at the tap, then stepped up about 21 px when the ease landed and the portrait fit had raised
  // the scene. A new selection keeps one pending report until the card is measured, then reports the
  // landing fit once.
  it('reports the landing scene bottom once for a new portrait selection, after the card is measured', () => {
    const worlds = ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'moon', 'swamp'].map(id => ({ id, seed: 1 }))
    const bodies = worlds.map(world => bodyOf(world as Parameters<typeof bodyOf>[0]))
    const width = 390, height = 844, top = 12, bannerTop = 374
    const pose = { yaw: 0.7, pitch: 0.17, distance: 16.263 }
    const reported: (number | undefined)[] = []
    const make = (extra: object = {}): Galaxy => Object.assign(Object.create(Galaxy.prototype), {
      options: { worlds, onSceneBottom: (y: number | undefined) => reported.push(y) },
      hostWidth: width, hostHeight: height, orbitClock: 40, framing: [0.5, 0.5, 1], orbitCompression: 1,
      selectedBiome: 'ice', selectionPose: pose, selectionManual: false, sceneBottomPending: true,
      returnTo: { framing: true }, pendingEase: undefined, ...extra,
    })
    const view = poseView({ ...pose, reach: pose.distance, target: [0, 0, 0] }, 0.62)
    const places = orbitLayout(bodies, 40, false, 'lobby-display')
    // The landing framing as the frame's goal builds it: the card fit, then its details pan.
    const fit = lobbyBannerFit([0.5, 0.5, 1], places, view, width, height, top, bannerTop, 24)
    const galaxy = make()
    const details = galaxy['detailsPan'](fit.frame, places, view, bannerTop, top, fit.compression, false)
    const landing = { framing: [fit.frame[0], fit.frame[1] + details.pan / height, fit.frame[2]] as const, compression: fit.compression }
    // Mid ease, eligible but not yet measured: nothing reported, still pending.
    expect(galaxy['settlePendingSceneBottom'](true, undefined)).toBe(false)
    expect(reported).toEqual([])
    // Measured: one report, from the landing fit.
    expect(galaxy['settlePendingSceneBottom'](true, () => landing)).toBe(true)
    // Later frames: nothing more.
    expect(galaxy['settlePendingSceneBottom'](true, () => landing)).toBe(false)
    expect(reported.length).toBe(1)
    // It is the bottom the landed view reports, with every globe drawn there still inside it.
    const landed = make({ framing: landing.framing, orbitCompression: landing.compression })
    landed['reportSceneBottom'](pose)
    expect(reported[0]).toBe(reported[1])
    const { project, sun } = overviewProjection(view, { width, height, frame: landing.framing })
    for (const place of places) {
      const disc = project(place.position, place.radius)
      if (disc.visible) expect(reported[0]!).toBeGreaterThanOrEqual(sun.y + (disc.y - sun.y) * landing.compression + disc.radius)
    }
    // Dropped without a report: a manual move, deselection, leaving the portrait card layout, and a view at
    // rest before any measurement (reduced motion's snap, or a card never measured).
    for (const [extra, eligible] of [[{ selectionManual: true }, true], [{ selectedBiome: undefined }, true], [{}, false],
      [{ returnTo: null }, true]] as const) {
      const other = make(extra)
      reported.length = 0
      expect(other['settlePendingSceneBottom'](eligible, undefined)).toBe(false)
      expect(other['settlePendingSceneBottom'](true, () => landing)).toBe(false)
      expect(reported).toEqual([])
    }
  })

  it.each([
    { action: 'reduced-motion first open', drawnBottom: 348.27929824871467 },
    { action: 'normal-motion direct switch', drawnBottom: 334.48755035320085 },
  ])('holds the portrait fit through the recorded loading resize on $action', ({ drawnBottom }) => {
    const settledTop = 507.421875, loadingTop = 455.421875
    expect(portraitBannerFitTop(settledTop, drawnBottom, settledTop)).toBe(settledTop)
    expect(portraitBannerFitTop(settledTop, drawnBottom, loadingTop)).toBe(settledTop)
    expect(portraitBannerFitTop(settledTop, drawnBottom, drawnBottom - 24)).toBe(drawnBottom - 24)
  })

  it('carries the most recently applied fit into a direct switch and releases it on close', () => {
    const galaxy: Galaxy = Object.create(Galaxy.prototype)
    galaxy.selectBiome('volcanic')
    // The Fire card needed to reframe when its content reached the globe area.
    galaxy['portraitBannerFit'] = { targetTop: 507, appliedTop: 300 }
    galaxy.selectBiome('alpine')
    expect(galaxy['portraitBannerFit']?.targetTop).toBe(300)
    galaxy.selectBiome(undefined)
    expect(galaxy['portraitBannerFit']).toBeUndefined()
  })

  it.each([1, 7])('aligns placement %i to the midpoint in the projected live camera', mode => {
    const galaxy: Galaxy = Object.assign(Object.create(Galaxy.prototype), {
      hostWidth: 390, hostHeight: 844, framing: [0.5, 0.61, 0.96],
    })
    const view = poseView({ yaw: 0.48, pitch: 0.29, reach: 40, target: [1, 2, 0] }, 0.62)
    const base = placeWordmark(mode, view, { x: 0, y: 0.4, unit: 0.2 }, 25)
    const [sun] = galaxy['projectLine']({ ...base, centre: [0, 0, 0], right: [0, 0, 0], up: [0, 0, 0], shape: { ...base.shape, kind: 0 } }, view, 0, 1)
    const goal = lobbyWordmarkCenter(18, sun[1])
    const slope = (844 * (1 - 0.61) - goal) / (390 * 0.96 / 2) * view.tan
    const placed = raisePlacement(base, wordmarkRiseToViewY(base, view, slope, ASPECT, new Float64Array(36)))
    const top = Math.min(...galaxy['projectLine'](placed, view, 0.5, 8).map(point => point[1]))
    const bottom = Math.max(...galaxy['projectLine'](placed, view, -0.5, 8).map(point => point[1]))
    expect((top + bottom) / 2).toBeCloseTo(goal, 2)
  })

  it('returns an off-axis caption to a clear vertical anchor without suppressing the side fallback', () => {
    const world = { id: 'alpine', x: 180, y: 190, radius: 24, visible: true, depth: 10 }
    const metrics = { scale: 1, name: { width: 54, height: 18 }, biome: { width: 40, height: 9 } }
    const options = captionOptions(world, metrics, { width: 360, height: 480, blockers: [] }, [world])
    const previous = options.find(option => option.anchor === 'right')!
    expect(previous).toBeDefined()
    const slots = [{ id: world.id, options, priority: 0 }]
    const preferred = preferPrevious(slots, new Map([[world.id, captionKey(previous)]]))
    const positioned = captionLayout(preferred).get(world.id)!
    expect(['above', 'below']).toContain(positioned.anchor)
    const sideOnly = options.filter(option => option.anchor === 'left' || option.anchor === 'right')
    const fallback = preferPrevious([{ ...slots[0], options: sideOnly }], new Map([[world.id, captionKey(previous)]]))
    expect(captionLayout(fallback).get(world.id)?.anchor).toBe('right')
  })

  it('keeps a reachable Desert name beside the globe when neighboring discs block its usual anchors', () => {
    const desert = { id: 'desert', x: 118.148, y: 419.473, radius: 10.661, depth: 20, visible: true }
    // Only Desert's bounds were logged by the browser. These neighbors model the narrow
    // opening beside its lower limb without pretending to reproduce the missing frame.
    const neighbors = [[70, 432, 12], [154, 435, 13], [118, 392, 7], [81, 394, 8], [154, 392, 8]]
      .map(([x, y, radius], i) => ({ id: String(i), x, y, radius, depth: 19, visible: true }))
    for (const neighbor of neighbors) {
      expect(Math.hypot(neighbor.x - desert.x, neighbor.y - desert.y)).toBeGreaterThan(neighbor.radius + desert.radius)
    }
    const options = captionOptions(desert, {
      scale: 1, name: { width: 30, height: 12 }, biome: { width: 30, height: 12 },
    }, { width: 390, height: 844, blockers: [] }, [desert, ...neighbors])
    const caption = captionLayout([{ id: desert.id, options, priority: 0 }]).get(desert.id)
    expect(caption).toBeDefined()
    const { box, content, inline, blockEnd } = caption!
    const name = { width: 30, height: 12 }
    const [ink] = captionRows(box, content === 'full' ? [name, { width: 30, height: 12 }] : [name], inline, blockEnd)
    expect(ink.left).toBeGreaterThanOrEqual(0)
    expect(ink.right).toBeLessThanOrEqual(390)
    expect(ink.top).toBeGreaterThanOrEqual(0)
    expect(ink.bottom).toBeLessThanOrEqual(844)
    expect(discClearance(ink, desert)).toBeLessThanOrEqual(name.height)
    for (const disc of [desert, ...neighbors]) expect(discClearance(box, disc)).toBeGreaterThan(1)
  })

  it('returns both suppressed names in the recorded phone layout when compact ink and hit boxes clear', () => {
    const discs = ([
      ['volcanic', 197.494, 448.583, 12.643, 11.372],
      ['desert', 118.149, 419.487, 10.661, 14.751],
      ['alpine', 25.858, 423.045, 10.476, 15.012],
      ['archipelago', 340.457, 472.516, 14.360, 10.013],
      ['ice', 129.665, 372.916, 3.755, 23.233],
      ['moon', 38.321, 419.063, 4.726, 15.919],
      ['swamp', 187.374, 396.412, 10.261, 18.527],
    ] as const).map(([id, x, y, radius, depth]) => ({ id, x, y, radius, depth, visible: true }))
    const sun = { x: 195, y: 422, radius: 7.8, depth: 13.849 }
    const space = { width: 390, height: 844, blockers: [
      { left: 99.018, top: 179.066, right: 290.982, bottom: 242.934 },
      { left: 318, top: 790, right: 380, bottom: 834 },
      { left: 156.602, top: 796.859, right: 233.398, bottom: 827.141 },
    ] }
    const visibleCaptions: CaptionOption[] = [
      { content: 'name', box: { left: 157.375, top: 469.6, right: 276.025, bottom: 508 } },
      { content: 'full', box: { left: 94.084, top: 331.7, right: 165.116, bottom: 363.7 } },
      { content: 'name', box: { left: 199.358, top: 352.1, right: 274.042, bottom: 384.26 } },
    ]
    const planned = new Map(visibleCaptions.map((option, i) => [['volcanic', 'ice', 'swamp'][i], option] as const))
    const drawn = visibleCaptions.map(({ box }) => box)
    for (const [id, scale, nameWidth, biomeWidth] of [
      ['desert', 1.38, 103.625, 31],
      ['archipelago', 1.76, 63.453125, 56.296875],
    ] as const) {
      const disc = discs.find(place => place.id === id)!
      const name = { width: nameWidth, height: 11.984375 }
      const options = captionOptions(disc, { scale, name, biome: { width: biomeWidth, height: 10 } }, space, discs, sun)
      const isDrawnBlocked = (box: CaptionOption['box']) => captionBlocked(box, drawn, 0)
      const returned = compactCaptionReturn(id, options, planned, isDrawnBlocked)
      expect(returned, id).toBeDefined()
      const { box, inline, blockEnd } = returned!
      const [ink] = captionRows(box, [{ width: name.width * scale, height: name.height * scale }], inline, blockEnd)
      expect(captionBlocked(box, space.blockers)).toBe(false)
      expect(isDrawnBlocked(box)).toBe(false)
      for (const globe of [...discs, sun]) expect(discClearance(box, globe)).toBeGreaterThan(1)
      expect(discClearance(ink, disc)).toBeLessThanOrEqual(name.height * scale)
      expect(ink.left).toBeGreaterThanOrEqual(0)
      expect(ink.right).toBeLessThanOrEqual(space.width)
      expect(ink.top).toBeGreaterThanOrEqual(0)
      expect(ink.bottom).toBeLessThanOrEqual(space.height)
      expect(compactCaptionReturn(id, [returned!], new Map([['neighbour', returned!]]), () => false)).toBeUndefined()
      expect(compactCaptionReturn(id, [returned!], new Map(), area => captionBlocked(area, [box], 0))).toBeUndefined()
      planned.set(id, returned!)
    }
  })

  it('fades an anchor change in place even when the new choice changes mid-fade', () => {
    expect(captionMove(false, true)).toBe('follow')
    expect(captionMove(true, true)).toBe('fade')
    expect(captionMove(false, true, 1)).toBe('fade')
    expect(captionMove(true, true, 0)).toBe('reanchor')
    expect(captionMove(true, false, 100)).toBe('reanchor')
  })

  it('lets a name finish a fade that slow frames drew late, and frees its place once it is gone', () => {
    const held: { until: number; blockUntil: number; underHalf?: boolean } = { until: 400, blockUntil: 220 }
    captionFadeHeld(held, 230, .7) // still over half: neighbours wait, and so does its own end
    expect(held.blockUntil).toBeGreaterThan(230)
    expect(held.until).toBe(400)
    captionFadeHeld(held, 410, .3) // under half, still seen: it goes on fading, neighbours may come
    expect(captionMove(true, true, held.until - 410)).toBe('fade')
    expect(held.blockUntil).toBeLessThan(410)
    captionFadeHeld(held, 470, 0)
    expect(captionMove(true, true, held.until - 470)).toBe('reanchor')
  })

  // #747: a world's card open across a rotation. The name's height above the Sun is found at the
  // overview's rest and held while a world is selected; carried over from the other layout it stood
  // the name off a landscape screen. The resize marks it stale and stepMark replaces it once: in
  // portrait from the overview's rest, into the short landscape rail against the rail's drawn globes.
  it.each([[390, 844, 844, 390], [844, 390, 390, 844]])('replaces the held name height when a card rotates from %i by %i', (w0, h0, w1, h1) => {
    const worlds = ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'swamp', 'moon'].map(id => ({ id, seed: 1 }))
    const paths = orbitalPaths(worlds.map(world => bodyOf(world as Parameters<typeof bodyOf>[0])))
    const orbits = paths.map(path => ({ ...path, position: path.positionAt(0) }))
    const arrival = new Float32Array(orbits.length).fill(1)
    const short = (w: number, h: number) => w > h && h <= 480
    // The short landscape layout supplies its frame and rail (Shell); a portrait card fit lowers the Sun.
    const cardFrame = (w: number, h: number): [number, number, number] => short(w, h) ? [0.2761, 0.408, 1.0156] : [0.5, 0.7774, 1]
    const layout = (w: number, h: number) => ({
      hostWidth: w, hostHeight: h, framing: cardFrame(w, h), canvas: { width: w * 3, height: h * 3 },
      options: { worlds, safeTop: () => 12, logo: () => ({ box: { x: w / 2 - 110, y: 20, width: 220, height: 52 }, level: 1 }),
        ...(short(w, h) ? { landscapeSky: () => ({ top: 8, width: Math.round(w * 0.56) }), frame: () => [0.2761, 0.4163, 1.0156] } : {}) },
    })
    const galaxy: Galaxy = Object.assign(Object.create(Galaxy.prototype), layout(w0, h0), {
      chosen: -1, flight: false, diving: false, dive: 0, markStudyBlend: WORDMARK_STUDY_REST, detailsPanShown: 0, landscapeLens: 0, screen: [],
      drag: null, pointers: new Map(), reduced: { matches: false }, logo: { distanceField: { ok: true } }, markRig: new WordmarkRig(),
      markLift: 0, liftShown: 0, returnTo: null, returning: null, opening: false, present: { now: 0 }, markStart: null, markWipe: NaN,
      overviewMarkRise: 0, overviewZoomScale: 1, markSamples: new Float64Array(36), selectedBiome: 'volcanic', screenDetailsPan: 0,
      selectionPose: { yaw: 0.25, pitch: 0.16, distance: 16.3 },
      yaw: 0.25, pitch: 0.16, reach: 16.3, target: [0, 0, 0],
    })
    const step = (settled = true) => {
      const pose = { yaw: galaxy['yaw'] as number, pitch: galaxy['pitch'] as number, reach: galaxy['reach'] as number, target: [0, 0, 0] as [number, number, number] }
      const view = short(galaxy['hostWidth'], galaxy['hostHeight']) ? shortLandscapeOrbitView(pose) : poseView(pose, 0.62)
      return galaxy['stepMark'](1 / 60, false, view, 12, orbits, arrival, settled)
    }
    // A selection in the first layout holds the height found there.
    step()
    const held = galaxy['overviewMarkRise'] as number
    expect(Number.isFinite(held) && held !== 0).toBe(true)
    // The rotation, as the resize callback leaves it: the new size, and the height marked stale.
    // The short landscape rail draws its globes around the Sun through the lens (Galaxy.screen): these
    // stand in for them, the highest edge 195 px down a 390 px screen.
    const rail = [[233, 265, 14], [180, 215, 12], [280, 205, 10], [120, 250, 9], [350, 240, 11], [420, 228, 8]]
      .map(([x, y, radius]) => ({ x, y, radius, visible: true }))
    Object.assign(galaxy, layout(w1, h1), { markRiseLayoutStale: true, landscapeLens: short(w1, h1) ? 1 : 0, screen: short(w1, h1) ? rail : [] })
    // The framing creeps every frame as the view follows the formation, settled all the while.
    const creep = () => { const f = galaxy['framing'] as [number, number, number]; galaxy['framing'] = [f[0], f[1] - 2e-7, f[2]] }
    let rotated = step()
    if (short(w1, h1)) {
      // Into the rail: not on the frame the new size first draws (the rail's globes are last frame's),
      // nor while the framing still eases, but on the first frame with both.
      expect(galaxy['markRiseLayoutStale']).toBe(true)
      creep(); step(false)
      expect(galaxy['markRiseLayoutStale']).toBe(true)
      // The rotation's re-check chose a steeper tilt: its framing ease still carries the view there, with
      // the rail ready and the framing settled. The moving pitch is not the player's: still stale.
      galaxy['selectionPose'] = { yaw: 0.25, pitch: 0.2, distance: 16.3 }
      galaxy['returnTo'] = { start: 0, from: { yaw: 0.25, pitch: 0.16, distance: 16.3 }, to: { yaw: 0.25, pitch: 0.2, distance: 16.3 }, target: [0, 0, 0], reach: 16.3, framing: true }
      creep(); step()
      expect(galaxy['markRiseLayoutStale']).toBe(true)
      // Landed: solved on this frame, in the view it landed on.
      galaxy['returnTo'] = null; galaxy['pitch'] = 0.2
      creep(); rotated = step()
    }
    const solved = galaxy['overviewMarkRise'] as number
    expect(galaxy['markRiseLayoutStale']).toBe(false)
    expect(Math.abs(solved - held)).toBeGreaterThan(1e-6)
    // Usable in the new layout: the drawn name sits on screen.
    for (const box of [rotated.box!]) {
      expect(box.y + box.height / 2).toBeGreaterThan(0)
      expect(box.y + box.height / 2).toBeLessThan(h1)
      expect(box.x + box.width / 2).toBeGreaterThan(0)
      expect(box.x + box.width / 2).toBeLessThan(w1)
    }
    // Into the rail: the whole name stands clear of the globes, so their wipe leaves it drawn in full.
    if (short(w1, h1)) {
      const box = rotated.box!
      // The box's top is the star's tip (7799835075): the whole name, star included, on screen.
      expect(box.y).toBeGreaterThanOrEqual(0)
      expect(box.y + box.height).toBeLessThan(195)
      expect(wordmarkGlobeWipe(box, rail)).toBe(1)
    }
    // A manual turn and tilt hold the newly solved height in the world.
    galaxy['selectionManual'] = true
    for (let frame = 0; frame < 30; frame++) { galaxy['yaw'] = 0.25 - 0.002 * frame; galaxy['pitch'] = 0.16 + 0.001 * frame; creep(); step() }
    expect(galaxy['overviewMarkRise']).toBe(solved)
  })

  // #747: at rest the open card's scene edge is measured at the frame's goal fit, so the live framing
  // easing toward that goal does not step the card; a real change of the goal still moves it.
  it('keeps the card on its settled scene edge while the framing catches up, and follows a new goal', () => {
    const key = (fit: { framing: readonly number[]; compression: number }) => sceneBottomKeyOf(390, 844, fit.framing as [number, number, number], fit.compression)
    const goal = { framing: [0.5, 0.78, 1] as [number, number, number], compression: 0.8 }
    const easing = [{ framing: [0.5, 0.77, 1] as [number, number, number], compression: 0.79 }, { framing: [0.5, 0.776, 1] as [number, number, number], compression: 0.797 }]
    // The automatic portrait card: one key for every step of the ease, the goal's own.
    const keys = easing.map(live => key(restingSceneFit(true, goal, live)))
    expect(new Set(keys).size).toBe(1)
    expect(keys[0]).toBe(key(goal))
    // The goal itself moving (the card grew, the screen changed) is reported.
    const moved = { framing: [0.5, 0.79, 1] as [number, number, number], compression: 0.8 }
    expect(key(restingSceneFit(true, moved, easing[1]))).not.toBe(keys[0])
    // Anything else (a manual view, other layouts) keeps measuring the framing drawn.
    expect(key(restingSceneFit(false, goal, easing[0]))).not.toBe(key(restingSceneFit(false, goal, easing[1])))
  })

  it('restores the subtle original orbital trace opacity', () => {
    expect(orbitLineOpacity.def.default).toBe(0.1)
  })

  // #747 (7801815818): the first card reveal crossed Glacial while the globe still rose through the lifted
  // card's top. The hold releases once, when the selected globe's drawn limb clears the drawn card top,
  // and on every exit; an unmeasured top is not taken as clear while the view still eases.
  it('holds a first portrait reveal while the selected globe crosses the card, and releases it once', () => {
    const view = poseView({ yaw: 0, pitch: 0, reach: 10, target: [0, 0, 0] }, 0.62)
    const place = { position: [0, 0.5, 0] as [number, number, number], radius: 0.4 }
    const disc = overviewProjection(view, { width: 390, height: 844, frame: [0.5, 0.5, 1] }).project(place.position, place.radius)
    const bottom = disc.y + disc.limb
    let top: number | undefined = bottom - 4
    const rig = () => Object.assign(Object.create(Galaxy.prototype), {
      selectedBiome: 'ice', options: { bannerDrawnTop: () => top }, hostWidth: 390, hostHeight: 844, framing: [0.5, 0.5, 1],
      reduced: { matches: false }, active: true, returnTo: { framing: true }, selectionManual: false, followCancelled: false,
      screen: [{ id: 'ice', visible: true }], revealHold: null, wake: 0,
    }) as Galaxy
    const step = (g: Galaxy) => g['stepRevealHold']([place] as never, view)
    // Crossing, then clearing: one release, nothing after.
    let g = rig(), released = 0
    expect(g.holdFirstReveal(() => released++)).toBe(true)
    step(g); step(g)
    expect(released).toBe(0)
    top = bottom + 1
    step(g); step(g)
    expect(released).toBe(1)
    expect(g['revealHold']).toBeNull()
    // Unmeasured card top: held while easing, released when the ease ends.
    top = undefined; g = rig(); released = 0
    g.holdFirstReveal(() => released++); step(g)
    expect(released).toBe(0)
    Object.assign(g, { returnTo: null }); step(g)
    expect(released).toBe(1)
    // Each exit releases once: the ease ends with the globe still in the way, the globe not drawn,
    // manual control, another selection.
    for (const exit of [{ returnTo: null }, { screen: [{ id: 'ice', visible: false }] }, { selectionManual: true }, { selectedBiome: 'alpine' }]) {
      top = bottom - 4; g = rig(); released = 0
      g.holdFirstReveal(() => released++)
      Object.assign(g, exit); step(g); step(g)
      expect(released, JSON.stringify(exit)).toBe(1)
    }
    // Never held: landscape, reduced motion, no ease under way, manual control.
    for (const no of [{ hostWidth: 844, hostHeight: 390 }, { reduced: { matches: true } }, { returnTo: null }, { selectionManual: true }]) {
      g = Object.assign(rig(), no)
      expect(g.holdFirstReveal(() => {}), JSON.stringify(no)).toBe(false)
    }
  })

  // #747 (7802334814): only the galaxy's confirmed pointer pick may hold the first card reveal. The pick
  // (from the globe, or a tap that began on a caption) tells onTap it was a pointer; every other route
  // into activate (a caption's keyboard click, the gamepad, the world keys) does not.
  it('tells onTap a pointer pick apart from keyboard, gamepad and programmatic activation', () => {
    const taps: [string, boolean | undefined][] = []
    const rig = (drag: object) => Object.assign(Object.create(Galaxy.prototype), {
      options: { onTap: (id: string, pointer?: boolean) => { taps.push([id, pointer]); return true } },
      pointers: new Map([[1, { x: 100, y: 100 }]]), drag: { id: 1, x: 100, y: 100, moved: false, ...drag }, skipped: null,
      reduced: { matches: false }, pointAt: () => {}, twinTarget: () => undefined, pointerTarget: () => 'ice',
    }) as Galaxy
    const up = { pointerType: 'touch', pointerId: 1, clientX: 101, clientY: 101, timeStamp: 0 } as PointerEvent
    // A tap on the globe, and one that began on a caption: pointer picks.
    rig({})['up'](up, true)
    const canvas = {}
    const caption = Object.assign(rig({ caption: true, target: 'ice' }), { canvas })
    const doc = globalThis.document
    Object.assign(globalThis, { document: { elementFromPoint: () => canvas } })
    try { caption['up'](up, true) } finally { Object.assign(globalThis, { document: doc }) }
    // The routes that call activate directly: not pointer picks.
    rig({}).activate('ice')
    expect(taps).toEqual([['ice', true], ['ice', true], ['ice', false]])
  })
})
