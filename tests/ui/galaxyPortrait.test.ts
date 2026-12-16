import { placeWordmark, poseView, raisePlacement, wordmarkRiseToViewY } from '../../src/ui/brand/wordmarkScene'
import { ASPECT } from '../../src/ui/brand/wordmarkMesh'
import { describe, expect, it } from 'vitest'
import { Galaxy, bodyOf, lobbyBannerFrame, lobbyFrameY, lobbyWordmarkCenter, orbitalPaths } from '../../src/ui/galaxy/Galaxy'
import { captionLayout, captionMove, captionOptions, captionRows, discClearance } from '../../src/ui/galaxy/labels'
import { orbitLineOpacity } from '../../src/ui/galaxy/orbitSpacing'

describe('lobby portrait framing and subtle orbital traces', () => {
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

  it('ends a caption fade when its route clears before the old anchor is released', () => {
    const blocked = captionMove(false, true, false)
    expect(blocked).toBe('fade')
    expect(captionMove(false, true, blocked === 'fade')).toBe('fade')
    expect(captionMove(false, false, blocked === 'fade')).toBe('snap')
    expect(captionMove(false, false, false)).toBe('glide')
  })

  it('restores the subtle original orbital trace opacity', () => {
    expect(orbitLineOpacity.def.default).toBe(0.1)
  })
})
