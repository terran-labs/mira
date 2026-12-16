import { describe, expect, it, vi } from 'vitest'
import { inviteAddress } from '../../src/ui/LobbyAddress'
import { createNewWorldForMe, proposeNewWorld } from '../../src/ui/galaxy/newWorldForMe'
import { generatedWorldName } from '../../src/world/worldName'

const preview = { seed: 4242, nameSeed: 172 }

describe('New World for Me', () => {
  it('uses independent draws for the terrain and suggested name', () => {
    const proposal = proposeNewWorld(preview, () => 390, () => 621)
    expect(proposal).toEqual({ seed: 390, nameSeed: 621, name: generatedWorldName(621) })
    const renamed = proposeNewWorld(preview, () => 390, () => 622)
    expect(renamed.seed).toBe(proposal.seed)
    expect(renamed.nameSeed).not.toBe(proposal.nameSeed)
  })

  it('keeps terrain and the visible suggestion distinct from the preview when a draw repeats', () => {
    const proposal = proposeNewWorld(preview, () => preview.seed, () => preview.nameSeed)
    expect(proposal.seed).not.toBe(preview.seed)
    expect(proposal.nameSeed).not.toBe(preview.nameSeed)
    expect(proposal.name).not.toBe(generatedWorldName(preview.nameSeed))
    expect(proposal.name).toBe(generatedWorldName(proposal.nameSeed))
  })

  it('passes the displayed proposal to one shareable unlisted room even on repeated activation', () => {
    const firstRoom = 'p-abcdefghijklmnopqrstuv'
    const newRoom = vi.fn(() => firstRoom)
    const navigate = vi.fn<(url: URL) => void>()
    const roomURL = (room: string) => {
      const url = new URL('https://mira.cc/?v=26.12.1513&autoplay=1&world=desert.1')
      url.searchParams.set('room', room)
      return url
    }
    const open = createNewWorldForMe({ roomURL, navigate, newRoom })
    const proposal = proposeNewWorld(preview, () => 390, () => 621)
    expect(open('alpine', proposal)).toBe(true)
    expect(open('alpine', proposal)).toBe(false)
    expect(newRoom).toHaveBeenCalledOnce()
    const [first] = navigate.mock.calls[0]
    const world = 'alpine.390~world.nameSeed=621'
    expect(first.searchParams.get('room')).toBe(firstRoom)
    expect(first.searchParams.get('world')).toBe(world)
    expect(first.searchParams.get('autoplay')).toBe('1')
    const invite = new URL(inviteAddress(first, firstRoom, world))
    expect(invite.searchParams.get('room')).toBe(firstRoom)
    expect(invite.searchParams.get('world')).toBe(world)
    expect(invite.searchParams.get('v')).toBe('26.12.1513')
  })
})
