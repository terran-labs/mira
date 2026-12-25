import { describe, expect, it, vi } from 'vitest'
import { LOBBY_MARK_PLANE_APPROACH, lobbyMarkPlaneHeight, MARK_GLOBE_CLEARANCE, placeWordmark, planeDissolveAtHeight, poseView, raisePlacement } from '../../src/ui/brand/wordmarkScene'
import { params } from '../../shared/params'
import { detailsPanShare, lobbyDetailsBalancePan, lobbyDetailsPan, lobbyDetailsWordmarkY, lobbyZoom, lobbyZoomPortrait, selectSeatAngle, selectSeatOther, selectSeatSpeed, selectYawMax } from '../../src/ui/galaxy/cameraRest'
import { orbitGapTaper, orbitInnerRadius, orbitMinGap, orbitOuterTightness, ringGap, ringInnerGap, ringInnerRadius, ringMoonRoom, ringTaper, ringTilt } from '../../src/ui/galaxy/orbitSpacing'
import { LOBBY_ORBIT_PERIOD } from '../../src/ui/galaxy/motionStudy'
import { arrivalPose, balanceLobbyMoonLanes, bodyOf, Galaxy, LOBBY_FOLLOW_RATE, lobbyBannerFit, lobbyDrawnPositions, lobbyOrbitTransform, chooseLobbyOverviewPose, compactLandscapeSky, compressLobbyOrbitPoint, chooseFollowHeading, fitDistance, followHeadingSearch, GALAXY_MAX, LOBBY_FOLLOW_MAX_PITCH, LOBBY_PAIR_MIN_GAP, lobbyLapGaps, LobbyOrbitMotion, LobbyOverviewOffsets, lobbyBannerFrame, lobbyOrbitExtent, lobbyOrbitWidthCompression, openingDistance, orbitalPaths, orbitLayout, orbitShape, overviewProjection, pickLobbyTarget, portraitLobbyArrival, selectedWorldPose, separateLobbyDiscs, shortLandscapeOrbitView, worldRadius, type OrbitBody, type OrbitPlace } from '../../src/ui/galaxy/Galaxy'
import { captionBlocked, captionOptions } from '../../src/ui/galaxy/labels'
import { lobbyOrbitPlanets, ORDINARY_BODY, PLANETS } from '../../src/world/planets'

