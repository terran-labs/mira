/** What the game does with a hovercraft's counted touchdown (#1159): one push of air and one buzz for the player's own, sound alone for another's. */
import { afterEach, expect, it, vi } from 'vitest'
import { GameAudio } from '../../src/audio'
import { hapticPulse } from '../../src/audio/haptics'
import { synthHoverLanding } from '../../src/audio/VehicleCues'

vi.mock('../../src/audio/VehicleCues', async original => ({
  ...await original<typeof import('../../src/audio/VehicleCues')>(),
  synthHoverLanding: vi.fn(() => vi.fn()),
}))
vi.mock('../../src/audio/haptics', async original => ({
  ...await original<typeof import('../../src/audio/haptics')>(),
  hapticPulse: vi.fn(() => true),
}))
afterEach(() => { vi.clearAllMocks() })

const craft = (landings?: number) => ({ kind: 'hovercraft', object: { position: { x: 0, y: 2, z: 0 }, userData: { hoverLandSeq: landings, hoverLandSpeed: 12 } as Record<string, number | undefined> } })

it('sounds and buzzes once for the player, only sounds for another craft, and never replays an old landing', () => {
  const player = craft(), bot = craft(4), air = {}, hull = {}, remote = {}
  const audio = Object.assign(Object.create(GameAudio.prototype), {
    local: player, context: { state: 'running' }, enabled: true, engine: { noise: {} },
    events: new Map(), remote: new Map([[bot, { panner: remote }]]), cueStops: new Set(),
    worldOut: hull, airMix: { filter: air },
  })
  audio.vehicleEvents(player, true, 0); audio.vehicleEvents(bot, true, 0)
  expect(synthHoverLanding).not.toHaveBeenCalled()
  player.object.userData.hoverLandSeq = 1
  audio.vehicleEvents(player, true, 1); audio.vehicleEvents(player, true, 1.1)
  expect(synthHoverLanding).toHaveBeenCalledOnce()
  expect(vi.mocked(synthHoverLanding).mock.calls[0].slice(1, 3)).toEqual([air, hull])
  expect(hapticPulse).toHaveBeenCalledOnce()
  expect(vi.mocked(hapticPulse).mock.calls[0][0]).toBeGreaterThan(0)
  bot.object.userData.hoverLandSeq = 5
  audio.vehicleEvents(bot, true, 2)
  expect(synthHoverLanding).toHaveBeenCalledTimes(2)
  expect(vi.mocked(synthHoverLanding).mock.calls[1][1]).toBe(remote)
  expect(hapticPulse).toHaveBeenCalledOnce()
})
