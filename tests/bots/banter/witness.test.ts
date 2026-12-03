import { expect, it } from 'vitest'
import { invertedTime, terrainSightline } from '../../../src/bots/banter/HostBanter'
import { playerCrashed } from '../../../src/bots/banter/Director'

it('sees across the wrap seam until a ridge intervenes', () => {
  const observer = { x: 480, y: 5, z: 0 }, target = { x: -480, y: 5, z: 0 }
  const terrain = { wrapSize: 1000, heightAt: (_x: number) => 0 }
  expect(terrainSightline(terrain, observer, target)).toBe(true)
  terrain.heightAt = x => Math.abs(x) > 494 ? 20 : 0
  expect(terrainSightline(terrain, observer, target)).toBe(false)
})

it('ignores a rolling zorb slowing at sea and recognizes an ordinary crash', () => {
  expect(invertedTime(3, 0.5, true, -1, 0)).toBe(0)
  expect(playerCrashed(30, { speed: 1, zorbed: true })).toBe(false)
  expect(playerCrashed(30, { speed: 1, zorbed: false })).toBe(true)
})

it('counts a sustained slow inversion and clears it during a flying roll', () => {
  let duration = 0
  for (let i = 0; i < 7; i++) duration = invertedTime(duration, 0.5, false, -1, 0)
  expect(duration).toBe(3.5)
  expect(invertedTime(duration, 0.5, false, -1, 35)).toBe(0)
})
