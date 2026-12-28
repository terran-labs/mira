/**
 * #1444: Center Mira logo and 3D galaxy by default on phone portrait and landscape;
 * shift left only after the planetary details banner opens on compact landscape.
 */
import { describe, expect, it } from 'vitest'
import {
  compactLandscapeSky, lobbyBannerFrame, lobbyOrbitTransform,
  orbitLayout, shortLandscapeLayout, shortLandscapeOrbitView,
} from '../../src/ui/galaxy/Galaxy'
import { poseView } from '../../src/ui/brand/wordmarkScene'
import { lobbyOrbitPlanets, ORDINARY_BODY } from '../../src/world/planets'

describe('phone lobby default centering and banner-gated landscape shift (#1444)', () => {
  it('centers both Mira logo and galaxy by default (banner closed) across iPhone portrait, iPhone landscape, and desktop', () => {
    const cases = [
      { name: 'iPhone portrait 390x844', width: 390, height: 844, coarse: true, scale: 1 },
      { name: 'iPhone portrait 402x874', width: 402, height: 874, coarse: true, scale: 1 },
      { name: 'iPhone landscape 844x390', width: 844, height: 390, coarse: true, scale: 1.15 },
      { name: 'iPhone landscape 932x430', width: 932, height: 430, coarse: true, scale: 1.15 },
      { name: 'compact landscape 667x375', width: 667, height: 375, coarse: true, scale: 1.12 },
      { name: 'desktop 1280x800', width: 1280, height: 800, coarse: false, scale: 1 },
    ] as const
    for (const c of cases) {
      const compactSky = compactLandscapeSky(c.width, c.height, c.coarse, 0, 0)
      const layout = shortLandscapeLayout(c.width, c.height, c.scale, compactSky, false)
      expect(layout.sky, `${c.name}: no side-rail sky column when banner is closed`).toBeUndefined()
      expect(layout.skyCenterPx, `${c.name}: logo X stays centered when banner is closed`).toBeUndefined()
      expect(layout.frame[0], `${c.name}: galaxy X stays strictly centered at 0.5`).toBe(0.5)
      expect(layout.frame[1], `${c.name}: galaxy Y stays at 0.5`).toBe(0.5)
    }
  })

  it('shifts left beside the compact landscape rail only while the planetary details banner is open and returns to centered on close', () => {
    const width = 844, height = 390, scale = 1.15
    const compactSky = compactLandscapeSky(width, height, true, 0, 0)
    expect(compactSky).toBeDefined()

    const closed = shortLandscapeLayout(width, height, scale, compactSky, false)
    expect(closed.frame[0]).toBe(0.5)
    expect(closed.sky).toBeUndefined()
    expect(closed.skyCenterPx).toBeUndefined()

    const open = shortLandscapeLayout(width, height, scale, compactSky, true)
    expect(open.sky).toEqual(compactSky)
    expect(open.skyCenterPx).toBeCloseTo(compactSky!.width / 2, 6)
    expect(open.frame[0]).toBeCloseTo(compactSky!.width / 2 / width, 6)
    expect(open.frame[0]).toBeLessThan(0.5)
    // Rail column + safe padding stays clear of the shifted sky center.
    expect(open.skyCenterPx!).toBeGreaterThan(0)
    expect(open.skyCenterPx! * 2).toBeLessThan(width)

    const reopenedClosed = shortLandscapeLayout(width, height, scale, compactSky, false)
    expect(reopenedClosed.frame[0]).toBe(0.5)
    expect(reopenedClosed.sky).toBeUndefined()
    expect(reopenedClosed.skyCenterPx).toBeUndefined()
  })

  it('keeps portrait horizontally centered at 0.5 both before and after opening the bottom banner', () => {
    for (const [width, height, bannerTop] of [[390, 844, 385], [402, 874, 400]] as const) {
      expect(compactLandscapeSky(width, height, true, 0, 0)).toBeUndefined()
      const start: readonly [number, number, number] = [0.5, 0.5, 1]
      const closed = lobbyBannerFrame(start, width, height, 12, undefined, 0.1, 105, 116, 28, 18)
      expect(closed.frame[0]).toBe(0.5)
      const open = lobbyBannerFrame(start, width, height, 12, bannerTop, 0.1, 105, 116, 28, 18)
      expect(open.frame[0]).toBe(0.5)
      expect(open.frame[1]).toBeGreaterThan(0.5)
    }
  })

  it('preserves accurate centering across portrait <-> landscape rotations with banner closed or open', () => {
    const portrait = { width: 390, height: 844, scale: 1 }
    const landscape = { width: 844, height: 390, scale: 1.15 }

    // Closed banner: portrait -> landscape -> portrait stays strictly centered at 0.5.
    for (const view of [portrait, landscape, portrait]) {
      const compactSky = compactLandscapeSky(view.width, view.height, true, 0, 0)
      const layout = shortLandscapeLayout(view.width, view.height, view.scale, compactSky, false)
      expect(layout.frame[0]).toBe(0.5)
      expect(layout.sky).toBeUndefined()
      expect(layout.skyCenterPx).toBeUndefined()
    }

    // Open banner: portrait (0.5) -> landscape (shifted left beside rail) -> portrait (0.5).
    const pOpen = shortLandscapeLayout(
      portrait.width, portrait.height, portrait.scale,
      compactLandscapeSky(portrait.width, portrait.height, true, 0, 0), true,
    )
    expect(pOpen.frame[0]).toBe(0.5)
    expect(pOpen.sky).toBeUndefined()

    const lSky = compactLandscapeSky(landscape.width, landscape.height, true, 0, 0)!
    const lOpen = shortLandscapeLayout(landscape.width, landscape.height, landscape.scale, lSky, true)
    expect(lOpen.frame[0]).toBeCloseTo(lSky.width / 2 / landscape.width, 6)
    expect(lOpen.sky).toEqual(lSky)

    const pBack = shortLandscapeLayout(
      portrait.width, portrait.height, portrait.scale,
      compactLandscapeSky(portrait.width, portrait.height, true, 0, 0), true,
    )
    expect(pBack.frame[0]).toBe(0.5)
    expect(pBack.sky).toBeUndefined()
    expect(pBack.skyCenterPx).toBeUndefined()
  })

  it('avoids frame-1 horizontal pancake collapse while easing between centered landscape and the side rail', () => {
    const width = 844, height = 390
    const sky = compactLandscapeSky(width, height, true, 0, 0)!
    const bodies = lobbyOrbitPlanets().map(recipe => ({ ...(recipe.body ?? ORDINARY_BODY), id: recipe.id }))
    const places = orbitLayout(bodies, 0, false, 'lobby-display')
    const targetX = sky.width / 2 / width
    const pose = { yaw: 0.4, pitch: 0.25, reach: 16, target: [0, 0, 0] as [number, number, number] }

    // Stepping t from 0 (centered) to 1 (settled side rail): horizontal squeeze stays well-behaved
    // and never collapses to the 0.01 floor when framing[0] is still near 0.5.
    const samples: number[] = []
    for (let i = 0; i <= 10; i++) {
      const t = i / 10
      const frameX = 0.5 + (targetX - 0.5) * t
      const scale = 1.15 + (sky.width / height * 0.85 - 1.15) * t
      const framing: [number, number, number] = [frameX, 0.5, scale]
      const view = t > 0 ? shortLandscapeOrbitView(pose, t) : poseView(pose, 0.62)
      const squeezeWidth = t > 0 ? Math.min(width, Math.max(sky.width, 2 * width * framing[0])) : undefined
      const raw = lobbyOrbitTransform(places, view, width, height, framing, squeezeWidth)
      const horizontal = squeezeWidth !== undefined ? 1 - (1 - raw.horizontal) * t : 1
      samples.push(horizontal)
    }
    expect(samples[0]).toBe(1)
    for (const h of samples) expect(h).toBeGreaterThan(0.25)
    expect(samples[samples.length - 1]).toBeLessThanOrEqual(1)
  })
})
