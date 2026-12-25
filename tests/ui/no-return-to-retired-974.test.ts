// Issue #974. Bug caught: the only person on a public planet they made pressed Leave world, then "Return to
// Game", and was told the planet is no longer available. Leaving had just retired it.
import { afterEach, expect, it, vi } from 'vitest'
import { BOT_ID_BASE } from '../../shared/protocol'
import { MAX_PUBLIC_ROOMS } from '../../shared/publicRooms'
import { Shell } from '../../src/ui/Shell'
import { currentPlanet } from '../../src/world/planets'

afterEach(() => { vi.restoreAllMocks() })

const planet = currentPlanet().id
const MADE = `public-${planet}#${MAX_PUBLIC_ROOMS + 1}~123e4567-e89b-42d3-a456-426614174000`

/** Leave `room`, with these ids in it, for the lobby, then press the lobby's button. */
function leaveAndPress(room: string, ids: number[]) {
  const tapWorld = vi.fn(() => true), enterWithoutFlight = vi.fn(async () => {}), leaveWorld = vi.fn()
  const net = { id: 1, room, players: new Map(ids.map(id => [id, {}])), leaveWorld }
  const shell = Object.assign(Object.create(Shell.prototype), {
    started: true, exitAsking: true, game: { input: {} }, setExitAsking() {}, stopAttract() {}, ascent: async () => {},
    sessionNet: () => net, onSwitchPublicWorld: () => true, tapWorld, enterWithoutFlight,
  }) as { answerExit(leave: boolean): void; play(): void }
  shell.answerExit(true)
  expect(leaveWorld).toHaveBeenCalledOnce()
  shell.play()
  return { tapWorld, enterWithoutFlight }
}

it('leads to the standing planet once the last person has left one they made', () => {
  const { tapWorld, enterWithoutFlight } = leaveAndPress(MADE, [1, BOT_ID_BASE])
  expect(tapWorld).toHaveBeenCalledWith(planet)
  expect(enterWithoutFlight).not.toHaveBeenCalled()
})

it('still returns to a made planet somebody else is on, and to any other room', () => {
  for (const [room, ids] of [[MADE, [1, 2]], ['party', [1]], [`public-${planet}`, [1]]] as const) {
    const { tapWorld, enterWithoutFlight } = leaveAndPress(room, [...ids])
    expect(tapWorld).not.toHaveBeenCalled()
    expect(enterWithoutFlight).toHaveBeenCalledOnce()
  }
})
