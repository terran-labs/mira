import { afterEach, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { hoverJumpFeedback } from '../../shared/previewParams'
import { GameAudio } from '../../src/audio'
import { synthHoverJump } from '../../src/audio/VehicleCues'

vi.mock('../../src/audio/VehicleCues', async original => ({
  ...await original<typeof import('../../src/audio/VehicleCues')>(),
  synthHoverJump: vi.fn(() => vi.fn()),
}))

const defaultFeedback = hoverJumpFeedback.value
afterEach(() => { params.set('hover.jumpFeedback', defaultFeedback); vi.clearAllMocks() })

function craft(sequence = 0) {
  return { kind: 'hovercraft', object: { position: { x: 0, y: 2, z: 0 }, userData: { hoverJumpSeq: sequence } } }
}

function fixture() {
  params.set('hover.jumpFeedback', true)
  const player = craft(), bot = craft(8)
  const air = {}, hull = {}, remote = {}
  const audio = Object.assign(Object.create(GameAudio.prototype), {
    local: player, context: { state: 'running' }, enabled: true, engine: { noise: {} },
    events: new Map(), remote: new Map([[bot, { panner: remote }]]), cueStops: new Set(),
    worldOut: hull, airMix: { filter: air },
  })
  const frame = (v: ReturnType<typeof craft>, time: number) => audio.vehicleEvents(v, true, time)
  return { player, bot, audio, air, hull, remote, frame }
}

it('sounds a local jump once and debounces each craft independently', () => {
  const { player, bot, audio, air, hull, remote, frame } = fixture()
  frame(player, 0); frame(bot, 0)
  expect(synthHoverJump).not.toHaveBeenCalled()
  player.object.userData.hoverJumpSeq++
  frame(player, 1); frame(player, 1.05)
  expect(synthHoverJump).toHaveBeenCalledOnce()
  const [localCall] = vi.mocked(synthHoverJump).mock.calls
  expect(localCall[1]).toBe(air)
  expect(localCall[2]).toBe(hull)
  player.object.userData.hoverJumpSeq++
  frame(player, 1.1); frame(player, 1.4)
  expect(synthHoverJump).toHaveBeenCalledOnce()
  bot.object.userData.hoverJumpSeq++
  frame(bot, 1.15)
  const botCall = vi.mocked(synthHoverJump).mock.calls[1]
  expect(botCall[1]).toBe(remote)
  expect(botCall[2]).toBe(remote)
  player.object.userData.hoverJumpSeq++
  frame(player, 1.5)
  expect(synthHoverJump).toHaveBeenCalledTimes(3)
  for (const call of vi.mocked(synthHoverJump).mock.calls) call[4]?.()
  expect(audio.cueStops.size).toBe(0)
})

it('resumes with fresh jumps without replaying an inaudible jump', () => {
  const { player, frame } = fixture()
  frame(player, 0)
  params.set('hover.jumpFeedback', false)
  player.object.userData.hoverJumpSeq++
  frame(player, 1)
  params.set('hover.jumpFeedback', true)
  frame(player, 2)
  expect(synthHoverJump).not.toHaveBeenCalled()
  player.object.userData.hoverJumpSeq++
  frame(player, 3)
  expect(synthHoverJump).toHaveBeenCalledOnce()
})
