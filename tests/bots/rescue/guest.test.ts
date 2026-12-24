/**
 * A bot rescue of a guest: a person whose vehicle the host does not simulate (#969). Two clients
 * and the real room (two-clients.ts). The bugs caught: a guest on their roof is dragged along on
 * it, try after try, because the turning effort never reaches their own game; and the bots keep
 * coming after the guest says stop or breaks the cord.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { initPhysics } from '../../../src/core/physics'
import { allowGrapple } from './scenarios'
import { twoClients, type TwoClients } from './two-clients'

let rig: TwoClients | null = null
let restore = () => {}
beforeAll(async () => {
  vi.stubGlobal('window', { performance, addEventListener() {}, removeEventListener() {} })
  await initPhysics()
  restore = allowGrapple()
  return () => restore()
})
afterEach(() => { rig?.dispose(); rig = null })

describe('a bot rescue of a guest on their roof', () => {
  it('turns the guest over in the guest\'s own game', async () => {
    rig = await twoClients()
    // Left alone, the guest stays on their roof: the rescue is what turns them over.
    rig.run(8)
    expect(rig.upright, 'the guest righted themselves, so the scene proves nothing').toBeLessThan(0)
    rig.say('help')
    expect(rig.run(60, () => rig!.towed), 'no bot hooked the guest').toBe(true)
    rig.run(20, () => rig!.upright > 0.75)
    expect(rig.upright).toBeGreaterThan(0.75)
    // And the bots notice, and let go.
    rig.run(5)
    expect(rig.banter.rescue!.active()).toEqual([])
    expect(rig.towed).toBe(false)
  }, 120_000)

  for (const [how, act] of [
    ['says stop', (r: TwoClients) => r.say('stop')],
    ['breaks the cord', (r: TwoClients) => r.breakCord()],
  ] as const) {
    it(`calls the bots off for good when the guest ${how}`, async () => {
      rig = await twoClients()
      rig.say('help')
      expect(rig.run(60, () => rig!.towed), 'no bot hooked the guest').toBe(true)
      act(rig)
      rig.run(2)
      expect(rig.banter.rescue!.active()).toEqual([])
      expect(rig.towed).toBe(false)
      // Nobody comes back unasked.
      expect(rig.run(30, () => rig!.towed || rig!.banter.rescue!.active().length > 0)).toBe(false)
    }, 120_000)
  }
})
