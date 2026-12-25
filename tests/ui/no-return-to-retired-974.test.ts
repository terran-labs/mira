// Issues #974 and #1131. Bug caught: somebody left a public planet they had made, went back, and was told it is
// no longer available. It is retired once nobody is on it: at once when they were alone, or while they were in
// the lobby when the others left after them.
import { afterEach, expect, it, vi } from 'vitest'
import { BOT_ID_BASE } from '../../shared/protocol'
import { MAX_PUBLIC_ROOMS } from '../../shared/publicRooms'
import { Shell } from '../../src/ui/Shell'
import { currentPlanet } from '../../src/world/planets'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

const planet = currentPlanet().id
const MADE = `public-${planet}#${MAX_PUBLIC_ROOMS + 1}~123e4567-e89b-42d3-a456-426614174000`

/** The room service's answer when asked about MADE: still there, retired, or none until the question is given up. */
function service(answer: 'there' | 'retired' | 'none') {
  vi.stubGlobal('fetch', vi.fn((_: string, init: RequestInit) => answer === 'none'
    ? new Promise((_, fail) => init.signal!.addEventListener('abort', () => fail(init.signal!.reason)))
    : Promise.resolve(answer === 'there' ? Response.json({ room: MADE, recipeId: planet, seed: 5, nameSeed: 7 }) : new Response(null, { status: 404 }))))
}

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

it('still returns to a made planet somebody else is on, and to any other room', async () => {
  service('there')
  for (const [room, ids] of [[MADE, [1, 2]], ['party', [1]], [`public-${planet}`, [1]]] as const) {
    const { tapWorld, enterWithoutFlight } = leaveAndPress(room, [...ids])
    await vi.waitFor(() => expect(enterWithoutFlight).toHaveBeenCalledOnce())
    expect(tapWorld).not.toHaveBeenCalled()
  }
})

it('leads to the standing planet when the others have left a made one since (#1131)', async () => {
  service('retired')
  const { tapWorld, enterWithoutFlight } = leaveAndPress(MADE, [1, 2])
  await vi.waitFor(() => expect(tapWorld).toHaveBeenCalledWith(planet))
  expect(enterWithoutFlight).not.toHaveBeenCalled()
})

it('goes back as before when the room service does not answer (#1131)', async () => {
  service('none')
  const { tapWorld, enterWithoutFlight } = leaveAndPress(MADE, [1, 2])
  await vi.waitFor(() => expect(enterWithoutFlight).toHaveBeenCalledOnce(), { timeout: 4000 })
  expect(tapWorld).not.toHaveBeenCalled()
})
