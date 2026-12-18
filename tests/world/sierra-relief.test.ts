import { expect, it } from 'vitest'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { isSierra } from '../../src/world/terrain/sierraBasin'
import { makeGraniticRelief } from '../../src/world/terrain/sierraRelief'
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
    expect(ground.heightAt(x, z)).toBe(previousGround.heightAt(x, z))
  }
  // The redesigned rock must remain dry and separated from the mainland.
  expect(ground.heightAt(-41, -305)).toBeGreaterThan(0)
  for (const [x, z] of [[-67, -304], [-19, -304], [-43, -328], [-43, -280]]) {
    expect(ground.heightAt(x, z)).toBeLessThan(0)
  }

  let shorelineDifference = false
  let changedInterior = false
  let westVaries = false
  let northVaries = false
  for (let row = 0; row < n; row++) {
    const z = row * cell - size / 2
    for (let col = 0; col < n; col++) {
      const index = row * n + col
      const x = col * cell - size / 2
      const exact = Math.abs(x) <= 170 && z >= -380 && z <= 85
      if (heights[index] !== previous.heights[index]) {
        // The only part of the protected basin being resculpted is the
        // offshore rock and its submerged apron, inside this 30 m radius.
        if (exact) shorelineDifference ||= (x + 43) ** 2 + (z + 304) ** 2 >= 30 ** 2
        else changedInterior = true
      }
    }
    expect(heights[row]).toBe(heights[(n - 1) * n + row])
    expect(heights[row * n]).toBe(heights[row * n + n - 1])
    westVaries ||= heights[row * n] !== heights[0]
    northVaries ||= heights[row] !== heights[0]
  }
  expect(heights.every(Number.isFinite)).toBe(true)
  expect(shorelineDifference).toBe(false)
  expect(changedInterior).toBe(true)
  expect(westVaries).toBe(true)
  expect(northVaries).toBe(true)
})
