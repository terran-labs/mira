import { expect, it, vi } from 'vitest'
import { applyChannelDefaults, params, sunPortal } from '../../shared/params'
import { setCreatorSession } from '../../src/vehicles/available'
import { LobbyAddress } from '../../src/ui/LobbyAddress'
import { Shell } from '../../src/ui/Shell'
import { visitCreationVoid } from '../../src/ui/galaxy/creationPortal'

vi.mock('../../src/ui/galaxy/creationPortal', () => ({ visitCreationVoid: vi.fn() }))

function addressFor(href: string) {
  const location = { href }
  const address = new LobbyAddress(location, { state: {}, replaceState: (_state, _title, next) => { location.href = String(next) } })
  return { address, location }
}

it('requires creator access regardless of the old Sun switch', async () => {
  const { address, location } = addressFor('https://mira.cc/?forge=1&gfx=4&wordmark=2#here')
  const shell = { menuVisible: true, transitioning: false, enterSun: vi.fn(async () => {}) }
  const visit = () => Shell.prototype.openForgeLink.call(shell as unknown as Shell, address)
  const previous = sunPortal.value
  try {
    applyChannelDefaults('production')
    setCreatorSession(false)
    expect(visit()).toBe(false)
    setCreatorSession(true)
    params.set('lobby.sunPortal', false)
    expect(visit()).toBe(true)
    expect(shell.enterSun).toHaveBeenCalledOnce()
    await Promise.resolve()
    expect(location.href).toBe('https://mira.cc/?gfx=4&wordmark=2#here')
    address.showLobby()
    expect(new URL(location.href).searchParams.get('gfx')).toBe('4')
    expect(visit()).toBe(false)
    expect(addressFor(location.href).address.playURL().searchParams.has('forge')).toBe(false)
    setCreatorSession(false)
    expect(Shell.prototype.openForgeLink.call(shell as unknown as Shell, addressFor('https://beta.mira.cc/?forge=1').address)).toBe(false)
    expect(Shell.prototype.openForgeLink.call(shell as unknown as Shell, addressFor('https://mira.cc/?forge=1').address)).toBe(false)
  } finally { setCreatorSession(null); applyChannelDefaults('production'); params.set(sunPortal.def.id, previous) }
})

it('holds the parent only at full cover and restores it when SolarForge closes', async () => {
  const previous = sunPortal.value
  const overlay = { inert: false }
  const galaxy = { live: true, enabled: true, sunScreen: { x: 200, y: 350, radius: 8 } }
  const audio = { setLabAudioDuck: vi.fn() }
  const onForgeCover = vi.fn()
  const shell = { menuVisible: true, transitioning: false, overlay, galaxy, audio, onForgeCover,
    creationOpen: false, lobbySheets: [], abort: new AbortController() }
  vi.stubGlobal('document', { activeElement: null })
  vi.mocked(visitCreationVoid).mockImplementationOnce(async (_disc, _audio, _entry, _signal, cover) => {
    expect.soft(overlay.inert).toBe(true)
    expect.soft(audio.setLabAudioDuck.mock.calls).toEqual([[true]])
    expect.soft(galaxy.enabled).toBe(true)
    expect.soft(onForgeCover).not.toHaveBeenCalled()
    cover()
    expect.soft(galaxy.enabled).toBe(false)
    expect.soft(onForgeCover.mock.calls).toEqual([[true]])
    return undefined
  })
  try {
    setCreatorSession(true)
    await Shell.prototype['enterSun'].call(shell as unknown as Shell, undefined, new URL('https://mira.cc/?forge=1'))
    expect(visitCreationVoid).toHaveBeenCalledOnce()
    expect(audio.setLabAudioDuck.mock.calls).toEqual([[true], [false]])
    expect(onForgeCover.mock.calls).toEqual([[true], [false]])
    expect(overlay.inert).toBe(false)
    expect(galaxy.enabled).toBe(true)
  } finally {
    params.set(sunPortal.def.id, previous)
    setCreatorSession(null)
    vi.unstubAllGlobals()
  }
})
