import { expect, it, vi } from 'vitest'
import { BotManager } from '../../src/bots/BotManager'
import { vehiclePartsAsked } from '../../src/core/lateVehicleParts'

// Bug this catches: a bot that arrives beside the player in the first second of a visit in a Cyber, Omega or Rey whose
// own shaders the entry left for later (#1477), and drives about without its panes, arms or rider's head.
it('lets a bot arrive only once the shaders of its own parts have come', async () => {
  const host = (kind: string) => ({ bots: [], roomBotCap: 4, disposed: false, world: 1, kindFor: () => kind, build: vi.fn(() => ({ bot: {}, place: {} })), enter: vi.fn() })
  const arrive = (bots: ReturnType<typeof host>) => (BotManager.prototype as unknown as { arrive(this: unknown, index: number): Promise<boolean> }).arrive.call(bots, 0)
  let come = () => {}
  vehiclePartsAsked(['cyber-glass showroom 2'], new Promise<void>(resolve => { come = resolve }))
  const cyber = host('cyber'), buggy = host('buggy'), left = host('cyber')
  const later = arrive(cyber), gone = arrive(left)
  expect(await arrive(buggy)).toBe(true)
  expect(cyber.build).not.toHaveBeenCalled()
  left.world++ // The player went to another world meanwhile.
  come()
  expect([await later, await gone]).toEqual([true, false])
  expect(cyber.enter).toHaveBeenCalledOnce()
  expect(left.build).not.toHaveBeenCalled()
})
