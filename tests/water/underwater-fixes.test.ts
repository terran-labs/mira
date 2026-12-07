/**
 * Three playtest faults under water (issues #390, #391, #392). Each case names what the player
 * saw: neon orbs in place of a vehicle's bubbles, a honeycomb of light on a deep dark floor, and
 * silt that ballooned and shot upward like dust in air.
 */
import { describe, expect, it } from 'vitest'
import { SILT } from '../../src/vehicles/effects/treads'
import { BUBBLE_TINT, BubbleField, bubbleGlint } from '../../src/world/water/bubbles'
import { CAUSTIC_FADE_FROM, CAUSTIC_FADE_TO, causticDepthFade, causticWarp } from '../../src/world/water/waterEffectsMath'

describe('a vehicle\'s bubbles (#390)', () => {
  it('are air bubbles at every depth: no bubble is marked to be drawn as a glowing orb', () => {
    // A negative glint was the mark for an orb; nothing produces one now.
    for (let depth = -2; depth < 120; depth += 0.5) for (const vent of [false, true]) {
      const glint = bubbleGlint(depth, vent)
      expect(glint).toBeGreaterThanOrEqual(0)
      expect(glint).toBeLessThanOrEqual(1)
    }
    const field = new BubbleField()
    const water = { heightAt: () => -80, liquidHeightAt: () => 0, liquidKindAt: () => 'water' as const }
    for (let i = 0; i < 40; i++) field.emit(0, -60, 0, 4, 1.4, water, 200)
    expect(field.particles.length).toBeGreaterThan(20)
    for (const p of field.particles) expect('glow' in p && (p as { glow?: number }).glow).toBeFalsy()
  })

  it('have one pale water-blue colour, not a spread of hues', () => {
    const [r, g, b] = BUBBLE_TINT
    expect(b).toBeGreaterThanOrEqual(g)
    expect(g).toBeGreaterThanOrEqual(r)
    // Pale: every channel is well lit, so it is tinted air and never a saturated colour.
    expect(Math.min(r, g, b)).toBeGreaterThan(0.5)
    expect(Math.max(r, g, b)).toBeLessThanOrEqual(1)
  })
})

describe('caustics on the bed (#391)', () => {
  it('fade smoothly with depth and are exactly gone on deep floors', () => {
    let previous = Infinity
    for (let below = 0.25; below <= 80; below += 0.25) {
      const light = causticDepthFade(below)
      expect(light).toBeLessThanOrEqual(previous)
      // No step anywhere on the way down.
      if (previous !== Infinity) expect(previous - light).toBeLessThan(0.03)
      if (below >= CAUSTIC_FADE_TO) expect(light).toBe(0)
      previous = light
    }
    for (const deep of [30, 35, 45, 60, 200]) expect(causticDepthFade(deep)).toBe(0)
    // The shallows keep their light.
    expect(causticDepthFade(3)).toBeGreaterThan(0.7)
    expect(causticDepthFade(CAUSTIC_FADE_FROM)).toBeGreaterThan(0.3)
    expect(causticDepthFade(0)).toBe(0)
    expect(causticDepthFade(Number.NaN)).toBe(0)
  })

  it('push each cell of the network out of shape by a different amount than its neighbour', () => {
    // One cell of the lattice is 1.5 m across. A regular grid shows when neighbours are moved alike.
    const cell = 1.5
    let moved = 0, apart = 0, count = 0
    const a = { x: 0, z: 0 }, b = { x: 0, z: 0 }
    for (let x = -120; x < 120; x += 3.7) for (let z = -120; z < 120; z += 4.3) for (const t of [0, 17]) {
      causticWarp(x, z, t, a); causticWarp(x + cell * 3, z + cell * 3, t, b)
      expect(Math.hypot(a.x, a.z)).toBeLessThanOrEqual(1.82)
      if (Math.hypot(a.x, a.z) > 0.5) moved++
      if (Math.hypot(a.x - b.x, a.z - b.z) > 0.25) apart++
      count++
    }
    // Most places are pushed more than half a cell, and most differ from a place three cells off.
    expect(moved / count).toBeGreaterThan(0.6)
    expect(apart / count).toBeGreaterThan(0.6)
    // And it flows: the same place is pushed elsewhere later.
    expect(Math.hypot(causticWarp(10, 10, 0).x - causticWarp(10, 10, 9).x)).toBeGreaterThan(0.05)
  })
})

describe('silt a wheel stirs from the bed (#392)', () => {
  it('hangs in the water: it blooms slowly and barely lifts', () => {
    const width = SILT.size + SILT.grow * SILT.life
    // Rising at its fastest (the base rise doubled by its random share) for its whole life, a
    // cloud lifts by under a third of its final width. As dust in air it lifted by two fifths.
    expect(SILT.rise * 2 * SILT.life).toBeLessThan(width * 0.3)
    // It takes more than a second to double in size. As dust in air it took under half of one.
    expect(SILT.size / SILT.grow).toBeGreaterThan(1)
    // It spreads by blooming, not by being thrown: the sideways push is slower than the bloom.
    expect(SILT.kick).toBeLessThan(SILT.grow)
    for (const v of [SILT.life, SILT.size, SILT.grow, SILT.rise, SILT.kick]) { expect(Number.isFinite(v)).toBe(true); expect(v).toBeGreaterThan(0) }
  })
})
