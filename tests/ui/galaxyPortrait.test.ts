import { placeWordmark, poseView, raisePlacement } from '../../src/ui/brand/wordmarkScene'
import { describe, expect, it } from 'vitest'
import { Galaxy, bodyOf, lobbyFrameY, orbitalPaths } from '../../src/ui/galaxy/Galaxy'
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

  it('restores the subtle original orbital trace opacity', () => {
    expect(orbitLineOpacity.def.default).toBe(0.1)
  })
})
