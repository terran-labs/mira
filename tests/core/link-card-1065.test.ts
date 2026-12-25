import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { Shell } from '../../src/ui/Shell'
import { readLinkStart, type LinkWorld } from '../../src/world/linkStart'
import type { MeetStart } from '../../src/world/Terrain'

// Bugs caught: a plain ?meet= link left at a lobby that says nothing of it; its start used up by entering another planet first; a card
// opened over what the visitor had opened, or in an ordinary visit.
const link = (query: string) => readLinkStart(new URLSearchParams(query), () => {})
const start = { animal: { x: 0, y: 0, z: 0 }, home: 0, position: new THREE.Vector3(10, 0, 0), heading: 1, look: 1, note: '', beside: [] } as MeetStart
const arrive = (planet: string, meetStart: () => MeetStart | undefined = () => start): LinkWorld =>
  ({ terrain: { size: 2048, wrapSize: 2048, meetStart }, opens: true, setHour: () => {}, planet })

describe('a plain ?meet= link', () => {
  it("names its planet's card and says who lives there, and no other link does", () => {
    for (const query of ['planet=ice&meet=yeti', 'meet=yeti', 'planet=ICE&meet=polar-bear&time=9']) {
      const one = link(query)
      expect(one.card, query).toBe('ice')
      expect(one.says('ice'), query).toMatch(/^(A Yeti family lives|Polar bears live) here\. .*start beside them\.$/)
      expect(one.says('alpine'), query).toBeUndefined()
    }
    // No link, nobody we know, a planet they do not live on, and links that name a room or a world of their own.
    for (const query of ['', 'planet=ice', 'planet=ice&meet=goat', 'planet=alpine&meet=yeti', 'planet=ice&meet=yeti&room=camp', 'planet=ice&seed=7&meet=yeti', 'world=ice.7&meet=yeti']) {
      const one = link(query)
      expect([one.card, one.says('ice'), one.says('alpine')], query).toEqual([undefined, undefined, undefined])
    }
  })

  it('keeps its start through another planet, uses it once on its own, and then says nothing more', () => {
    const one = link('planet=ice&meet=yeti'), asked = vi.fn(() => start)
    expect(one.take(arrive('alpine', asked))).toBeUndefined()
    expect(asked).not.toHaveBeenCalled()
    expect(one.says('ice')).toBeDefined()
    expect(one.take(arrive('ice', asked))).toBe(start)
    expect(one.says('ice')).toBeUndefined()
    expect(one.take(arrive('ice', asked))).toBeUndefined()
    // A room of its own is wherever the link leads, whatever planet it turns out to be.
    expect(link('planet=ice&meet=yeti&room=camp').take(arrive('alpine'))).toBe(start)
  })
})

describe('the lobby a plain ?meet= link opens', () => {
  const lobby = (state: object = {}) => {
    const galaxy = { awaitsChoice: true }, activateGalaxyWorld = vi.fn()
    const shell = {
      linkCard: 'ice', galaxy, galaxyWorlds: [{ id: 'alpine' }, { id: 'ice' }], lobbySettings: { isOpen: false }, lobbySheets: [],
      publicDirectoryVisible: () => true, activateGalaxyWorld, ...state,
    }
    const openLinkCard = (Shell.prototype as unknown as { openLinkCard(this: unknown): void }).openLinkCard
    return { shell, galaxy, activateGalaxyWorld, frame: () => openLinkCard.call(shell) }
  }

  it('opens the card once, when the lobby stands complete', () => {
    const { galaxy, activateGalaxyWorld, frame } = lobby()
    galaxy.awaitsChoice = false
    frame(); frame()
    expect(activateGalaxyWorld).not.toHaveBeenCalled()
    galaxy.awaitsChoice = true
    frame(); frame()
    expect(activateGalaxyWorld).toHaveBeenCalledOnce()
    expect(activateGalaxyWorld.mock.calls[0][0]).toEqual({ id: 'ice' })
  })

  it('never opens it over what the visitor has opened, then or later', () => {
    for (const chose of [{ selectedBiome: { recipe: 'alpine' } }, { planetCardEntry: { id: 'custom' } }, { lobbySettings: { isOpen: true } }, { lobbySheets: [{ isOpen: true }] }, { started: true }]) {
      const { shell, activateGalaxyWorld, frame } = lobby(chose)
      frame()
      Object.assign(shell, { selectedBiome: undefined, planetCardEntry: undefined, lobbySettings: { isOpen: false }, lobbySheets: [], started: false })
      frame()
      expect(activateGalaxyWorld, JSON.stringify(chose)).not.toHaveBeenCalled()
    }
  })
})
