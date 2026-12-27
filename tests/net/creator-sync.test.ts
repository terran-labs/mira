import { expect, it, vi } from 'vitest'
import { CREATOR_KEY_EVENT, forgetCreatorKey, setLocalPortal, storeCreatorKey } from '../../src/core/creatorKey'
import { NetClient } from '../../src/net'
import { playVehicles } from '../../src/ui/VehicleChoice'
import { confirmedMapAdmin } from '../../src/ui/minimapLayers'
import { canShowProjectSetting, hasCreatorAccess, isVehicleAvailable, isVehicleSelectable, setCreatorSession } from '../../src/vehicles/available'
import { newTrucks } from '../../shared/previewParams'

it('updates live pickers and creator tools only for the latest proof, even with trucks off', () => {
  const send = vi.fn()
  const client = Object.assign(Object.create(NetClient.prototype, { connected: { value: true } }), {
    id: 1, players: new Map([[1, { id: 1 }]]), remotes: new Map(), send,
    creatorRevision: 0, roomCreatorSync: true,
  })
  const profile = (creatorRequest?: number, role?: 'creator') =>
    client.onMessage({ type: 'profile', creatorRequest, player: { id: 1, role } })
  const check = (active: boolean) => {
    expect(hasCreatorAccess()).toBe(active)
    expect(isVehicleSelectable('rey')).toBe(active)
    expect(playVehicles().some(v => v.id === 'rey')).toBe(active)
    expect(canShowProjectSetting('rey.maglevFeel')).toBe(active)
    expect(confirmedMapAdmin()).toBe(active)
  }
  const events = new EventTarget()
  const store = new Map()
  vi.stubGlobal('window', { miraNet: client })
  vi.stubGlobal('localStorage', { setItem: store.set.bind(store), getItem: store.get.bind(store), removeItem: store.delete.bind(store) })
  vi.stubGlobal('dispatchEvent', events.dispatchEvent.bind(events))
  events.addEventListener(CREATOR_KEY_EVENT, () => client.creatorChanged())
  const trucks = newTrucks.value
  try {
    newTrucks.value = 0
    setCreatorSession(false)
    setLocalPortal(true)
    check(false)
    expect(storeCreatorKey('x')).toBe(true)
    expect(send).toHaveBeenLastCalledWith({ type: 'creator-key', request: 1, creator: 'x' })
    check(false)
    profile(1, 'creator')
    check(true)
    expect(isVehicleAvailable('rey')).toBe(true)
    expect(isVehicleSelectable('omega')).toBe(false)
    forgetCreatorKey()
    expect(send).toHaveBeenLastCalledWith({ type: 'creator-key', request: 2 })
    check(false)
    profile(1, 'creator')
    profile(undefined, 'creator')
    check(false)
    profile(2)
    check(false)
  } finally {
    newTrucks.value = trucks
    setLocalPortal(false)
    setCreatorSession(null)
    vi.unstubAllGlobals()
  }
})
