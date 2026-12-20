import { expect, it } from 'vitest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { isSierra } from '../../src/world/terrain/glacialBasin'
import { makeGraniticRelief } from '../../src/world/terrain/glacialRelief'
import { defaultTerrainSettings, KIND_ALPINE, KIND_VOLCANIC, LOOK_ALPINE } from '../../src/world/terrain/settings'

const settings = { ...defaultTerrainSettings(), kind: KIND_ALPINE, look: LOOK_ALPINE, alpineAscent: 1 }

it.each([1, 373048])('keeps a recessed saddle and matching wrapped terrain on seed %i', seed => {
  const half = 1024
  const heightAt = makeGraniticRelief(seed, half)
  const saddle = heightAt(0, -0.62 * half)
  expect(heightAt(-0.42 * half, -0.62 * half)).toBeGreaterThan(saddle)
  expect(heightAt(0, -0.94 * half)).toBeGreaterThan(saddle)

  // The right skyline remains a buttress beside the saddle as the crown moves
  // by seed. Find the crest on the native lattice rather than pinning one peak.
  let eastButtress = -Infinity
  for (let x = 112; x <= 360; x += 4) {
    for (let z = -952; z <= -720; z += 4) {
      eastButtress = Math.max(eastButtress, heightAt(x, z))
    }
  }
  expect(eastButtress).toBeGreaterThan(saddle)
  expect(eastButtress).toBeGreaterThan(heightAt(0.21 * half, -0.55 * half))

  for (let along = -half; along <= half; along += 32) {
    for (const step of [-4, 0, 4]) {
      expect(heightAt(-half + step, along)).toBe(heightAt(half + step, along))
      expect(heightAt(along, -half + step)).toBe(heightAt(along, half + step))
    }
  }
})

it('keeps the Sierra basin exclusive to opted-in Alpine versions', () => {
  expect(isSierra({ settings: { ...settings, alpineRelief: 3 } })).toBe(true)
  expect(isSierra({ settings: { ...settings, alpineRelief: 4 } })).toBe(true)
  expect(isSierra({ settings: { ...settings, alpineRelief: 4, kind: KIND_VOLCANIC } })).toBe(false)
  expect(isSierra({ settings: { ...settings, alpineRelief: 4, alpineAscent: 0 } })).toBe(false)
})

it.each([1, 373048])('retains the shoreline and safe arrival in the rebuilt basin on seed %i', seed => {
  const previous = generateTerrain(seed, { ...settings, alpineRelief: 3 })
  const relief = generateTerrain(seed, { ...settings, alpineRelief: 4 })
  const ground = new HeightSampler(relief)
  const previousGround = new HeightSampler(previous)
  const { heights, resolution: n, size, cell, layout } = relief

  expect(n).toBe(previous.resolution)
  expect(size).toBe(previous.size)
  expect(cell).toBe(previous.cell)
  expect(layout.spawns).toEqual(previous.layout.spawns)
  expect(layout.routeAnchors).toEqual(previous.layout.routeAnchors)
  expect(ground.heightAt(0, -150)).toBeLessThan(0)
  expect(ground.heightAt(layout.spawns[0].x, layout.spawns[0].z)).toBeGreaterThan(0)

  for (const [x, z] of [[9, 3], [-3, 6], [5, -8], [-13, 0], [4, -18]]) {
    expect(ground.heightAt(x, z), `protected corridor at (${x}, ${z})`).toBe(previousGround.heightAt(x, z))
  }
  for (let z = -32; z >= -56; z -= cell) {
    const height = ground.heightAt(0, z)
    expect(height, `wet inlet centre at (0, ${z})`).toBeLessThan(0)
    expect(height, `protected inlet centre at (0, ${z})`).toBe(previousGround.heightAt(0, z))
  }
  // The redesigned rock must remain dry and separated from the mainland.
  expect(ground.heightAt(-41, -305)).toBeGreaterThan(0)
  for (const [x, z] of [[-67, -304], [-19, -304], [-43, -328], [-43, -280]]) {
    expect(ground.heightAt(x, z)).toBeLessThan(0)
  }

  const inletEdge = Math.max(20, 17 + cell * Math.SQRT2)
  let westBankChanged = false
  let eastBankChanged = false
  let changedInterior = false
  let westVaries = false
  let northVaries = false
  for (let row = 0; row < n; row++) {
    const z = row * cell - size / 2
    for (let col = 0; col < n; col++) {
      const index = row * n + col
      const x = col * cell - size / 2
      const before = previous.heights[index], after = heights[index]
      const basin = Math.abs(x) <= 170 && z >= -380 && z <= 85
      const inletBank = Math.abs(x) >= inletEdge && Math.abs(x) < 36 && z > -38 && z < -9
      if (inletBank) {
        const vertex = `${x < 0 ? 'west' : 'east'} inlet vertex at (${x}, ${z})`
        // The interpolated shoreline can move inside a cell even when the
        // stored heights keep their sign.
        if (before < 0) {
          expect(after, vertex).toBeLessThan(0)
          expect(after, vertex).toBeLessThanOrEqual(Math.max(before, -0.14) + 1e-6)
        } else {
          expect(after, vertex).toBeGreaterThanOrEqual(Math.min(before, 0.5))
        }
        const displacement = Math.abs(after - before)
        expect(displacement, vertex).toBeLessThanOrEqual(1.1 + 1e-6)
        const innerFlankSample = (Math.abs(x) === 24 || Math.abs(x) === 28)
          && [-16, -20, -24, -28, -32].includes(z)
        if (innerFlankSample && displacement > 1e-4) {
          if (x < 0) westBankChanged = true
          else eastBankChanged = true
        }
      } else if (after !== before) {
        if (!basin) changedInterior = true
        else if ((x + 43) ** 2 + (z + 304) ** 2 >= 30 ** 2) {
          throw Error(`Protected basin vertex at (${x}, ${z}) changed from ${before} to ${after}`)
        }
      }
    }
    expect(heights[row]).toBe(heights[(n - 1) * n + row])
    expect(heights[row * n]).toBe(heights[row * n + n - 1])
    westVaries ||= heights[row * n] !== heights[0]
    northVaries ||= heights[row] !== heights[0]
  }
  expect(heights.every(Number.isFinite)).toBe(true)
  expect(westBankChanged, 'west inner inlet flank must change by more than 1e-4 m').toBe(true)
  expect(eastBankChanged, 'east inner inlet flank must change by more than 1e-4 m').toBe(true)
  expect(changedInterior).toBe(true)
  expect(westVaries).toBe(true)
  expect(northVaries).toBe(true)
})
