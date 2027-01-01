import { expect, it } from 'vitest'
import { meetReply, type MeetGround } from '../../src/world/creatures/meet'

// At the elk link, visitor 9 of 12 moved 154 m as the cover lifted. Neither place had a close camera.
it('keeps a safe distant park unless the visitor gains a view or gets closer with the same view', () => {
  const family = { x: 0, y: 0, z: 0, hx: 0, hz: 1, tall: 2.85, herd: [{ x: 6, z: 4 }, { x: -7, z: 2 }] }
  const mine = { x: 0, y: 0, z: 116.7 }
  const others = Array.from({ length: 11 }, (_, i) => ({ x: -80, y: 0, z: (i - 5) * 10 }))
  // Two level clearings. A belt of trees screens the nearer one from the herd.
  const ground: MeetGround = {
    heightAt: () => 0, liquidHeightAt: () => -Infinity, lavaAt: () => false,
    upAt: (x, z) => Math.hypot(x, z - mine.z) < 5 || (x > 75 && x < 105 && Math.abs(z) < 25) ? 1 : 0,
    clear: (x, _z, r) => Math.abs(x - 40) > r + 1,
  }
  const again = (world: MeetGround, cars = others) => {
    const start = meetReply('family', () => family, 11, world, 390 / 844, cars, 9, mine)
    if (!start?.position) throw Error('No parking place')
    return start
  }
  expect(again(ground).position).toMatchObject(mine)
  // With the trees gone, both clearings see the herd. Prefer the closer one.
  const open = { ...ground, clear: () => true }
  expect(again(open).position.length()).toBeLessThan(mine.z)
  // At slot 8 a ridge hid the elk from both places. Moving farther away gained nothing.
  const ridge = {
    ...open, heightAt: (x: number, z: number) => Math.abs(Math.hypot(x, z) - 35) < 2 ? 5 : 0,
    upAt: (x: number, z: number) => Math.hypot(x, z - 63) < 5 ? 1 : ground.upAt(x, z),
  }
  const parked = { x: 0, z: 63 }
  expect(meetReply('family', () => family, 11, ridge, 1.6, others.slice(0, 8), 8, parked)?.position).toMatchObject(parked)
  // An occupied spot must be given up, even with the trees in the way.
  const moved = again(ground, [...others.slice(1), mine]).position
  expect(Math.hypot(moved.x - mine.x, moved.z - mine.z)).toBeGreaterThanOrEqual(7)
  // An opening beside the herd is better still.
  expect(again({ ...ground, upAt: () => 1 }).pose).toBeDefined()
})
