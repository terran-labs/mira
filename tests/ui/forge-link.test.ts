import { expect, it, vi } from 'vitest'
import { applyChannelDefaults, params, sunPortal } from '../../shared/params'
import { LobbyAddress } from '../../src/ui/LobbyAddress'
import { Shell } from '../../src/ui/Shell'

function addressFor(href: string) {
  const location = { href }
  const address = new LobbyAddress(location, { state: {}, replaceState: (_state, _title, next) => { location.href = String(next) } })
  return { address, location }
}

it('obeys the effective portal setting before starting the lazy visit', async () => {
  const { address, location } = addressFor('https://mira.cc/?forge=1&gfx=4&wordmark=2#here')
  const shell = { menuVisible: true, transitioning: false, enterSun: vi.fn(async () => {}) }
  const visit = () => Shell.prototype.openForgeLink.call(shell as unknown as Shell, address)
  const previous = sunPortal.value
  try {
    applyChannelDefaults('production')
    expect(sunPortal.value).toBe(true)
    expect(visit()).toBe(true)
    expect(shell.enterSun).toHaveBeenCalledOnce()
    await Promise.resolve()
    expect(location.href).toBe('https://mira.cc/?gfx=4&wordmark=2#here')
    address.showLobby()
    expect(new URL(location.href).searchParams.get('gfx')).toBe('4')
    expect(visit()).toBe(false)
    expect(addressFor(location.href).address.playURL().searchParams.has('forge')).toBe(false)
    params.set('lobby.sunPortal', false)
    expect(Shell.prototype.openForgeLink.call(shell as unknown as Shell, addressFor('https://beta.mira.cc/?forge=1').address)).toBe(false)
    expect(Shell.prototype.openForgeLink.call(shell as unknown as Shell, addressFor('https://mira.cc/?forge=1').address)).toBe(false)
  } finally { applyChannelDefaults('production'); params.set(sunPortal.def.id, previous) }
})
