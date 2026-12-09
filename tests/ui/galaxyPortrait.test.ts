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

  it.each([[1440, 900], [390, 844], [844, 390]])('anchors the mark directly above the galactic plane and clear of the orbit at %i by %i', (width, height) => {
    const worlds = [{ id: 'alpine' }, { id: 'desert' }]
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
    const bottom = Math.max(...galaxy['projectLine'](mark, view, -0.5, 8).map(p => p[1]))
    // Measure the ring independently by following the planet through its whole orbit.
    const period = 2 * Math.PI / (0.07 * (1.4 / outer.orbit) ** 1.5)
    let ringTop = Infinity
    for (let i = 0; i < 4096; i++) {
      const ray = outer.positionAt(period * i / 4096).map((x, j) => x - view.eye[j])
      const along = (axis: number[]) => ray.reduce((total, x, j) => total + x * axis[j], 0)
      ringTop = Math.min(ringTop, height / 2 - Math.min(width, height) * along(view.up) / (2 * view.tan * along(view.forward)))
    }
    // Rest framing: safely below safeTop and cleanly above the outermost projected orbit ring.
    expect(top).toBeGreaterThanOrEqual(safe)
    expect(bottom).toBeLessThan(ringTop - 6)
    // Edge-on mid-dissolve at pitch = 0: bottom sits flush right on top of the y = 0 galactic plane (within 2.5 px on desktop and phone).
    const edgeBottom = Math.max(...galaxy['projectLine'](mark, edgeView, -0.5, 8).map(p => p[1]))
    const planeY = height / 2
    expect(edgeBottom).toBeLessThan(planeY)
    expect(planeY - edgeBottom).toBeLessThanOrEqual(2.5)
  })

  it('restores the subtle original orbital trace opacity', () => {
    expect(orbitLineOpacity.def.default).toBe(0.1)
  })
})