const recipeBodies: OrbitBody[] = PLANETS.map(recipe => ({ ...(recipe.body ?? ORDINARY_BODY), id: recipe.id }))
type PlanetBody = OrbitBody
/** The angle between two directions from the sun. */
const between = (a: number[], b: number[]) => Math.acos(Math.min(1, (a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / Math.hypot(...a) / Math.hypot(...b)))
/** Systems to try: the real recipes, then mixes of sizes and heats, for every count. */
function systems(): PlanetBody[][] {
  const all: PlanetBody[][] = [recipeBodies, [...recipeBodies, { size: 1, heat: 0.95 }]]
  for (let count = 1; count <= GALAXY_MAX; count++) {
    all.push(Array.from({ length: count }, (_, i) => ({ size: 0.3 + ((i * 7) % 11) * 0.12, heat: ((i * 5) % 9) / 9 })))
    all.push(Array.from({ length: count }, () => ({ size: 1.6, heat: 0.5 })))   // the largest worlds, all the same heat
    all.push(recipeBodies.slice(0, count))
  }
  return all
}
/** Perihelion and apoapsis bound the center at every phase, independently of plane tilt. */
function laneGaps(bodies: PlanetBody[], view?: 'lobby'): number[] {
  const places = orbitLayout(bodies, 0, false, view)
  const shells = places.flatMap((planet, i) => {
    if (planet.parent !== undefined) return []
    const span = Math.max(planet.radius, ...places.filter(moon => moon.parent === i).map(moon =>
      Math.hypot(...moon.position.map((v, k) => v - planet.position[k])) + moon.radius))
    const e = planet.path!.eccentricity
    return [{ inner: planet.orbit * (1 - e) - span, outer: planet.orbit * (1 + e) + span }]
  }).sort((a, b) => a.inner - b.inner)
  return shells.slice(1).map((shell, i) => shell.inner - shells[i].outer)
}

/** The former packing recurrence is the compatibility reference for the outer camera and silhouette. */
function referenceOuterOrbit(bodies: PlanetBody[]) {
  const planets = bodies.filter(body => body.parent === undefined || !bodies.some(parent =>
    parent.id === body.parent && parent.parent === undefined)).sort((a, b) => b.heat - a.heat)
  let reach = 0, orbit = 0, eccentricity = 0
  for (const [lane, body] of planets.entries()) {
    const radius = worldRadius(body.size)
    const moons = bodies.filter(moon => body.id !== undefined && moon.parent === body.id)
    const span = Math.max(radius, ...moons.map((moon, k) => {
      const moonRadius = worldRadius(moon.size)
      return radius + 2 * moonRadius + Math.max(0.16, radius * 0.4) + k * 0.6
    }))
    eccentricity = orbitShape(lane).eccentricity
    orbit = (lane === 0 ? 1.4 : reach + span + 0.08) / (1 - eccentricity)
    reach = orbit * (1 + eccentricity) + span
  }
  return { orbit, eccentricity, reach }
}

describe('galaxy layout', () => {
  it('clears the measured details panel without changing globe scale or camera pose', () => {
    const width = 1440, height = 900
    const panelTop = 520, top = 48, markHeight = 120
    const view = poseView({ yaw: 0.4, pitch: 0.35, reach: 18, target: [0, 0, 0] }, 0.62)
    const frame = [0.5, 0.5, 1] as const
    const closed = overviewProjection(view, { width, height, frame })
    const globe = closed.project([1, -2, 0], 0.7)
    const sceneBottom = Math.max(globe.y + globe.limb, closed.sun.y + closed.sun.radius)
    const pan = lobbyDetailsPan(height, panelTop, 285, sceneBottom, top, markHeight, false)
    const opened = overviewProjection(view, { width, height, frame: [frame[0], frame[1] + pan / height, frame[2]] })
    const shiftedGlobe = opened.project([1, -2, 0], 0.7)
    expect(pan).toBeGreaterThan(0)
    expect(shiftedGlobe.y + shiftedGlobe.limb).toBeLessThan(panelTop)
    expect(shiftedGlobe.y).toBeCloseTo(globe.y - pan)
    expect(shiftedGlobe.x).toBe(globe.x)
    expect(shiftedGlobe.limb).toBe(globe.limb)
    expect(lobbyDetailsWordmarkY(175, pan, top, markHeight)).toBeCloseTo(175 - pan / 2)
    expect(lobbyDetailsWordmarkY(175, 0, top, markHeight)).toBe(175)
  })

  // The owner, 24 December 2026 (#1030): at 1782 by 1036 a fixed lift of 22% of the screen stood the
  // wordmark and the Sun against the top with a wide empty band above the card.
  it('centres the wordmark and the worlds in the room above the open card at any window size (#1030)', () => {
    // [screen height, card top, ink above the Sun, reach below the Sun], as measured on the beta.
    for (const [height, cardTop, markAbove, sceneBelow] of [[1036, 524, 269, 85], [900, 428, 234, 78], [720, 333, 187, 70], [1440, 928, 374, 104]] as const) {
      const column = { usableTop: 0, markAbove, sunY: height / 2, sceneBelow, cardTop }
      const pan = lobbyDetailsBalancePan(column, 0.5)
      const sun = column.sunY - pan
      expect(pan).toBeGreaterThan(0)
      // The band above the name matches the band between the worlds and the card, and both exist.
      expect(sun - markAbove).toBeCloseTo(cardTop - (sun + sceneBelow))
      expect(sun - markAbove).toBeGreaterThan(0)
      // A larger share leaves more room above the name: the group stands lower.
      expect(lobbyDetailsBalancePan(column, 0.7)).toBeLessThan(pan)
    }
    // The pan never lowers the scene.
    expect(lobbyDetailsBalancePan({ usableTop: 0, markAbove: 100, sunY: 150, sceneBelow: 50, cardTop: 600 }, 0.5)).toBe(0)
    // The balance is a goal inside the clearances: the scene still clears the card's resting top and
    // never rises past the room under the wordmark.
    expect(lobbyDetailsPan(900, 445, 390, 635, 0, 105, false, 40)).toBe(635 + 24 - 445)
    expect(lobbyDetailsPan(900, 445, 390, 635, 0, 105, false, 900)).toBe(390 - 105 - 12)
  })

  it('gives a side rail room without treating it as a full-width bottom blocker', () => {
    const pan = lobbyDetailsPan(390, 10, 180, 340, 72, 48, true)
    expect(pan).toBeGreaterThanOrEqual(0)
    expect(pan).toBeLessThanOrEqual((390 - 10) * detailsPanShare.value)
    expect(180 - pan).toBeGreaterThan(72 + 48)
    expect(pan).toBeLessThanOrEqual(lobbyDetailsPan(390, 10, 180, 340, 72, 48, false))
    expect(lobbyDetailsPan(390, 10, 124, 340, 72, 48, true)).toBe(0)
    expect(lobbyDetailsWordmarkY(98, 12, 72, 48)).toBe(72 + 48 / 2)
  })

  it('keeps every world reachable in the recorded crowded desktop arrival', () => {
    // Live centers from the 1440 × 900 overview where Fire covered Desert,
    // Settings covered Alpine, and the Moon was beyond the right edge.
    const positions: Record<string, OrbitPlace['position']> = {
      volcanic: [0.723, 0.154, -1.581],
      desert: [0.445, -0.451, -2.770],
      alpine: [7.318, -0.827, 0.829],
      archipelago: [2.189, 0.111, -4.758],
      ice: [0.938, 0.960, -9.182],
      moon: [8.236, -0.953, 0.985],
      swamp: [4.038, -0.229, -0.759],
    }
    const bodies = lobbyOrbitPlanets().map(recipe => ({ ...(recipe.body ?? ORDINARY_BODY), id: recipe.id }))
      .filter(body => body.id in positions)
    const places = orbitLayout(bodies, 0, false, 'lobby').map((place, i) => ({ ...place, position: positions[bodies[i].id] }))
    const width = 1440, height = 900
    const dock = { left: 1276, top: 698, right: 1424, bottom: 885 }
    const bounds = { left: 8, top: 8, right: width - 8, bottom: height - 16 }
    const viewport = { width, height, frame: [0.5, 0.5, 1] as const, bounds, blockers: [dock] }
    const home = arrivalPose(bodies, width, height)
    const pose = chooseLobbyOverviewPose(places, home, viewport)
    const view = poseView({ ...pose, reach: pose.distance, target: [0, 0, 0] }, 0.62)
    const { project, sun } = overviewProjection(view, viewport)
    const discs = places.map((place, i) => ({ id: bodies[i].id, ...project(place.position, place.radius) }))
    new LobbyOverviewOffsets().step(discs, viewport, sun, 0, true, true)
    expect(discs).toHaveLength(Object.keys(positions).length)
    expect(discs.some(disc => disc.x < sun.x)).toBe(true)
    expect(discs.some(disc => disc.x > sun.x)).toBe(true)
    for (const disc of discs) {
      expect(disc.x - disc.radius).toBeGreaterThanOrEqual(bounds.left)
      expect(disc.x + disc.radius).toBeLessThanOrEqual(bounds.right)
      expect(disc.y - disc.radius).toBeGreaterThanOrEqual(bounds.top)
      expect(disc.y + disc.radius).toBeLessThanOrEqual(bounds.bottom)
      const dx = Math.max(dock.left - disc.x, disc.x - dock.right, 0)
      const dy = Math.max(dock.top - disc.y, disc.y - dock.bottom, 0)
      expect(Math.hypot(dx, dy)).toBeGreaterThan(disc.radius)
      expect(pickLobbyTarget(discs, sun, disc.x, disc.y, 0)).toBe(disc.id)
    }
  })

  it('clears the Glacial limb and name when its center already picks outside the dock', () => {
    const width = 1440, height = 900
    const dock = { left: 1276, top: 680, right: 1424, bottom: 884 }
    const bounds = { left: 8, top: 8, right: 1432, bottom: 884 }
    const viewport = { width, height, bounds, dock, blockers: [dock], frame: [0.5, 0.5, 1] as const }
    const view = poseView({ yaw: 0.6, pitch: 0.48, reach: 12.5, target: [0, 0, 0] }, 0.62)
    const { project, sun, half } = overviewProjection(view, viewport)
    // Approximate the screenshot's obstructed Glacial pose, before the later frozen-phase probe.
    const depth = 6.4, x = 1247, y = 730
    const worldPerPixel = depth * view.tan / half
    const position = view.eye.map((value, i) => value + view.forward[i] * depth +
      (view.right[i] * (x - width / 2) + view.up[i] * (height / 2 - y)) * worldPerPixel) as OrbitPlace['position']
    const bare = project(position, 0.5)
    const glacial = { id: 'ice', ...project(position, 0.5, 0.5) }
    expect(glacial.radius).toBe(bare.radius)
    expect(glacial.limb).toBeGreaterThan(bare.limb)
    expect(glacial.x).toBeLessThan(dock.left)
    expect(glacial.x + glacial.limb).toBeGreaterThan(dock.left)
    expect(glacial.limb).toBeGreaterThan(glacial.radius)
    expect(pickLobbyTarget([glacial], sun, glacial.x, glacial.y, 0)).toBe('ice')

    // The ordinary rest pass may be suspended while the player adjusts the view.
    new LobbyOverviewOffsets().step([glacial], viewport, sun, 1 / 60, false, false)
    const gap = Math.hypot(Math.max(0, dock.left - glacial.x), Math.max(0, dock.top - glacial.y))
    expect(gap).toBeGreaterThan(glacial.limb)
    expect(pickLobbyTarget([glacial], sun, glacial.x, glacial.y, 0)).toBe('ice')
    const options = captionOptions(glacial, {
      scale: 1, name: { width: 116, height: 24 }, biome: { width: 0, height: 0 },
    }, viewport, [glacial], sun)
    expect(options.some(option => !captionBlocked(option.box, viewport.blockers))).toBe(true)
  })

  it.each([false, true])('keeps the globe clear without jumping across the dock corner (overview spacing %s)', enabled => {
    const width = 1440, height = 900
    const dock = { left: 1276, top: 680, right: 1424, bottom: 884 }
    const bounds = { left: 8, top: 8, right: 1432, bottom: 884 }
    const viewport = { width, height, bounds, dock, blockers: [dock], frame: [0.5, 0.5, 1] as const }
    const sun = { x: 720, y: 450, radius: 18, depth: 12 }
    const approach = [[1240, 644.5], [1240.5, 644], [1241, 643.5]]
    const offsets = new LobbyOverviewOffsets()
    let last: { x: number; y: number } | undefined
    const corrected: { x: number; y: number }[] = []
    // Cross the nearest-exit tie one way and then retrace the same path.
    for (const [x, y] of [...approach, ...approach.slice().reverse()]) {
      const globe = { id: 'ice', x, y, radius: 54, limb: 64, depth: 7, visible: true }
      offsets.step([globe], viewport, sun, 1 / 60, enabled, false)
      const distance = Math.hypot(Math.max(0, dock.left - globe.x), Math.max(0, dock.top - globe.y))
      expect(distance).toBeGreaterThanOrEqual(globe.limb + 8 - 1e-8)
      expect(pickLobbyTarget([globe], sun, globe.x, globe.y, 0)).toBe(globe.id)
      if (last) expect(Math.hypot(globe.x - last.x, globe.y - last.y)).toBeLessThan(1)
      last = { x: globe.x, y: globe.y }
      corrected.push(last)
    }
    expect(corrected.slice(0, approach.length)).toEqual(corrected.slice(approach.length).reverse())
  })

  it('keeps both centers pickable as projected worlds pass on a phone', () => {
    const bounds = { left: 8, top: 8, right: 382, bottom: 828 }
    const viewport = { width: 390, height: 844, frame: [0.5, 0.5, 1] as const, bounds, blockers: [] }
    const sun = { x: 195, y: 422, radius: 8, depth: 20 }
    const offsets = new LobbyOverviewOffsets()
    let previous: { x: number; y: number }[] = []
    for (let frame = 0; frame < 24; frame++) {
      const discs = [
        { id: 'inner', x: 150 + frame * 1.5, y: 320, radius: 15, depth: 10, visible: true },
        { id: 'outer', x: 210 - frame * 1.5, y: 320, radius: 15, depth: 12, visible: true },
      ]
      offsets.step(discs, viewport, sun, 1 / 60, true, frame === 0)
      for (const [i, disc] of discs.entries()) {
        expect(pickLobbyTarget(discs, sun, disc.x, disc.y, 0)).toBe(disc.id)
        if (previous[i]) expect(Math.hypot(disc.x - previous[i].x, disc.y - previous[i].y)).toBeLessThan(2 * disc.radius)
      }
      previous = discs
    }
  })

  it('dissolves the raised wordmark gradually before reaching the projected plane', () => {
    const opacity = (height: number) => planeDissolveAtHeight(lobbyMarkPlaneHeight(height))
    expect(opacity(LOBBY_MARK_PLANE_APPROACH)).toBe(1)
    expect(opacity(0)).toBe(0)
    expect(opacity(-0.1)).toBe(0)
    const heights = [0, 0.15, 0.22, 0.3, LOBBY_MARK_PLANE_APPROACH]
    const rising = heights.map(opacity)
    for (let i = 1; i < rising.length; i++) expect(rising[i]).toBeGreaterThan(rising[i - 1])
  })

  it.each([[289, 625], [375, 667], [390, 844]])('starts with the planet discs visible and separate at %i by %i', (width, height) => {
    const bodies = lobbyOrbitPlanets().map(recipe => ({ ...(recipe.body ?? ORDINARY_BODY), id: recipe.id }))
    const pose = portraitLobbyArrival(bodies, width, height)
    const view = poseView({ ...pose, reach: pose.distance, target: [0, 0, 0] }, 0.62)
    const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const disks = orbitLayout(bodies, pose.time, false, 'lobby-display').map(place => {
      const delta = place.position.map((value, i) => value - view.eye[i])
      const scale = width / 2 / (dot(delta, view.forward) * view.tan)
      return { x: width / 2 + dot(delta, view.right) * scale, y: height / 2 - dot(delta, view.up) * scale,
        radius: place.radius * scale }
    })
    for (const [i, disk] of disks.entries()) {
      expect(disk.x - disk.radius).toBeGreaterThan(0)
      expect(disk.x + disk.radius).toBeLessThan(width)
      expect(disk.y - disk.radius).toBeGreaterThan(0)
      expect(disk.y + disk.radius).toBeLessThan(height)
      for (const other of disks.slice(0, i)) {
        expect(Math.hypot(disk.x - other.x, disk.y - other.y)).toBeGreaterThan(disk.radius + other.radius)
      }
    }
  })

  it.each([0, 1])('keeps both sides populated and fixed display guides physically clear in orbit mode %i', mode => {
    const bodies = lobbyOrbitPlanets().map(recipe => ({ ...(recipe.body ?? ORDINARY_BODY), id: recipe.id }))
    const original = params.get('lobby.resonantOrbits')!.value
    params.set('lobby.resonantOrbits', mode)
    try {
      const epoch = 1_797_444_000
      const initial = orbitLayout(bodies, epoch, false, 'lobby-display')
      const motion = new LobbyOrbitMotion()
      const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, value, axis) => sum + value * b[axis], 0)
      const views = [0, Math.PI / 4, Math.PI / 2].map(yaw => poseView({ yaw, pitch: 0.42, reach: fitDistance(bodies), target: [0, 0, 0] }, 0.62))
      const primaries = initial.flatMap((place, i) => place.path ? [i] : [])
      for (let step = 0; step <= 120; step++) {
        const time = epoch + LOBBY_ORBIT_PERIOD * step / 120
        const frame = motion.sample(bodies, time, step * 1000, false, true)
        for (const [i, place] of frame.entries()) {
          expect(place.orbit).toBeCloseTo(initial[i].orbit, 12)
          if (place.path) {
            const { normal, nearest, eccentricity } = place.path
            const r = Math.hypot(...place.position)
            expect(dot(place.position, normal)).toBeCloseTo(0, 10)
            expect(r).toBeCloseTo(place.orbit * (1 - eccentricity ** 2) /
              (1 + eccentricity * dot(place.position, nearest) / r), 10)
          }
          for (const other of frame.slice(0, i)) {
            expect(Math.hypot(...place.position.map((value, axis) => value - other.position[axis])))
              .toBeGreaterThan(place.radius + other.radius)
          }
        }
        for (const view of views) {
          for (const axis of [view.right, view.forward]) {
            const signed = primaries.map(i => dot(frame[i].position, axis))
            expect(signed.filter(distance => distance < -frame[primaries[0]].radius).length).toBeGreaterThan(1)
            expect(signed.filter(distance => distance > frame[primaries[0]].radius).length).toBeGreaterThan(1)
          }
        }
        if (step === 120) for (const i of primaries) {
          expect(Math.hypot(...frame[i].position.map((value, axis) => value - initial[i].position[axis]))).toBeLessThan(1e-9)
        }
      }
    } finally {
      params.set('lobby.resonantOrbits', original)
    }
  })

  it('turns a selected world only when a nearer globe covers it or something crowds it, and never past its budget', () => {
    // Bug caught: the selected world hidden behind another globe (or a moon behind its planet) with
    // the view left as it was, or a world standing clear turned for no reason. The rule also turns
    // a world that another globe or the Sun crowds without covering, so "clear" here is a world
    // with at least its own radius of empty sky all round. Read from the live list at every
    // heading, so it holds for whatever worlds the lobby shows (#1073), not one recorded moment.
    const bodies = lobbyOrbitPlanets().map(recipe => ({ ...(recipe.body ?? ORDINARY_BODY), id: recipe.id }))
    const base = orbitLayout(bodies, 0, false, 'lobby-display')
    const pose = { yaw: 0.4, pitch: 0.16, distance: 16 }
    const viewport = { width: 1440, height: 900, frame: [0.5, 0.5, 1] as const }
    const view = poseView({ ...pose, reach: pose.distance, target: [0, 0, 0] }, 0.62)
    const towardEye = (p: readonly number[], share: number) => p.map((v, a) => v + (view.eye[a] - v) * share) as [number, number, number]
    const drawn = (places: OrbitPlace[], yaw: number) => {
      const v = poseView({ ...pose, yaw, reach: pose.distance, target: [0, 0, 0] }, 0.62)
      const { project, sun } = overviewProjection(v, viewport)
      return { discs: places.map(place => project(place.position, place.radius)), sun }
    }
    const covered = (places: OrbitPlace[], i: number, yaw: number) => {
      const { discs } = drawn(places, yaw)
      return discs.some((d, k) => k !== i && d.visible && d.depth < discs[i].depth && Math.hypot(d.x - discs[i].x, d.y - discs[i].y) < d.radius + discs[i].radius)
    }
    const standsClear = (places: OrbitPlace[], i: number, yaw: number) => {
      const { discs, sun } = drawn(places, yaw), own = discs[i]
      if (!own.visible) return false
      const room = Math.max(16, own.radius)
      if (Math.hypot(own.x - sun.x, own.y - sun.y) - own.radius - sun.radius < room) return false
      return discs.every((d, k) => {
        if (k === i || !d.visible) return true
        const gap = Math.hypot(d.x - own.x, d.y - own.y) - d.radius - own.radius
        // A moon and its planet always sit close: only the nearer one overlapping covers the other.
        const pair = places[k].parent === i || places[i].parent === k
        return pair ? gap >= 0 || d.depth >= own.depth : gap >= room
      })
    }
    const yawMax = 0.6
    let leftAlone = 0
    for (let i = 0; i < bodies.length; i++) for (let k = 0; k < 16; k++) {
      const yaw = k * Math.PI / 8
      const chosen = selectedWorldPose(base, i, { ...pose, yaw }, yawMax, viewport)
      expect(Math.abs(chosen.yaw - yaw)).toBeLessThanOrEqual(yawMax + 1e-9)
      expect(chosen.pitch).toBe(pose.pitch)
      if (standsClear(base, i, yaw)) { leftAlone++; expect(chosen.yaw, `${bodies[i].id} at heading ${yaw.toFixed(2)}`).toBe(yaw) }
    }
    expect(leftAlone).toBeGreaterThan(0)
    // Blocked: one world moved onto another's line of sight, nearer the eye. The two outermost
    // worlds without a moon, which stand farthest from the Sun and from a companion.
    const alone = base.map((place, k) => k).filter(k => base[k].parent === undefined && !base.some(place => place.parent === k))
      .sort((x, y) => base[y].orbit - base[x].orbit)
    const [hidden, blocker] = alone
    const blocked = base.map((place, k) => k === blocker ? { ...place, position: towardEye(base[hidden].position, 0.25) } : place)
    expect(covered(blocked, hidden, pose.yaw)).toBe(true)
    const turned = selectedWorldPose(blocked, hidden, pose, yawMax, viewport)
    expect(turned.yaw).not.toBe(pose.yaw)
    expect(Math.abs(turned.yaw - pose.yaw)).toBeLessThanOrEqual(yawMax + 1e-9)
    expect(covered(blocked, hidden, turned.yaw)).toBe(false)
    expect(turned.pitch).toBe(pose.pitch)
    // A moon behind its planet is blocked; in front of it and clear of everything else, it is not.
    for (const [moon, place] of base.entries()) {
      if (place.parent === undefined) continue
      const planet = place.parent
      const behind = base.map((other, k) => k === planet ? { ...other, position: towardEye(base[moon].position, 0.2) } : other)
      expect(covered(behind, moon, pose.yaw)).toBe(true)
      expect(selectedWorldPose(behind, moon, pose, yawMax, viewport).yaw).not.toBe(pose.yaw)
      const inFront = base.map((other, k) => k === moon ? { ...other, position: towardEye(base[planet].position, 0.2) } : other)
      if (standsClear(inFront, moon, pose.yaw)) expect(selectedWorldPose(inFront, moon, pose, yawMax, viewport).yaw).toBe(pose.yaw)
    }
  })

  it('preserves projected hits on the first retuned frame and keeps globe centers on the drawn ellipses', () => {
    const bodies = lobbyOrbitPlanets().map(recipe => ({ ...(recipe.body ?? ORDINARY_BODY), id: recipe.id }))
    const original = orbitOuterTightness.value
    try {
      params.set(orbitOuterTightness.def.id, 0.99)
      const width = 390, height = 844
      const pose = portraitLobbyArrival(bodies, width, height)
      const view = poseView({ ...pose, reach: pose.distance, target: [0, 0, 0] }, 0.62)
      const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, v, i) => sum + v * b[i], 0)
      const depthOf = (point: readonly number[]) => dot(point.map((item, i) => item - view.eye[i]), view.forward)
      const sun = { x: width / 2, y: height / 2, radius: 8, depth: depthOf([0, 0, 0]) }
      const motion = new LobbyOrbitMotion()
      const before = motion.sample(bodies, pose.time, 0)
      const project = (places: typeof before) => places.map((place, i) => {
        const delta = place.position.map((value, axis) => value - view.eye[axis])
        const depth = depthOf(place.position)
        const scale = width / 2 / (depth * view.tan)
        return { id: bodies[i].id, x: width / 2 + dot(delta, view.right) * scale,
          y: height / 2 - dot(delta, view.up) * scale, radius: place.radius * scale, depth, visible: depth > 0 }
      })
      params.set(orbitOuterTightness.def.id, 1)
      const first = project(motion.sample(bodies, pose.time, 0))
      for (const disc of project(before)) {
        expect(pickLobbyTarget(first, sun, disc.x, disc.y, 22)).toBe(disc.id)
      }

      const moon = before.findIndex(place => place.parent !== undefined)
      const parent = before[moon].parent!
      const moonDistance = (places: typeof before) => Math.hypot(...places[moon].position.map((value, i) => value - places[parent].position[i]))
      for (const ms of [64, 160, 256, 320, 660]) {
        const places = motion.sample(bodies, pose.time, ms, true)
        expect(moonDistance(places)).toBeCloseTo(moonDistance(before), 12)
        for (const place of places) {
          if (!place.path) continue
          const radius = Math.hypot(...place.position)
          const { normal, nearest, eccentricity } = place.path
          expect(dot(place.position, normal)).toBeCloseTo(0, 12)
          expect(radius).toBeCloseTo(place.orbit * (1 - eccentricity ** 2) /
            (1 + eccentricity * dot(place.position, nearest) / radius), 12)
        }
      }
    } finally {
      params.set(orbitOuterTightness.def.id, original)
    }
  })

  it('compresses vertical planet centres while preserving horizontal position and projected radius', () => {
    const view = poseView({ yaw: 0.48, pitch: 0.29, reach: 40, target: [1, 2, 0] }, 0.62)
    const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const sunSlope = dot(view.eye, view.up) / dot(view.eye, view.forward)
    const axis: [number, number, number] = [
      view.up[0] - sunSlope * view.forward[0],
      view.up[1] - sunSlope * view.forward[1],
      view.up[2] - sunSlope * view.forward[2],
    ]
    const point: [number, number, number] = [7, 2, -4]
    const flattened = compressLobbyOrbitPoint(point, axis, view.up, 0.35)
    expect(dot(flattened, view.forward)).toBeCloseTo(dot(point, view.forward), 12)
    expect(dot(flattened, view.right)).toBeCloseTo(dot(point, view.right), 12)
    expect(dot(flattened, axis)).toBeCloseTo(dot(point, axis) * 0.35, 12)
    const restored = compressLobbyOrbitPoint(flattened, axis, view.up, 1 / 0.35)
    restored.forEach((value, i) => expect(value).toBeCloseTo(point[i], 12))
  })

  it('bounds rotating planet and moon silhouettes across their orbits', () => {
    const bodies = lobbyOrbitPlanets().map(recipe => ({ ...(recipe.body ?? ORDINARY_BODY), id: recipe.id }))
    const pose = arrivalPose(bodies, 375, 667)
    const view = poseView({ ...pose, reach: pose.distance, target: [0, 0, 0] }, 0.62)
    const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const half = 375 / 2
    const sun = dot(view.eye, view.up) / dot(view.eye, view.forward) * half / view.tan
    const [above, below, radius] = lobbyOrbitExtent(orbitLayout(bodies, 0, false, 'lobby'), view, half)
    for (let time = 0; time < 720; time += 7) {
      for (const body of orbitLayout(bodies, time, false, 'lobby')) {
        const delta = body.position.map((value, i) => value - view.eye[i])
        const scale = half / (dot(delta, view.forward) * view.tan)
        const y = dot(delta, view.up) * scale - sun
        expect(body.radius * scale).toBeLessThanOrEqual(radius + 1e-9)
        expect(y + body.radius * scale).toBeLessThan(above)
        expect(-y + body.radius * scale).toBeLessThan(below)
      }
    }
  })

  it('uses the compact rail only for the matching short landscape viewports', () => {
    expect(compactLandscapeSky(900, 430, false, 0, 0)).toBeDefined()
    expect(compactLandscapeSky(932, 430, false, 0, 0)).toBeUndefined()
    expect(compactLandscapeSky(1024, 430, true, 0, 0)).toBeDefined()
    expect(compactLandscapeSky(1025, 430, true, 0, 0)).toBeUndefined()
    expect(compactLandscapeSky(932, 481, true, 0, 0)).toBeUndefined()
    const sky = compactLandscapeSky(932, 430, true, 0, 44)!
    expect(sky.width + 360 + 44).toBeLessThan(932)
    expect(sky.top).toBeGreaterThanOrEqual(72)
  })

  it.each([[625, 289], [667, 375], [932, 430]])('keeps the round globe silhouettes inside the landscape sky at %i by %i', (width, height) => {
    const bodies = lobbyOrbitPlanets().map(recipe => ({ ...(recipe.body ?? ORDINARY_BODY), id: recipe.id }))
    const pose = arrivalPose(bodies, width, height)
    const view = poseView({ ...pose, reach: pose.distance, target: [0, 0, 0] }, 0.62)
    const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const half = height / 2
    const sky = compactLandscapeSky(width, height, true, 0, 0)!
    const sunX = sky.width / 2
    const frameScale = sky.width / height * 0.85
    const places = orbitLayout(bodies, 0, false, 'lobby')
    const [right, left, radius] = lobbyOrbitExtent(places, view, half, view.right)
    const compression = lobbyOrbitWidthCompression(sky.width, sunX, frameScale, right, left, radius)
    for (let time = 0; time < 720; time += 7) {
      for (const body of orbitLayout(bodies, time, false, 'lobby')) {
        const delta = body.position.map((value, i) => value - view.eye[i])
        const scale = half / (dot(delta, view.forward) * view.tan) * frameScale
        const x = sunX + dot(delta, view.right) * scale * compression
        expect(x - body.radius * scale).toBeGreaterThan(0)
        expect(x + body.radius * scale).toBeLessThan(sky.width)
      }
    }
  })

  it.each([[625, 289], [667, 375]])('preserves centre targeting after a low landscape swipe at %i by %i', (width, height) => {
    const bodies = lobbyOrbitPlanets().map(recipe => ({ ...(recipe.body ?? ORDINARY_BODY), id: recipe.id }))
    const home = arrivalPose(bodies, width, height)
    const half = height / 2, skyWidth = width * 0.56 - 18, sunX = skyWidth / 2
    const frameScale = skyWidth / height * 0.85
    const dot = (a: readonly number[], b: readonly number[]) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    const count = (view: ReturnType<typeof poseView>) => {
      const places = orbitLayout(bodies, 0, false, 'lobby')
      const [above, below, radius] = lobbyOrbitExtent(places, view, half)
      const [right, left] = lobbyOrbitExtent(places, view, half, view.right)
      const { frame, compression } = lobbyBannerFrame([sunX / width, 0.5, frameScale], width, height, 72, height - 16,
        0, above, below, 26, radius)
      const horizontal = lobbyOrbitWidthCompression(skyWidth, sunX, frameScale, right, left, radius)
      const sun = { x: sunX, y: height * (1 - frame[1]), radius: Math.max(6, height * frameScale * 0.02),
        depth: -dot(view.eye, view.forward) }
      let hits = 0
      for (let time = 0; time < 1200; time += 17) {
        const screen = orbitLayout(bodies, time, false, 'lobby').map((body, index) => {
          const delta = body.position.map((value, i) => value - view.eye[i])
          const depth = dot(delta, view.forward)
          const scale = half / (depth * view.tan) * frameScale
          return { id: String(index), x: sunX + dot(delta, view.right) * scale * horizontal,
            y: sun.y - dot(delta, view.up) * scale * compression, radius: body.radius * scale, depth, visible: depth > 0 }
        })
        hits += screen.filter(disk => pickLobbyTarget(screen, sun, disk.x, disk.y, 22, undefined, true) === disk.id).length
      }
      return hits
    }
    for (const yaw of [-1.1, 0.2, 1.9]) {
      const swiped = { yaw, pitch: -0.15, reach: home.distance, target: [0, 0, 0] as [number, number, number] }
      const original = poseView(swiped, 0.62)
      const overhead = shortLandscapeOrbitView(swiped)
      expect(-dot(overhead.eye, overhead.forward) * overhead.tan).toBeCloseTo(-dot(original.eye, original.forward) * original.tan)
      expect(count(overhead)).toBeGreaterThan(count(original))
    }
  })

  it.each([
    {
      label: '625 notice before the swipe', bounds: { left: 6, right: 326, top: 163, bottom: 273 },
      sun: { x: 166, y: 210, radius: 6, depth: 40 },
      sample: [
        ['volcanic', 171.5, 203.9, 8.2, 36], ['desert', 168.9, 201.7, 8.8, 37],
        ['alpine', 207.4, 194.2, 8.4, 38], ['archipelago', 206.7, 198.6, 7.9, 35],
        ['ice', 249.4, 238.2, 6.1, 42], ['moon', 197.2, 193.9, 4, 39],
        ['swamp', 105.8, 210.2, 11.2, 34], ['ares', 48.7, 220.1, 6.7, 44],
      ] as const,
      missed: ['desert', 'alpine'],
    },
    {
      label: '667 after the swipe', bounds: { left: 6, right: 350, top: 192, bottom: 359 },
      sun: { x: 178, y: 261, radius: 7, depth: 40 },
      sample: [
        ['volcanic', 209.9, 266.4, 9.3, 37], ['desert', 225.3, 260.1, 9.9, 38],
        ['alpine', 280.7, 256.3, 9.8, 35], ['archipelago', 259.2, 264.2, 9.2, 38],
        ['ice', 119.1, 323.7, 6.6, 43], ['moon', 273.1, 252.5, 4.6, 36],
        ['swamp', 154.2, 240.1, 11.3, 34], ['ares', 75, 239.9, 6.4, 44],
      ] as const,
      missed: ['moon'],
    },
  ])('makes every globe center targetable in $label', ({ sample, bounds, sun, missed }) => {
    // Rounded screen positions and radii from the browser reproduction. Depth order models the recorded occluders.
    const screen = sample.map(([id, x, y, radius, depth]) => ({ id, x, y, radius, depth, visible: true }))
    const pick = (place: typeof screen[number]) => pickLobbyTarget(screen, sun, place.x, place.y, 16, undefined, true)
    const skyOrder = screen.map(({ radius, depth }) => [radius, depth])
    for (const id of missed) expect(pick(screen.find(place => place.id === id)!)).not.toBe(id)
    separateLobbyDiscs(screen, bounds, sun)
    for (const disc of screen) {
      expect(pick(disc)).toBe(disc.id)
      expect(disc.x - disc.radius).toBeGreaterThanOrEqual(bounds.left - 1e-9)
      expect(disc.x + disc.radius).toBeLessThanOrEqual(bounds.right + 1e-9)
      expect(disc.y - disc.radius).toBeGreaterThanOrEqual(bounds.top - 1e-9)
      expect(disc.y + disc.radius).toBeLessThanOrEqual(bounds.bottom + 1e-9)
    }
    expect(screen.map(({ radius, depth }) => [radius, depth])).toEqual(skyOrder)
  })

  it('keeps the tuned physical gap between lane envelopes at the tuning extremes', () => {
    const originalRadius = orbitInnerRadius.value, originalTaper = orbitGapTaper.value, originalGap = orbitMinGap.value
    const originalTightness = orbitOuterTightness.value
    const originalResonant = params.get('lobby.resonantOrbits')?.value
    try {
      params.set('lobby.resonantOrbits', 0)
      for (const requestedRadius of [-100, 100, originalRadius]) {
        params.set(orbitInnerRadius.def.id, requestedRadius)
        expect(orbitInnerRadius.value).toBeGreaterThanOrEqual(orbitInnerRadius.def.min!)
        expect(orbitInnerRadius.value).toBeLessThanOrEqual(orbitInnerRadius.def.max!)
        for (const requestedTaper of [-1, 100, originalTaper]) {
          params.set(orbitGapTaper.def.id, requestedTaper)
          expect(orbitGapTaper.value).toBeGreaterThanOrEqual(orbitGapTaper.def.min!)
          expect(orbitGapTaper.value).toBeLessThanOrEqual(orbitGapTaper.def.max!)
          for (const requestedGap of [-1, 100, originalGap]) {
            params.set(orbitMinGap.def.id, requestedGap)
            expect(orbitMinGap.value).toBeGreaterThanOrEqual(orbitMinGap.def.min!)
            expect(orbitMinGap.value).toBeLessThanOrEqual(orbitMinGap.def.max!)
            for (const tightness of [orbitOuterTightness.def.min!, orbitOuterTightness.def.max!]) {
              params.set(orbitOuterTightness.def.id, tightness)
              const live = lobbyOrbitPlanets().map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id }))
              for (const gap of laneGaps(live, 'lobby')) expect(gap).toBeGreaterThanOrEqual(orbitMinGap.value - 1e-10)
              for (const bodies of systems()) {
                for (const gap of laneGaps(bodies)) expect(gap).toBeGreaterThanOrEqual(orbitMinGap.value - 1e-10)
                for (const place of orbitLayout(bodies, 0)) {
                  if (place.path) expect(place.orbit * (1 - place.path.eccentricity)).toBeGreaterThan(0)
                }
              }
            }
          }
        }
      }
    } finally {
      params.set(orbitInnerRadius.def.id, originalRadius)
      params.set(orbitGapTaper.def.id, originalTaper)
      params.set(orbitMinGap.def.id, originalGap)
      params.set(orbitOuterTightness.def.id, originalTightness)
      if (originalResonant !== undefined) params.set('lobby.resonantOrbits', originalResonant)
    }
  })
  it('restores the reference Ice orbit when outer ring tightening is off', () => {
    const originalResonant = params.get('lobby.resonantOrbits')?.value
    const originalTightness = orbitOuterTightness.value
    if (originalResonant !== undefined) params.set('lobby.resonantOrbits', 0)
    params.set(orbitOuterTightness.def.id, 0)
    try {
      const places = orbitLayout(recipeBodies, 0)
      const volcanic = places[recipeBodies.findIndex(body => body.id === 'volcanic')]
      const ice = places[recipeBodies.findIndex(body => body.id === 'ice')]
      const reference = referenceOuterOrbit(recipeBodies)
      expect(volcanic.orbit).toBeCloseTo(orbitInnerRadius.value, 12)
      expect(volcanic.path?.eccentricity).toBe(0)
      expect(ice.path?.eccentricity).toBe(reference.eccentricity)
      expect(ice.orbit).toBeCloseTo(reference.orbit, 12)
      expect(ice.reach).toBeCloseTo(reference.reach, 12)
    } finally {
      params.set(orbitOuterTightness.def.id, originalTightness)
      if (originalResonant !== undefined) params.set('lobby.resonantOrbits', originalResonant)
    }
  })
  it('keeps equal primary globes and clear tilted ellipses in both visible orbit modes', () => {
    const live = lobbyOrbitPlanets().map(p => ({ ...(p.body ?? ORDINARY_BODY), id: p.id }))
    const original = params.get('lobby.resonantOrbits')!.value
    const moon = live.findIndex(body => body.parent !== undefined)
    const parent = live.findIndex(body => body.id === live[moon].parent)
    const axes = (directions: number[][]) => new Set(directions.map(direction => direction.map(value => value.toFixed(3)).join(',')))
    try {
      for (const resonance of [0, 1]) {
        params.set('lobby.resonantOrbits', resonance)
        const places = orbitLayout(live, 0, false, 'lobby')
        const physical = orbitLayout(live, 0)
        const primaries = places.filter(place => place.parent === undefined)
        expect(new Set(primaries.map(place => place.radius)).size).toBe(1)
        expect(new Set(physical.filter(place => place.parent === undefined).map(place => place.radius)).size).toBeGreaterThan(1)
        expect(places[moon].parent).toBe(parent)
        expect(places[moon].radius).toBeLessThan(places[parent].radius)
        const gap = Math.hypot(...places[moon].position.map((v, i) => v - places[parent].position[i]))
        const originalMoonDistance = Math.hypot(...physical[moon].position.map((v, i) => v - physical[parent].position[i]))
        expect(gap).toBeCloseTo(originalMoonDistance, 12)
        expect(gap).toBeGreaterThan(places[moon].radius + places[parent].radius)
        const paths = primaries.map(place => place.path!)
        expect(paths.every(path => path.eccentricity > 0)).toBe(true)
        expect(new Set(paths.map(path => path.eccentricity.toFixed(3))).size).toBeGreaterThan(2)
        expect(axes(paths.map(path => path.normal)).size).toBe(primaries.length)
        expect(axes(paths.map(path => path.nearest)).size).toBe(primaries.length)
        expect(paths.some(path => Math.abs(path.normal[1]) < Math.cos(4 * Math.PI / 180))).toBe(true)
        for (const clearance of laneGaps(live, 'lobby')) expect(clearance).toBeGreaterThanOrEqual(orbitMinGap.value - 1e-10)
        expect(fitDistance(live) * 0.62).toBeGreaterThan(Math.max(...places.map(place => place.reach)))
      }
    } finally {
      params.set('lobby.resonantOrbits', original)
    }
  })

  it.each([0, 1])('keeps compact outer globes on their guides with clearance in orbit mode %i', mode => {
    const bodies = lobbyOrbitPlanets().map(recipe => ({ ...(recipe.body ?? ORDINARY_BODY), id: recipe.id }))
    const moon = bodies.findIndex(body => body.parent !== undefined)
    const parent = bodies.findIndex(body => body.id === bodies[moon].parent)
    const originalMode = params.get('lobby.resonantOrbits')!.value
    const originalTightness = orbitOuterTightness.value
    const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, value, i) => sum + value * b[i], 0)
    const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((value, i) => value - b[i]))
    try {
      params.set('lobby.resonantOrbits', mode)
      params.set(orbitOuterTightness.def.id, orbitOuterTightness.def.default)
      const noMoon = bodies.filter(body => body.parent === undefined)
      const reference = orbitLayout(noMoon, 120, false, 'lobby').sort((a, b) => a.orbit - b.orbit)
      const tightened = balanceLobbyMoonLanes(reference, 1)
      expect(tightened[0].orbit).toBe(reference[0].orbit)
      expect(tightened.at(-1)!.orbit).toBeLessThan(reference.at(-1)!.orbit)

      const first = orbitLayout(bodies, 0, false, 'lobby')
      const outer = first.reduce((largest, body) => Math.max(largest, body.orbit), 0)
      const outerBody = first.find(body => body.path && body.orbit === outer)!
      const cycle = 2 * Math.PI * (outerBody.turns ?? 2) / outerBody.rate!
      for (let i = 0; i < 192; i++) {
        const safe = orbitLayout(bodies, cycle * i / 192, false, 'lobby')
        const visible = balanceLobbyMoonLanes(safe, 1)
        const primaries = visible.filter(place => place.path).sort((a, b) => a.orbit - b.orbit)
        expect(distance(visible[moon].position, visible[parent].position))
          .toBeCloseTo(distance(safe[moon].position, safe[parent].position), 12)
        for (const [index, body] of visible.entries()) {
          expect(body.rate).toBe(safe[index].rate)
          if (index !== moon) {
            expect(distance(body.position, visible[moon].position)).toBeGreaterThan(body.radius + visible[moon].radius)
          }
          if (!body.path) continue
          expect(dot(body.position, body.path.normal)).toBeCloseTo(0, 11)
          const r = Math.hypot(...body.position), e = body.path.eccentricity
          expect(r).toBeCloseTo(body.orbit * (1 - e * e) / (1 + e * dot(body.position, body.path.nearest) / r), 11)
        }
        for (let j = 1; j < primaries.length; j++) {
          const a = primaries[j - 1], b = primaries[j]
          const gap = b.orbit * (1 - b.path!.eccentricity) - a.orbit * (1 + a.path!.eccentricity) - a.radius - b.radius
          expect(gap).toBeGreaterThanOrEqual(orbitMinGap.value - 1e-10)
        }
      }
    } finally {
      params.set('lobby.resonantOrbits', originalMode)
      params.set(orbitOuterTightness.def.id, originalTightness)
    }
  })

  it('keeps the inner clearances and the Moon envelope while reducing the outer reach', () => {
    const previous = recipeBodies.filter(body => body.id !== 'obsidian')
    const live = previous.filter(body => body.id !== 'badlands')
    const originalTightness = orbitOuterTightness.value
    const originalResonant = params.get('lobby.resonantOrbits')!.value
    try {
      params.set('lobby.resonantOrbits', 0)
      params.set(orbitOuterTightness.def.id, 0)
      const oldGaps = laneGaps(previous)
      const uncompressed = orbitLayout(live, 0)
      params.set(orbitOuterTightness.def.id, orbitOuterTightness.def.default)
      const tightened = orbitLayout(live, 0)
      const newGaps = laneGaps(live)
      // Volcanic / Desert, Mire / Archipelago and Archipelago / Alpine were already neighbors.
      for (const [before, after] of [[0, 0], [3, 2], [4, 3]]) {
        expect(newGaps[after]).toBeGreaterThanOrEqual(oldGaps[before] - 1e-10)
      }
      const ice = live.findIndex(body => body.id === 'ice')
      const alpine = live.findIndex(body => body.id === 'alpine')
      const moon = live.findIndex(body => body.id === 'moon')
      expect(tightened[ice].reach).toBeLessThan(uncompressed[ice].reach)
      expect(tightened[alpine].reach - tightened[alpine].orbit).toBeCloseTo(uncompressed[alpine].reach - uncompressed[alpine].orbit, 12)
      expect(tightened[moon].parent).toBe(alpine)
      const visible = orbitLayout(live, 0, false, 'lobby')
      expect(fitDistance(live) * 0.62).toBeGreaterThan(Math.max(...visible.map(place => place.reach)))
    } finally {
      params.set(orbitOuterTightness.def.id, originalTightness)
      params.set('lobby.resonantOrbits', originalResonant)
    }
  })
  it('contains the previously visible public discs on the portrait resting view within the approved crop', () => {
    const width = 390, height = 844
    const { yaw, pitch, distance } = arrivalPose(recipeBodies, width, height)
    const places = orbitLayout(recipeBodies, 0)
    const allowed = new Map([['volcanic', 0], ['obsidian', 0], ['desert', 0], ['badlands', 0], ['swamp', 0], ['archipelago', 26]])
    for (const [i, body] of recipeBodies.entries()) {
      const limit = allowed.get(body.id!)
      if (limit === undefined) continue
      const period = 2 * Math.PI / (0.07 * Math.pow(1.4 / places[i].orbit, 1.5))
      let crop = 0
      for (let phase = 0; phase < 720; phase++) {
        const { position: [x, y, z], radius } = orbitLayout(recipeBodies, period * phase / 720)[i]
        const along = x * Math.sin(yaw) + z * Math.cos(yaw)
        const depth = distance - along * Math.cos(pitch) - y * Math.sin(pitch)
        const scale = width / (2 * 0.62 * depth)
        const cx = width / 2 + (x * Math.cos(yaw) - z * Math.sin(yaw)) * scale
        const cy = height * 0.53 - (y * Math.cos(pitch) - along * Math.sin(pitch)) * scale
        const limb = radius * scale
        crop = Math.max(crop, limb - cx, cx + limb - width, limb - cy, cy + limb - height)
      }
      expect(crop, body.id).toBeLessThanOrEqual(limit)
    }
  })
  it('gives every planet a lane of its own, and keeps each moon by its planet', () => {
    for (const bodies of systems()) {
      const places = orbitLayout(bodies, 3.3), planets = places.filter(p => p.parent === undefined)
      expect(new Set(planets.map(p => p.orbit)).size).toBe(planets.length)
      for (const moon of places.filter(p => p.parent !== undefined)) {
        const planet = places[moon.parent!]
        expect(moon.orbit).toBe(planet.orbit)
        expect(Math.hypot(...moon.position.map((v, k) => v - planet.position[k]))).toBeLessThan(planet.radius * 3 + moon.radius + 0.6)
      }
    }
  })
  it('orders the system as its worlds are: molten inside, dry, then wet and living, then frozen; the Moon circles Alpine', () => {
    const places = orbitLayout(recipeBodies, 0)
    const lanes = PLANETS.map((recipe, i) => ({ id: recipe.id, place: places[i] })).filter(l => l.place.parent === undefined).sort((a, b) => a.place.orbit - b.place.orbit).map(l => l.id)
    // Ares IV is cold and far out: past Alpine, inside the ice.
    expect(lanes).toEqual(['volcanic', 'obsidian', 'desert', 'badlands', 'swamp', 'archipelago', 'alpine', 'ares', 'ice'])
    expect(places[PLANETS.findIndex(r => r.id === 'moon')].parent).toBe(PLANETS.findIndex(r => r.id === 'alpine'))
  })
  it('keeps deterministic lane tilts and reference ellipse shapes', () => {
    const shapes = Array.from({ length: GALAXY_MAX }, (_, lane) => orbitShape(lane))
    for (const shape of shapes) {
      expect(shape.inclination * 180 / Math.PI).toBeGreaterThanOrEqual(1.5); expect(shape.inclination * 180 / Math.PI).toBeLessThanOrEqual(4)
      expect(shape.eccentricity).toBeGreaterThanOrEqual(0.02); expect(shape.eccentricity).toBeLessThanOrEqual(0.05)
    }
    expect(new Set(shapes.map(s => s.node.toFixed(3))).size).toBe(shapes.length)
    expect(orbitShape(3)).toEqual(orbitShape(3))
    // Every world leaves the flat plane, and keeps close to it.
    for (const place of orbitLayout(recipeBodies, 0)) if (place.path) expect(Math.abs(place.path.normal[1])).toBeGreaterThan(Math.cos(4.01 * Math.PI / 180))
  })
  it('sizes worlds by their bodies, with moons much smaller than planets', () => {
    const radius = (id: string) => worldRadius(PLANETS.find(recipe => recipe.id === id)!.body!.size)
    // Ares IV is a small planet on purpose (about half an ordinary world across): smaller than every other planet, larger than the moons.
    const planets = PLANETS.filter(recipe => !['moon', 'ice', 'ares'].includes(recipe.id)).map(recipe => radius(recipe.id))
    for (const moon of ['moon', 'ice']) {
      expect(radius(moon)).toBeLessThan(Math.min(...planets) * 0.7)
      expect(radius(moon)).toBeLessThan(radius('ares'))
    }
    expect(radius('ares')).toBeLessThan(Math.min(...planets))
    expect(radius('swamp')).toBeGreaterThan(radius('alpine'))
    // Every recipe says what kind of body it is.
    for (const recipe of PLANETS) expect(recipe.body, recipe.id).toBeDefined()
    // A world still forming is molten: among the hot worlds.
    expect(bodyOf({ id: 'custom', label: 'Custom', land: 0, sea: 0, glow: false, seed: 1, forming: true }).heat).toBeGreaterThan(0.9)
    expect(bodyOf({ id: 'ice~1', label: 'Glacial 2', land: 0, sea: 0, glow: false, seed: 1, recipe: 'ice' })).toMatchObject(PLANETS.find(r => r.id === 'ice')!.body!)
  })
  it('turns the inner worlds faster than the outer ones, as Kepler has it', () => {
    const turned = (index: number) => { const a = orbitLayout(recipeBodies, 0)[index], b = orbitLayout(recipeBodies, 10)[index]; return { orbit: a.orbit, moon: a.parent !== undefined, angle: between(a.position, b.position) } }
    const worlds = PLANETS.map((_, i) => turned(i)).filter(w => !w.moon).sort((a, b) => a.orbit - b.orbit)
    for (let i = 1; i < worlds.length; i++) expect(worlds[i].angle).toBeLessThan(worlds[i - 1].angle)
    // Period squared over orbit cubed is the same for all: angle times orbit to the 3/2 is constant.
    for (const world of worlds) expect(world.angle * Math.pow(world.orbit, 1.5)).toBeCloseTo(worlds[0].angle * Math.pow(worlds[0].orbit, 1.5), 6)
  })
  it('does not line the worlds up at the start', () => {
    const originalResonant = params.get('lobby.resonantOrbits')?.value
    try {
      params.set('lobby.resonantOrbits', 0)
      const angles = orbitLayout(recipeBodies, 0).filter(place => place.parent === undefined).map(place => (Math.atan2(place.position[2], place.position[0]) + Math.PI * 2) % (Math.PI * 2)).sort((a, b) => a - b)
      // No half of the sky is empty, and no two worlds start within five degrees of each other.
      const gaps = angles.map((angle, i) => (angles[(i + 1) % angles.length] - angle + Math.PI * 2) % (Math.PI * 2))
      expect(Math.max(...gaps)).toBeLessThan(Math.PI)
      expect(Math.min(...gaps)).toBeGreaterThan(5 * Math.PI / 180)
    } finally {
      if (originalResonant !== undefined) params.set('lobby.resonantOrbits', originalResonant)
    }
  })
  it('places one world for each, up to the limit, in the order given, the same every time', () => {
    for (let count = 1; count <= GALAXY_MAX + 2; count++) expect(orbitLayout(Array.from({ length: count }, () => ORDINARY_BODY), 0)).toHaveLength(Math.min(count, GALAXY_MAX))
    expect(orbitLayout(recipeBodies, 123.4)).toEqual(orbitLayout(recipeBodies, 123.4))
    expect(orbitLayout(recipeBodies, 0)[0].position).not.toEqual(orbitLayout(recipeBodies, 10)[0].position)
  })
  it('opens at the default zoom: its own share on portrait phones, lobby.zoom elsewhere', () => {
    const full = fitDistance(recipeBodies)
    expect(openingDistance(recipeBodies, 390, 844)).toBeCloseTo(full * lobbyZoomPortrait.value)
    for (const [width, height] of [[844, 390], [1024, 1366], [1440, 900]]) {
      expect(openingDistance(recipeBodies, width, height)).toBeCloseTo(full * lobbyZoom.value)
    }
  })
  it('frames the whole system at the first view, with a tenth world too', () => {
    for (const bodies of [recipeBodies, [...recipeBodies, { size: 1, heat: 0.95 }]]) {
      const reach = fitDistance(bodies) * 0.62
      for (const place of orbitLayout(bodies, 7)) expect(Math.hypot(...place.position) + place.radius).toBeLessThan(reach)
    }
  })
  it('places the current lobby destinations cleanly with zero lane overlap', () => {
    const liveRecipes = lobbyOrbitPlanets()
    const liveBodies: OrbitBody[] = liveRecipes.map(r => ({ ...(r.body ?? ORDINARY_BODY), id: r.id }))
    const original = params.get('lobby.resonantOrbits')!.value
    try {
      for (const resonance of [0, 1]) {
        params.set('lobby.resonantOrbits', resonance)
        const places = orbitLayout(liveBodies, 0, false, 'lobby')
        const lanes = liveRecipes.map((recipe, i) => ({ recipe, place: places[i] }))
          .filter(({ place }) => place.parent === undefined)
          .sort((a, b) => a.place.orbit - b.place.orbit)
        // Every world the lobby offers has a lane of its own or circles one that does, whatever
        // the list holds today (#1073: no pinned roster, so a world returned to it is covered).
        expect(lanes.length).toBeGreaterThan(0)
        for (const [k, lane] of lanes.entries()) if (k) expect(lane.place.orbit).toBeGreaterThan(lanes[k - 1].place.orbit)
        for (const [i, recipe] of liveRecipes.entries()) {
          const parent = recipe.body?.parent
          if (parent === undefined) expect(places[i].parent, recipe.id).toBeUndefined()
          else expect(places[i].parent, recipe.id).toBe(liveRecipes.findIndex(r => r.id === parent))
        }
      }
    } finally {
      params.set('lobby.resonantOrbits', original)
    }
    for (const gap of laneGaps(liveBodies)) expect(gap).toBeGreaterThanOrEqual(orbitMinGap.value - 1e-10)
    // Desktop and portrait phone opening distances remain finite and frame the graduated system cleanly.
    const reach = fitDistance(liveBodies) * 0.62
    for (const place of orbitLayout(liveBodies, 7)) expect(Math.hypot(...place.position) + place.radius).toBeLessThan(reach)
    expect(openingDistance(liveBodies, 1440, 900)).toBeGreaterThan(0)
    expect(openingDistance(liveBodies, 390, 844)).toBeGreaterThan(0)
  })

  // #747, the owner: "your alpine and glacial planets are literally smashing into each other". The
  // worlds keep circling and the view keeps drifting, so a view is judged over the whole lap at
  // every heading the drift reaches, sampled more densely here than the solver samples it.
  const lapBodies = () => lobbyOrbitPlanets().map(recipe => ({ ...(recipe.body ?? ORDINARY_BODY), id: recipe.id }))
  const lap = (bodies: OrbitBody[], start: number, samples: number) =>
    Array.from({ length: samples }, (_, k) => orbitLayout(bodies, start + LOBBY_ORBIT_PERIOD * k / samples, false, 'lobby-display'))
  const lapViewports = [
    { name: 'photographed desktop', width: 1706, height: 988, landscape: false, squeeze: false },
    { name: 'desktop', width: 1440, height: 900, landscape: false, squeeze: false },
    { name: 'phone', width: 390, height: 844, landscape: false, squeeze: true },
    { name: 'short landscape', width: 844, height: 390, landscape: true, squeeze: false },
  ]

  // #1073: nor may any world cross the Sun's disc, in front of it or behind: seen from the lobby's
  // usual low tilt the innermost ones did, so the view is chosen for the whole lap. When the lobby
  // is opened decides where the worlds stand and so which view it takes: twelve moments of a lap.
  it.each(lapViewports)('keeps unrelated globes apart and every globe off the Sun over the whole lap in the $name overview', vp => {
    const bodies = lapBodies()
    const frame = [0.5, 0.5, 1] as const
    const viewport = { width: vp.width, height: vp.height, frame, landscape: vp.landscape, squeeze: vp.squeeze,
      bounds: { left: 12, right: vp.width - 12, top: 8, bottom: vp.height - 24 }, blockers: [] }
    const home = arrivalPose(bodies, vp.width, vp.height)
    for (let k = 0; k < 12; k++) {
      const start = 1_797_444_000 + LOBBY_ORBIT_PERIOD * k / 12
      const pose = chooseLobbyOverviewPose(orbitLayout(bodies, start, false, 'lobby-display'), home, viewport, lap(bodies, start, 24))
      // Independent and denser than the solver: 120 moments of the lap at 32 headings.
      const gaps = lobbyLapGaps(lap(bodies, start, 120), pose.pitch, pose.distance, pose.yaw, viewport, 32)
      const view = `${vp.name}, arrival ${k}: pitch ${pose.pitch.toFixed(2)}, zoom ${(pose.distance / home.distance).toFixed(2)}`
      expect(gaps.pair, `two globes, ${view}`).toBeGreaterThan(0)
      expect(gaps.sun, `a globe and the Sun, ${view}`).toBeGreaterThan(0)
    }
  })



  // #1073, the owner: "tighten up the rings more on the farther planets without planetary
  // collisions". The drawn rings may sit closer than a globe is wide, so what must stay true is
  // that no two globes ever meet in space, with parallel rooms' globes standing either side of
  // the worlds on two neighbouring rings, at every limit of the ring settings. The lap test above
  // holds the same on screen at every heading.
  it('never lets two globes meet in the drawn lobby at any limit of the ring settings (#1073)', () => {
    // The worlds the lobby shows today, and the same list with each world it hides returned in
    // turn: a world coming back to the lobby is a roster this has already held, with no count or
    // lane list written here.
    const live = lobbyOrbitPlanets()
    const rosters = [live, ...PLANETS.filter(recipe => !live.includes(recipe)).map(returned => PLANETS.filter(recipe => live.includes(recipe) || recipe === returned))]
    const settings = [ringInnerRadius, ringInnerGap, ringGap, ringTaper, ringMoonRoom, ringTilt]
    const originals = settings.map(setting => setting.value)
    try {
      for (const roster of rosters) {
        const anchors = roster.map(recipe => ({ id: recipe.id, recipe: recipe.id, label: recipe.label, land: 0, sea: 0, glow: false, seed: 1 }))
        const twin = (anchor: typeof anchors[number], phase: number) => bodyOf({ ...anchor, id: `public-${anchor.id}#${phase > 0 ? 2 : 3}`, roomPhase: phase })
        // The worlds in the order of their rings, innermost first (the order does not depend on the settings).
        const alone = orbitalPaths(anchors.map(bodyOf), false, 'lobby-display')
        const ringed = anchors.filter((anchor, k) => alone[k].path).sort((a, b) => alone[anchors.indexOf(a)].orbit - alone[anchors.indexOf(b)].orbit)
        for (let corner = 0; corner < 1 << settings.length; corner++) {
          settings.forEach((setting, k) => params.set(setting.def.id, corner >> k & 1 ? setting.def.max! : setting.def.min!))
          // Two neighbouring rings at a time, a room's globe on each: the two ways they can turn
          // toward each other across the rings (ahead of one, behind the other), which with the
          // worlds themselves is every pairing the directory can place (publicDirectory.ts).
          for (let k = 1; k < ringed.length; k++) for (const [ahead, behind] of [[72, -72], [-72, 72]]) {
            const bodies = [...anchors.map(bodyOf), twin(ringed[k - 1], ahead), twin(ringed[k], behind)]
            expect(bodies.length).toBeLessThanOrEqual(GALAXY_MAX)
            const paths = orbitalPaths(bodies, false, 'lobby-display')
            const rings = paths.filter(path => path.path).sort((a, b) => a.orbit - b.orbit)
            expect(rings[0].orbit * (1 - rings[0].path!.eccentricity)).toBeGreaterThanOrEqual(ringInnerRadius.value - 1e-9)
            for (const [i, ring] of rings.entries()) if (i) expect(ring.orbit).toBeGreaterThan(rings[i - 1].orbit)
            // The lap is 150 s and the Moon's month 18 s: 450 s brings every arrangement round.
            for (let time = 0; time < 450; time += 1.5) {
              const at = paths.map(path => path.positionAt(time))
              for (let a = 0; a < at.length; a++) {
                for (let b = 0; b < a; b++) {
                  if (paths[a].parent === b || paths[b].parent === a) continue
                  const apart = Math.hypot(at[a][0] - at[b][0], at[a][1] - at[b][1], at[a][2] - at[b][2])
                  if (apart <= paths[a].radius + paths[b].radius) {
                    throw new Error(`${bodies[a].id} and ${bodies[b].id} meet at ${time} s (${apart.toFixed(3)} apart) with settings ${settings.map(setting => `${setting.def.id}=${setting.value}`).join(', ')}`)
                  }
                }
              }
            }
          }
        }
      }
    } finally {
      settings.forEach((setting, k) => params.set(setting.def.id, originals[k]))
    }
  })

  it('keeps the Moon between its neighbours\' rings while the rings leave it its whole room (#1073)', () => {
    const bodies = lapBodies()
    const original = ringMoonRoom.value
    params.set(ringMoonRoom.def.id, 1)
    try {
      const paths = orbitalPaths(bodies, false, 'lobby-display')
      const rings = paths.filter(path => path.path).sort((a, b) => a.orbit - b.orbit)
      for (const [m, moon] of paths.entries()) {
        if (moon.parent === undefined) continue
        const lane = rings.indexOf(paths[moon.parent]), inner = rings[lane - 1], outer = rings[lane + 1]
        for (let time = 0; time < 450; time += 0.75) {
          const fromSun = Math.hypot(...paths[m].positionAt(time))
          if (inner) expect(fromSun - moon.radius).toBeGreaterThan(inner.orbit * (1 + inner.path!.eccentricity))
          if (outer) expect(fromSun + moon.radius).toBeLessThan(outer.orbit * (1 - outer.path!.eccentricity))
        }
      }
    } finally {
      params.set(ringMoonRoom.def.id, original)
    }
  })

  // #747: an open card's view turns with the formation, and its heading is chosen once for the lap
  // ahead as the frame draws it. Live settled states measured on 16 December 2026 (card open,
  // framing, orbit compression, card top, pose and display clock), from the issue's calibrated run.
  const followBodies = () => lobbyOrbitPlanets().map(recipe => ({ ...(recipe.body ?? ORDINARY_BODY), id: recipe.id }))
  const followCase = (c: { w: number; h: number; id: string; framing: readonly [number, number, number]; compression: number; cardTop: number; yaw: number; clock: number }, yawMax: number, pitchMax: number) => {
    const bodies = followBodies()
    return chooseFollowHeading({
      bodies, index: bodies.findIndex(body => body.id === c.id), clock: c.clock, pose: { yaw: c.yaw, pitch: 0.16, distance: 16.263 },
      yawMax, pitchMax, width: c.w, height: c.h, framing: c.framing, compression: c.compression, squeezeWidth: c.w, landscape: false, cardTop: c.cardTop,
    })
  }
  const tropic390 = { w: 390, h: 844, id: 'archipelago', framing: [0.5, 0.7774, 1] as const, compression: 1, cardTop: 352, yaw: 2.6778, clock: 1797490444.424 }
  const fire320 = { w: 320, h: 568, id: 'volcanic', framing: [0.5, 0.7567, 1] as const, compression: 0.6732, cardTop: 252, yaw: 2.8972, clock: 1797490426.529 }

  // The rings' radii are tuned (#1073), so these do not rest on one recorded moment being crowded.
  // They hold what must stay true of a choice at eight headings round each recorded state, whether
  // the lap is clear from there or not.
  const followHeadings = <T extends { yaw: number }>(c: T): T[] => Array.from({ length: 8 }, (_, k) => ({ ...c, yaw: c.yaw + k * Math.PI / 4 }))
  const everyPlanetClear = (choice: { hard: number; otherSun: number }) => choice.hard >= 0 && choice.otherSun >= 0

  it('turns a phone selection within the registry limit, leaves a clear lap alone and never calls a crowded one clear', () => {
    for (const c of followHeadings(tropic390)) {
      // The flat heading as it is: unrelated globes cross, or a globe meets the card or the Sun, over the lap.
      const unturned = followCase(c, 0, 0.16)
      const chosen = followCase(c, 0.35, LOBBY_FOLLOW_MAX_PITCH)
      expect(Math.abs(chosen.turn)).toBeLessThanOrEqual(0.35 + 1e-9)
      if (chosen.rule !== 'least-bad') {
        expect(chosen.hard).toBeGreaterThanOrEqual(0)
        expect(chosen.selectedShown).toBe(true)
      }
      if (everyPlanetClear(unturned)) expect([chosen.turn, chosen.pitch]).toEqual([0, 0.16])
      // Room to turn never chooses worse than standing still on a crowded lap.
      else if (unturned.hard < 0 && chosen.selectedShown === unturned.selectedShown) expect(chosen.hard).toBeGreaterThanOrEqual(unturned.hard)
    }
  })

  it('spends one turn budget from the tap, counting what the view has turned already', () => {
    const bodies = followBodies()
    const base = {
      bodies, index: bodies.findIndex(body => body.id === tropic390.id), clock: tropic390.clock, pose: { yaw: tropic390.yaw, pitch: 0.16, distance: 16.263 },
      yawMax: 0.35, pitchMax: LOBBY_FOLLOW_MAX_PITCH, width: tropic390.w, height: tropic390.h, framing: tropic390.framing,
      compression: tropic390.compression, squeezeWidth: tropic390.w, landscape: false, cardTop: tropic390.cardTop,
    }
    // Already turned most of the way (the first framing and the orbits' drift since the tap):
    // whatever is chosen, the total from the tap stays within the registry's limit.
    for (const turned of [0.3, -0.3, 0.35]) {
      const chosen = chooseFollowHeading({ ...base, turned })
      expect(Math.abs(turned + chosen.turn), String(turned)).toBeLessThanOrEqual(0.35 + 1e-9)
    }
    // A jump past the budget (a clock discontinuity): no further turn, and no long enumeration.
    for (const turned of [0.5, -2, 1e6]) {
      let steps = 0
      const search = followHeadingSearch({ ...base, turned })
      let step = search.next()
      while (!step.done) { steps++; step = search.next() }
      expect(step.value.turn, String(turned)).toBe(0)
      expect(steps, String(turned)).toBeLessThanOrEqual(5)
    }
  })

  it('tilts up from the default flat view only when it cannot clear every planet, and never past a chosen tilt', () => {
    for (const c of followHeadings(fire320)) {
      // A tilt chosen in the studies (pitchMax = the tilt itself) is kept, whatever the result.
      const held = followCase(c, 0.35, 0.16)
      expect(held.pitch).toBe(0.16)
      const withFallback = followCase(c, 0.35, LOBBY_FOLLOW_MAX_PITCH)
      expect(withFallback.pitch).toBeGreaterThanOrEqual(0.16)
      expect(withFallback.pitch).toBeLessThanOrEqual(LOBBY_FOLLOW_MAX_PITCH + 1e-9)
      expect(Math.abs(withFallback.turn)).toBeLessThanOrEqual(0.35 + 1e-9)
      if (withFallback.rule !== 'least-bad') expect(withFallback.hard).toBeGreaterThanOrEqual(0)
      // The flat view is kept whenever it clears every planet within the limit; a steeper one is
      // taken only when it does not.
      if (held.rule === 'all-clear') expect(withFallback).toEqual(held)
      if (withFallback.pitch > 0.16) expect(held.rule).not.toBe('all-clear')
      // Where nothing meets the requirements, the least bad is ranked by its true worst gap.
      const unturned = followCase(c, 0, 0.16)
      if (held.rule === 'least-bad' && held.selectedShown === unturned.selectedShown) expect(held.hard).toBeGreaterThanOrEqual(unturned.hard)
    }
  })

  it('never calls a pose clear when the selected world is not drawn', () => {
    // A view drawn six times too large for its frame, so only what stands near the Sun's line is
    // on it and most worlds are off it for the whole lap. Whichever world and moment, a selected
    // world that is not drawn is never called clear.
    const bodies = followBodies()
    let unseen = 0
    for (const [index, body] of bodies.entries()) for (let k = 0; k < 4; k++) {
      const cropped = chooseFollowHeading({
        bodies, index, clock: 1797490444.424 + k * LOBBY_ORBIT_PERIOD / 4, pose: { yaw: 0.6, pitch: 0.16, distance: 16.263 },
        yawMax: 0.35, pitchMax: 0.16, width: 40, height: 40, framing: [0.5, 0.5, 6], compression: 1, squeezeWidth: undefined, landscape: false,
      })
      if (!cropped.selectedShown) { unseen++; expect(cropped.rule, body.id).toBe('least-bad'); expect(cropped.hard, body.id).toBeLessThan(0) }
      else if (cropped.rule !== 'least-bad') expect(cropped.hard, body.id).toBeGreaterThanOrEqual(0)
    }
    expect(unseen).toBeGreaterThan(0)
  })

  it('keeps a clear desktop selection and spreads the search over frames', () => {
    const bodies = followBodies()
    for (let k = 0; k < 8; k++) {
      const input = {
        bodies, index: bodies.findIndex(body => body.id === 'alpine'), clock: 1_797_444_000, pose: { yaw: 0.25 + k * Math.PI / 4, pitch: 0.16, distance: 16.31 },
        yawMax: 0.35, pitchMax: LOBBY_FOLLOW_MAX_PITCH, width: 1706, height: 988, framing: [0.5, 0.5, 1] as const, compression: 1, squeezeWidth: undefined, landscape: false, cardTop: 611,
      }
      let steps = 0
      const search = followHeadingSearch(input)
      let result = search.next()
      while (!result.done) { steps++; result = search.next() }
      expect(result.value).toEqual(chooseFollowHeading(input))
      expect(Math.abs(result.value.turn)).toBeLessThanOrEqual(0.35 + 1e-9)
      if (result.value.rule !== 'least-bad') expect(result.value.hard).toBeGreaterThanOrEqual(0)
      // A lap that is clear as it stands is kept at once, unturned; any other takes more than one look.
      if (everyPlanetClear(chooseFollowHeading({ ...input, yawMax: 0, pitchMax: 0.16 }))) {
        expect(steps).toBe(0)
        expect([result.value.turn, result.value.pitch]).toEqual([0, 0.16])
      } else expect(steps).toBeGreaterThan(0)
    }
  })


  // #747: the heading choice driven frame by frame through the tap, the selection's ease, the search and
  // the chosen turn's ease, on the ordinary clock (the browser check on 17 December 2026: on a phone the
  // choice was cancelled with no input, or still pending at 6 s, and on desktop the turn beyond the
  // formation's reached 0.3557 against 0.35). The frame's own state is set as the live frame has it.
  const followRig = (c: { w: number; h: number; id: string; framing: readonly [number, number, number]; compression: number; cardTop: number; yaw: number; clock: number }) => {
    const worlds = lobbyOrbitPlanets().map(recipe => ({ id: recipe.id }))
    const pose = { yaw: c.yaw, pitch: 0.16, distance: 16.263 }
    const g: Galaxy = Object.assign(Object.create(Galaxy.prototype), {
      options: { worlds, bannerDrawnTop: () => c.cardTop }, hostWidth: c.w, hostHeight: c.h, framing: [...c.framing], orbitCompression: c.compression,
      drawnSqueezeWidth: c.w < c.h ? c.w : undefined, reduced: { matches: false }, chosen: -1, drag: null, pointers: new Set([1]), backdrop: 1,
      opening: null, flight: undefined, clockHold: false, present: { now: 0 }, target: [0, 0, 0], reach: pose.distance, markRig: { pose: null },
      returnTo: null, motionScale: 1, orbitClock: c.clock, followClock: c.clock, yaw: pose.yaw, pitch: pose.pitch, distance: pose.distance,
      swingYaw: { aim: pose.yaw, aimSpeed: 0, view: pose.yaw, viewSpeed: 0 }, swingPitch: { aim: pose.pitch, aimSpeed: 0, view: pose.pitch, viewSpeed: 0 },
      shown: { yaw: pose.yaw, pitch: pose.pitch }, restSpeed: { pitch: 0, zoom: 0 }, handled: performance.now(), freshPose: () => ({ ...pose }),
    })
    // The tap: selectBiome, then frameSelection's flat pose (the heading kept) eased to once the finger lifts.
    g.selectBiome(c.id)
    Object.assign(g, { followPending: true, selectionPose: { ...pose }, pendingEase: { ...pose } })
    const anchor = g['followAnchor'] as number
    // What the heading choice reads as already spent, the last time it read it (when it commits a choice).
    const readSpent = Object.getOwnPropertyDescriptor(Galaxy.prototype, 'followTurned')!.get!
    let lastSpent = 0
    Object.defineProperty(g, 'followTurned', { get() { return (lastSpent = readSpent.call(this)) } })
    const beyond = () => g['yaw'] + LOBBY_FOLLOW_RATE * g['orbitClock'] - anchor
    const fit = { lag: 0, framing: c.framing, compression: c.compression }
    const frame = (ms: number, f = fit) => {
      g['present'].now += ms
      if (!g['clockHold']) g['orbitClock'] += Math.min(0.25, ms / 1000) * g['motionScale']
      g['swing'](ms / 1000, !g['drag'] && !g['reduced'].matches && !g['clockHold'])
      g['stepFollowSearch'](f, ms / 1000)
    }
    return { g, beyond, frame, fit, spent: () => lastSpent }
  }
  const tropicTap = { w: 390, h: 844, id: 'archipelago', framing: [0.5, 0.7774, 1] as const, compression: 1, cardTop: 352, yaw: 2.6778, clock: 1797490444.424 }
  const alpineTap = { w: 1706, h: 988, id: 'alpine', framing: [0.5, 0.5, 1] as const, compression: 1, cardTop: 611, yaw: 0.25, clock: 1_797_444_000 }

  // How far a world of the live list stands from the nearer seat, rad, as the view sees it now. A
  // moon is seated by its planet. And the most a world's own uneven pace moves its bearing between
  // two moments of a lap in a view that turns at the steady rate: four times its eccentricity.
  const wrapAngle = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle))
  const offSeat = (g: Galaxy, id: string) => {
    const bodies = followBodies(), places = orbitLayout(bodies, g['orbitClock'], false, 'lobby-display')
    const index = bodies.findIndex(body => body.id === id), place = places[places[index].parent ?? index]
    const bearing = Math.atan2(place.position[0], place.position[2]) - g['yaw'], seat = selectSeatAngle.value
    return Math.min(Math.abs(wrapAngle(bearing - seat)), Math.abs(wrapAngle(bearing + seat)))
  }
  const paceSwing = () => 4 * Math.max(...orbitalPaths(followBodies(), false, 'lobby-display').map(place => place.path?.eccentricity ?? 0))

  // The owner, 24 December 2026 (#1030): "continue slowly rotating it into an advantageous position
  // where it's near enough to the camera to get a great look without being like frontend center and
  // blocking the sun... Ensure any ongoing transitions are extremely slow and smooth and graceful."
  it.each([
    ['phone Tropic at 60 fps', tropicTap, 1000 / 60], ['phone Tropic at 8 fps', tropicTap, 125],
    ['desktop Alpine at 60 fps', alpineTap, 1000 / 60], ['desktop Alpine at 7 fps', alpineTap, 150],
  ])('finishes the heading choice through the eases on the ordinary clock, then turns slowly to the seat: %s', (_, c, ms) => {
    const { g, beyond, frame } = followRig(c)
    const pace = LOBBY_FOLLOW_RATE * selectSeatSpeed.value * Math.min(0.25, ms / 1000)
    let last = beyond(), fastest = 0, t = 0
    const step = () => { frame(ms); t += ms; fastest = Math.max(fastest, Math.abs(beyond() - last)); last = beyond() }
    for (let i = 0; i < 3; i++) step()
    g['pointers'].clear()
    while (t < 40_000 && (g['followPending'] || g['returnTo'])) step()
    // No input was given: the choice is made, never cancelled by the eases' own time.
    expect(g['followPending'], 'still pending').toBe(false)
    const choice = g['followChoice'] as { turn: number; other?: boolean } | null
    expect(choice, 'cancelled without input').not.toBeNull()
    // The slow turn runs on after the choice, and ends.
    while (t < 300_000 && g['seatGlide']) step()
    expect(g['seatGlide'] ?? null, 'still turning').toBeNull()
    // In no frame, the eases included, did the view turn faster beyond the formation than the worlds
    // themselves go round (the registry's share of their pace).
    expect(fastest).toBeLessThanOrEqual(pace + 1e-6)
    // It took the shorter way: never more than the farther of the two seats is from a world behind
    // or in front of the Sun, with the heading choice's own small turn. To the other seat, taken
    // only when the nearer one is crowded, the shorter way is at most half a turn.
    const seat = selectSeatAngle.value
    const farthest = choice?.other ? Math.PI : Math.max(seat, Math.PI - seat)
    expect(Math.abs(beyond())).toBeLessThanOrEqual(farthest + selectYawMax.value + paceSwing() + 1e-6)
    // The open world stands at a seat, off it by no more than the heading choice may turn.
    expect(offSeat(g, c.id)).toBeLessThanOrEqual(selectYawMax.value + paceSwing() + 1e-6)
    // And the view holds it while the worlds circle.
    const landed = beyond()
    for (let i = 0; i < 4000 / ms; i++) step()
    expect(Math.abs(beyond() - landed)).toBeLessThan(1e-5)
  })

  it('seats every world of the live list, from any heading and moment, at the worlds\' own pace or slower', () => {
    const ms = 50, pace = LOBBY_FOLLOW_RATE * selectSeatSpeed.value * ms / 1000, swing = paceSwing()
    let seated = 0
    for (const body of followBodies()) for (const k of [0, 1]) for (const h of [0, 1, 2]) {
      const tap = { ...tropicTap, id: body.id, clock: tropicTap.clock + k * LOBBY_ORBIT_PERIOD / 2 + 7 * h, yaw: tropicTap.yaw + h * 2 * Math.PI / 3 }
      const { g, beyond, frame } = followRig(tap)
      g['pointers'].clear()
      let last = beyond(), fastest = 0, t = 0
      while (t < 300_000 && (g['followPending'] || g['returnTo'] || g['seatGlide'])) {
        frame(ms); t += ms; fastest = Math.max(fastest, Math.abs(beyond() - last)); last = beyond()
      }
      const at = `${body.id} moment ${k} heading ${h}`
      expect(g['followPending'], `${at}: still pending`).toBe(false)
      expect(g['seatGlide'] ?? null, `${at}: still turning`).toBeNull()
      expect(fastest, `${at}: faster than the worlds`).toBeLessThanOrEqual(pace + 1e-6)
      // A world the view cannot keep in sight is not followed, and not turned to.
      if (!g['followSelected']) continue
      seated++
      expect(offSeat(g, body.id), `${at}: off its seat`).toBeLessThanOrEqual(selectYawMax.value + swing + 1e-6)
    }
    expect(seated).toBeGreaterThan(0)
  })

  // #1030: the seats mirror each other but the worlds beside them do not, so a world can be crowded
  // at one seat through its whole lap and clear at the other. The longer turn to the other seat is
  // for that case only. A player must never be turned the long way round for nothing: not when the
  // nearer seat was clear, and not to a seat that is crowded too.
  it('takes the other seat only when nothing is clear round the nearer one, and only if the other clears', () => {
    const ms = 50, clear = (choice: { rule: string } | null) => choice?.rule === 'clear' || choice?.rule === 'all-clear'
    const settle = (tap: typeof tropicTap) => {
      const rig = followRig(tap)
      rig.g['pointers'].clear()
      for (let t = 0; t < 60_000 && (rig.g['followPending'] || rig.g['returnTo']); t += ms) rig.frame(ms)
      expect(rig.g['followPending'], `${tap.id}: still pending`).toBe(false)
      const choice = rig.g['followChoice'] as { rule: string; turn: number; other?: boolean } | null
      // Where the choice sends the view, as its heading beyond the formation's turn.
      return { choice, heading: (rig.g['followFrom'] as number) + (choice?.turn ?? 0) }
    }
    const original = selectSeatOther.value
    try {
      for (const body of followBodies()) for (const k of [0, 1]) for (const h of [0, 1, 2]) {
        const tap = { ...tropicTap, id: body.id, clock: tropicTap.clock + k * LOBBY_ORBIT_PERIOD / 2 + 7 * h, yaw: tropicTap.yaw + h * 2 * Math.PI / 3 }
        const at = `${body.id} moment ${k} heading ${h}`
        params.set(selectSeatOther.def.id, 0)
        const nearer = settle(tap)
        params.set(selectSeatOther.def.id, 1)
        const either = settle(tap)
        if (either.choice?.other) {
          expect(clear(nearer.choice), `${at}: left a clear nearer seat`).toBe(false)
          expect(clear(either.choice), `${at}: took a crowded other seat`).toBe(true)
        } else {
          // Nothing changed for this opening: the same heading as with the rule off.
          expect(either.choice?.rule, `${at}: rule`).toBe(nearer.choice?.rule)
          expect(either.heading, `${at}: heading`).toBeCloseTo(nearer.heading, 9)
        }
      }
    } finally {
      params.set(selectSeatOther.def.id, original)
    }
  })

  // #1030: the wordmark, the Sun and the card stood on a figure read from where the worlds were each
  // frame, so the centring followed them round. With a world seated the figure is read once, from
  // everything the view will show, and held.
  it.each([['phone Tropic', tropicTap], ['desktop Alpine', alpineTap]])('holds one reach for the centring through the turn and a lap, and no world leaves it: %s', (_, c) => {
    const { g, frame } = followRig(c)
    const bodies = followBodies(), ms = 100
    // The tap, as frameSelection records it: this card takes its world to a seat.
    g['seatOpen'] = true
    g['pointers'].clear()
    let t = 0
    while (t < 40_000 && (g['followPending'] || g['returnTo'])) { frame(ms); t += ms }
    expect(g['followPending']).toBe(false)
    expect(g['followSelected']).toBe(true)
    const pose = g['selectionPose'] as { pitch: number; distance: number }
    const held = g['seatedReach'](1, 1) as { above: number; below: number }
    expect(held).toBeDefined()
    // Through the rest of the slow turn and a whole lap after it, at the selected tilt and distance.
    let lapLeft = LOBBY_ORBIT_PERIOD * 1000, worstAbove = -Infinity, worstBelow = -Infinity
    while (t < 600_000 && (g['seatGlide'] || lapLeft > 0)) {
      frame(ms); t += ms
      if (!g['seatGlide']) lapLeft -= ms
      expect(g['seatedReach'](1, 1)).toEqual(held)
      const view = poseView({ yaw: g['yaw'], pitch: pose.pitch, reach: pose.distance, target: [0, 0, 0] }, 0.62)
      const { project, sun } = overviewProjection(view, { width: c.w, height: c.h, frame: [0.5, 0.5, 1] })
      for (const place of orbitLayout(bodies, g['orbitClock'], false, 'lobby-display')) {
        const disc = project(place.position, place.radius)
        if (!disc.visible) continue
        worstAbove = Math.max(worstAbove, sun.y - disc.y + disc.limb - held.above)
        worstBelow = Math.max(worstBelow, disc.y - sun.y + disc.limb - held.below)
      }
    }
    expect(g['seatGlide'] ?? null).toBeNull()
    // Read at a heading every few degrees and a dozen moments of a lap, so a world may pass it by a
    // pixel or two between them: far inside the room the card keeps under a globe for its name.
    expect(worstAbove).toBeLessThanOrEqual(3)
    expect(worstBelow).toBeLessThanOrEqual(3)
  })

  // #1030: on a 2560 px window the wordmark came apart and back with a card open, each time the
  // farthest world rose a few pixels on its tilted ring and came within the name's clear space.
  it('stands the name clear of every seated world, or as high as the card leaves room for', () => {
    const { g } = followRig(alpineTap)
    g['seatOpen'] = true
    const pose = g['selectionPose'] as { pitch: number; distance: number }
    const view = poseView({ yaw: g['yaw'], pitch: pose.pitch, reach: pose.distance, target: [0, 0, 0] }, 0.62)
    const sunY = overviewProjection(view, { width: alpineTap.w, height: alpineTap.h, frame: [0.5, 0.5, 1] }).sun.y
    const reach = g['seatedReach'](1, 1) as { above: number; below: number }
    const markFrame = { mode: 7, screen: { x: 0, y: 0, unit: 0.3 }, system: 9, correction: 0 }
    const box = (rise: number) => g['projectMarkBox'](raisePlacement(placeWordmark(7, view, markFrame.screen, markFrame.system), rise), view)
    let lifted = 0, capped = 0, left = 0
    for (let rise = 0; rise < 6; rise += 0.25) for (const cardTop of [400, 440, 2000]) {
      Object.assign(g, { markFrame, overviewMarkRise: rise, markSamples: new Float64Array(36) })
      const lift = g['seatMarkLift'](1, 0, cardTop) as number, at = `rise ${rise}, card at ${cardTop}`
      const before = box(rise), after = box(rise + lift)
      const gap = (b: typeof before) => sunY - (b.y + b.height) - reach.above, wanted = (b: typeof before) => b.height * MARK_GLOBE_CLEARANCE
      // The whole column still fits: the top inset, the name, the Sun, the worlds and the card.
      const column = (b: typeof before) => sunY - b.y + reach.below
      expect(lift, at).toBeGreaterThanOrEqual(0)
      if (gap(before) >= wanted(before)) { expect(lift, at).toBe(0); left++; continue }
      if (gap(after) >= wanted(after) - 2) lifted++
      else { expect(column(after), at).toBeGreaterThan(cardTop - 80); capped++ }
      if (lift > 0) expect(column(after), at).toBeLessThan(cardTop)
    }
    expect(lifted, 'never had to lift the name').toBeGreaterThan(0)
    expect(capped, 'never ran out of room').toBeGreaterThan(0)
    expect(left, 'never left a clear name alone').toBeGreaterThan(0)
  })

  it('keeps the one small turn budget when the seat is turned off on the registry', () => {
    const original = selectSeatSpeed.value
    params.set(selectSeatSpeed.def.id, 0)
    try {
      for (const [c, ms] of [[tropicTap, 1000 / 60], [alpineTap, 150]] as const) {
        const { g, beyond, frame, spent } = followRig(c)
        let most = 0, t = 0
        for (let i = 0; i < 3; i++) { frame(ms); most = Math.max(most, Math.abs(beyond())) }
        g['pointers'].clear()
        while (t < 40_000 && (g['followPending'] || g['returnTo'])) { frame(ms); t += ms; most = Math.max(most, Math.abs(beyond())) }
        expect(g['followPending'], 'still pending').toBe(false)
        const choice = g['followChoice'] as { turn: number } | null
        expect(choice, 'cancelled without input').not.toBeNull()
        expect(g['seatGlide'] ?? null).toBeNull()
        // The chosen turn lands on top of what the budget had spent when the choice was made, and the
        // turn beyond the formation's, from the tap, never passes the registry's limit, its eases included.
        const landed = beyond()
        expect(Math.abs(landed - (spent() + choice!.turn))).toBeLessThan(1e-5)
        for (let i = 0; i < 4000 / ms; i++) { frame(ms); most = Math.max(most, Math.abs(beyond())) }
        expect(most).toBeLessThanOrEqual(selectYawMax.value + 1e-6)
        expect(Math.abs(beyond() - landed)).toBeLessThan(1e-5)
      }
    } finally {
      params.set(selectSeatSpeed.def.id, original)
    }
  })

  // A search can be dropped or cancelled only while it is in flight. It runs for a wall-clock budget
  // each frame (FOLLOW_SEARCH_MS), so on a fast machine it can finish in the frame it begins in: a
  // clock that advances a fixed step per reading gives each frame the same few search steps anywhere.
  const steadyClock = () => {
    let now = 0
    return vi.spyOn(performance, 'now').mockImplementation(() => (now += 0.5))
  }
  // The tap driven until its search begins or its choice is made, whichever comes first.
  const beginSearch = (tap: typeof tropicTap) => {
    const rig = followRig(tap)
    rig.g['pointers'].clear()
    for (let i = 0; i < 600 && !rig.g['followSearch'] && rig.g['followPending']; i++) rig.frame(1000 / 60)
    return rig
  }
  // A tap whose choice takes more than a frame: the recorded one first, then other worlds, moments
  // and headings of the live list. The rings are tuned (#1073): at one recorded moment the first pose
  // tried may already be clear, and the choice is then made within the frame it begins in.
  const tapInFlight = () => {
    const taps = [tropicTap, ...followBodies().flatMap(body => [0, 1, 2, 3, 4, 5].flatMap(k => [0, 1, 2, 3].map(h => (
      { ...tropicTap, id: body.id, clock: tropicTap.clock + k * LOBBY_ORBIT_PERIOD / 6, yaw: tropicTap.yaw + h * Math.PI / 2 }))))]
    const tap = taps.find(each => beginSearch(each).g['followSearch'])
    if (!tap) throw new Error('no tap of the live list leaves a heading search in flight after a frame')
    return tap
  }

  it('lets the heading choice finish while the frame fit only creeps, and starts again when it really moves', () => {
    const { g, frame, fit } = followRig(tropicTap)
    g['pointers'].clear()
    // A goal that drifts slowly with the worlds and an easing lag that comes and goes, all under a pixel.
    let t = 0
    while (t < 40_000 && (g['followPending'] || g['returnTo'])) {
      t += 1000 / 60
      frame(1000 / 60, { ...fit, lag: Math.round(t / 50) % 2 ? 0.003 : 0, framing: [0.5, 0.7774 + 0.0001 * t / 1000, 1] })
    }
    expect(g['followPending']).toBe(false)
    expect(g['followChoice']).not.toBeNull()
    // A card that changes size moves the fit for real: a search in progress is dropped and begun again.
    const clock = steadyClock()
    try {
      const { g: h, frame: step } = beginSearch(tapInFlight())
      expect(h['followSearch']).not.toBeNull()
      step(1000 / 60, { ...fit, lag: 0.05, framing: [0.5, 0.72, 1] })
      expect(h['followSearch']).toBeNull()
      expect(h['followPending']).toBe(true)
    } finally {
      clock.mockRestore()
    }
  })

  it('still cancels the heading choice on a clock jump and manual input, and leaves reduced motion alone', () => {
    const clock = steadyClock()
    try {
      const begin = beginSearch, flightTap = tapInFlight()
      const startSearch = (rig: ReturnType<typeof followRig>) => {
        expect(rig.g['followSearch'], 'the search has begun').not.toBeNull()
        expect(rig.g['followPending'], 'the choice is still under way').toBe(true)
        expect(rig.g['followChoice'], 'no choice yet').toBeNull()
      }
      // A jump of the orbit clock (a held clock let go, a long hidden tab) inside one frame.
      const jumped = begin(flightTap)
      startSearch(jumped)
      jumped.g['orbitClock'] += 30
      for (let i = 0; i < 600; i++) jumped.frame(1000 / 60)
      expect(jumped.g['followPending']).toBe(false)
      expect(jumped.g['followChoice']).toBeNull()
      // The player's own control: no choice after it, however long the card stays open.
      const manual = begin(flightTap)
      startSearch(manual)
      manual.g['cancelFollowSearch']()
      for (let i = 0; i < 600; i++) manual.frame(1000 / 60)
      expect(manual.g['followPending']).toBe(false)
      expect(manual.g['followChoice']).toBeNull()
      // Reduced motion: no search and no turn of its own.
      const still = followRig(tropicTap)
      Object.assign(still.g, { reduced: { matches: true } })
      still.g['pointers'].clear()
      for (let i = 0; i < 300; i++) still.frame(1000 / 60)
      expect(still.g['followSearch']).toBeNull()
      expect(still.g['followChoice']).toBeNull()
    } finally {
      clock.mockRestore()
    }
  })

  // #747 (7799421161): at 320x568 Fire the choice was scored with the banner fit of the view it started
  // from (compression 0.923); the turned view draws a different fit (0.700) and the same pose went from
  // +0.14 to -2.33 px. Each scored moment must draw the fit its own view gives (lobbyBannerFit).
  const liveFitScore = (bodies: OrbitBody[], index: number, c: { w: number; h: number; clock: number; cardTop: number },
    fit: { frame: readonly [number, number, number]; top: number; bannerTop: number; markHalf: number; pan: number },
    yaw: number, pitch: number, distance: number) => {
    let worst = Infinity
    for (let k = 0; k < 24; k++) {
      const t = LOBBY_ORBIT_PERIOD * k / 24
      const places = orbitLayout(bodies, c.clock + t, false, 'lobby-display')
      const view = poseView({ yaw: yaw - LOBBY_FOLLOW_RATE * t, pitch, reach: distance, target: [0, 0, 0] }, 0.62)
      const live = lobbyBannerFit(fit.frame, places, view, c.w, c.h, fit.top, fit.bannerTop, fit.markHalf)
      const framing = [live.frame[0], live.frame[1] + fit.pan / c.h, live.frame[2]] as const
      const { project, sun } = overviewProjection(view, { width: c.w, height: c.h, frame: framing })
      const transform = lobbyOrbitTransform(places, view, c.w, c.h, framing, c.w)
      const drawn = lobbyDrawnPositions(places, view, transform, live.compression, true)
      const discs = places.map((place, i) => project(drawn[i], place.radius))
      for (let a = 0; a < discs.length; a++) {
        const A = discs[a]
        if (!A.visible) return -Infinity
        worst = Math.min(worst, A.x - A.limb, c.w - A.x - A.limb, A.y - A.limb, c.h - A.y - A.limb, c.cardTop - (A.y + A.limb))
        if (a === index) worst = Math.min(worst, Math.hypot(A.x - sun.x, A.y - sun.y) - A.limb - sun.radius)
        for (let b = 0; b < a; b++) {
          if (places[a].parent === b || places[b].parent === a || !discs[b].visible) continue
          worst = Math.min(worst, Math.hypot(A.x - discs[b].x, A.y - discs[b].y) - A.limb - discs[b].limb)
        }
      }
    }
    return worst
  }
  // A heading where scoring every moment with the starting view's fit (the previous search) passed a pose
  // as all-clear (+0.43 px) that the live fit draws overlapping (-0.73 px), found on 17 December 2026.
  const fireTap = { w: 320, h: 568, id: 'volcanic', clock: 1797490426.529, yaw: 2 * Math.PI / 3, cardTop: 250 }
  const fireFit = { frame: [0.5, 0.5, 1] as const, top: 20, bannerTop: 250, markHalf: 14, pan: 0 }

  it('never passes a pose as clear that the live banner fit of its own view overlaps', () => {
    const bodies = followBodies(), index = bodies.findIndex(body => body.id === fireTap.id), distance = 16.263
    // The fit the starting view draws, which the previous search used for every moment.
    const start = lobbyBannerFit(fireFit.frame, orbitLayout(bodies, fireTap.clock, false, 'lobby-display'),
      poseView({ yaw: fireTap.yaw, pitch: 0.16, reach: distance, target: [0, 0, 0] }, 0.62), fireTap.w, fireTap.h, fireFit.top, fireFit.bannerTop, fireFit.markHalf)
    const input = {
      bodies, index, clock: fireTap.clock, pose: { yaw: fireTap.yaw, pitch: 0.16, distance }, yawMax: 0.35, pitchMax: LOBBY_FOLLOW_MAX_PITCH,
      width: fireTap.w, height: fireTap.h, framing: start.frame, compression: start.compression, squeezeWidth: fireTap.w, landscape: false,
      cardTop: fireTap.cardTop,
    }
    const chosen = chooseFollowHeading({ ...input, bannerFit: fireFit })
    // This case has a clear pose within the limits (the search found one on 17 December 2026), so the
    // choice must be a clear one and the check below is not vacuous.
    expect(chosen.rule).not.toBe('least-bad')
    expect(chosen.selectedShown).toBe(true)
    expect(Math.abs(chosen.turn)).toBeLessThanOrEqual(0.35 + 1e-9)
    // What the player sees: the chosen pose redrawn independently over the lap, each moment with the
    // live fit its own view draws (the Moon at its own phase), keeps every globe apart and on screen.
    const live = liveFitScore(bodies, index, fireTap, fireFit, fireTap.yaw + chosen.turn, chosen.pitch, distance)
    expect(live, `${chosen.rule} turn ${chosen.turn.toFixed(3)} pitch ${chosen.pitch}`).toBeGreaterThanOrEqual(-0.05)
  })

  // #747 (7800476195): a settled automatic choice kept across a rotation was judged in the other layout. One
  // re-check on the orientation change: the pose is kept while it is still clear, else chosen again from the
  // tap's own budget; nothing after manual control.
  // The tests below are about a pose that settled clear, so the rig starts from a tap whose lap
  // can be cleared: the recorded one first, then other worlds and moments of the live list. The
  // rings and the roster are tuned (#1073), and one recorded moment need not stay clearable.
  const settleRig = (ms = 1000 / 60) => {
    const taps = [tropicTap, ...followBodies().flatMap(body => [0, 1, 2].map(k => ({ ...tropicTap, id: body.id, clock: tropicTap.clock + k * LOBBY_ORBIT_PERIOD / 3 })))]
    for (const tap of taps) {
      const rig = followRig(tap)
      rig.g['pointers'].clear()
      for (let t = 0; t < 40_000 && (rig.g['followPending'] || rig.g['returnTo']); t += ms) rig.frame(ms)
      for (let i = 0; i < 30; i++) rig.frame(ms)
      const choice = rig.g['followChoice'] as { hard: number } | null
      if (choice && choice.hard >= 0) return { ...rig, id: tap.id }
    }
    throw new Error('no world of the live list settles clear at any of the moments tried')
  }
  const rotate = (rig: ReturnType<typeof settleRig>, cardTop: number) => {
    Object.assign(rig.g, { options: { ...rig.g['options'], bannerDrawnTop: () => cardTop } })
    rig.g['recheckOnRotation']()
  }
  const runOut = (rig: ReturnType<typeof settleRig>) => {
    for (let t = 0; t < 40_000 && (rig.g['followPending'] || rig.g['returnTo']); t += 1000 / 60) rig.frame(1000 / 60)
    for (let i = 0; i < 120; i++) rig.frame(1000 / 60)
  }
  // Where the view is heading beyond the formation's turn: where it is, and what is left of its slow turn to the seat.
  const headingFor = (rig: ReturnType<typeof settleRig>) => rig.beyond() + ((rig.g['seatGlide'] as { remaining: number } | null | undefined)?.remaining ?? 0)

  it('keeps a settled automatic pose across a rotation while it is still clear there', () => {
    const rig = settleRig()
    const first = rig.g['followChoice'] as { turn: number; hard: number }
    expect(first.hard).toBeGreaterThanOrEqual(0)
    // The slow turn to the seat may still be under way: what must not change is where it ends.
    const before = headingFor(rig)
    rotate(rig, tropicTap.cardTop)
    expect(rig.g['followPending']).toBe(true)
    runOut(rig)
    expect(rig.g['followPending']).toBe(false)
    expect((rig.g['followChoice'] as { turn: number }).turn).toBe(0)
    expect(Math.abs(headingFor(rig) - before)).toBeLessThan(1e-5)
  })

  it('chooses again after a rotation that breaks the pose, once, from the headings round the same seat', () => {
    const rig = settleRig()
    // A layout where the kept pose fails: the card's top now sits above the scene.
    rotate(rig, 150)
    runOut(rig)
    expect(rig.g['followPending']).toBe(false)
    expect(rig.g['followRecheck']).toBe(false)
    const second = rig.g['followChoice'] as { turn: number; hard: number }
    // The kept pose failed here (else it would be kept clear, unturned), so the full search ran.
    expect(second.turn !== 0 || second.hard < 0).toBe(true)
    // The choice made again spends the same budget, counted from the seat and not from wherever the
    // first choice stood: the slow turn runs out with the world no farther from its seat than that.
    for (let t = 0; t < 300_000 && rig.g['seatGlide']; t += 50) rig.frame(50)
    expect(rig.g['seatGlide'] ?? null).toBeNull()
    // (A world the view cannot keep in sight in that layout is not followed, and not turned to.)
    if (rig.g['followSelected']) expect(offSeat(rig.g, rig.id)).toBeLessThanOrEqual(selectYawMax.value + paceSwing() + 1e-6)
    // Once: nothing pending afterwards, however long the card stays open.
    for (let i = 0; i < 300; i++) rig.frame(1000 / 60)
    expect(rig.g['followPending']).toBe(false)
  })

  it('never re-chooses after manual control, a clock jump or under reduced motion', () => {
    const manual = settleRig()
    manual.g['cancelFollowSearch']()
    const held = manual.beyond()
    rotate(manual, 300)
    expect(manual.g['followPending']).toBe(false)
    for (let i = 0; i < 120; i++) manual.frame(1000 / 60)
    expect(Math.abs(manual.beyond() - held)).toBeLessThan(1e-5)
    const jumped = settleRig()
    jumped.g['orbitClock'] += 30
    jumped.frame(1000 / 60)
    rotate(jumped, 300)
    expect(jumped.g['followPending']).toBe(false)
    const still = settleRig()
    Object.assign(still.g, { reduced: { matches: true } })
    rotate(still, 300)
    expect(still.g['followPending']).toBe(false)
  })
})
