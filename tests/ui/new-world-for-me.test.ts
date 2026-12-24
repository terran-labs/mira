import { describe, expect, it, vi } from 'vitest'
import { currentLinkVersion } from '../../shared/worldLinkVersion'
import { inviteAddress } from '../../src/ui/LobbyAddress'
import { createNewWorldForMe, proposeNewWorld } from '../../src/ui/galaxy/newWorldForMe'
import { generatedWorldName } from '../../src/world/worldName'
import { stampLinkVersion } from '../../src/world/planets'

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

  const worldRoom = 'public-alpine#1025~d3a7594c-474f-42ef-a68a-136e4c73317d'
  const proposal = proposeNewWorld(preview, () => 390, () => 621)
  const roomURL = (room: string) => {
    const url = new URL('https://mira.cc/?v=26.12.1513&autoplay=1&world=desert.1')
    url.searchParams.set('room', room)
    return url
  }

  it('claims the displayed proposal once and shares the accepted world without its claim', async () => {
    const claim = vi.fn(async () => ({ room: worldRoom, seed: proposal.seed, nameSeed: proposal.nameSeed }))
    const navigate = vi.fn<(url: URL) => void>()
    const open = createNewWorldForMe({ roomURL, navigate, claim, newAttempt: () => 'claim-token' })
    const opening = open('alpine', proposal, () => true)
    expect(await open('alpine', proposal, () => true)).toBe(false)
    expect(await opening).toBe(true)
    expect(await open('alpine', proposal, () => true)).toBe(false)
    expect(claim).toHaveBeenCalledExactlyOnceWith('alpine', proposal, 'claim-token')
    const [first] = navigate.mock.calls[0]
    // The marker keeps a new Alpine world's own river banks when its link is opened (#816, #827).
    const world = `alpine.390~world.nameSeed=621,v=${currentLinkVersion()}`
    expect(first.searchParams.get('room')).toBe(worldRoom)
    expect(first.searchParams.get('world')).toBe(world)
    expect(first.searchParams.get('autoplay')).toBe('1')
    expect(first.href).not.toContain('claim-token')
    const invite = new URL(inviteAddress(first, worldRoom, world))
    expect(invite.searchParams.get('room')).toBe(worldRoom)
    expect(invite.searchParams.get('world')).toBe(world)
    expect(invite.searchParams.get('v')).toBe('26.12.1513')
  })

  it('reuses the original attempt after failure and discards a response after selection changes', async () => {
    let selected = true
    const claim = vi.fn().mockRejectedValueOnce(new Error('timeout')).mockImplementationOnce(async () => {
      selected = false
      return { room: worldRoom, seed: proposal.seed, nameSeed: proposal.nameSeed }
    })
    const navigate = vi.fn()
    const newAttempt = vi.fn(() => 'first-attempt')
    const open = createNewWorldForMe({ roomURL, navigate, claim, newAttempt })
    await expect(open('alpine', proposal, () => selected)).rejects.toThrow('timeout')
    await expect(open('alpine', proposal, () => selected)).resolves.toBe(false)
    expect(newAttempt).toHaveBeenCalledOnce()
    expect(claim.mock.calls.map(call => call[2])).toEqual(['first-attempt', 'first-attempt'])
    expect(navigate).not.toHaveBeenCalled()
  })

  it('offers a fresh suggestion when the server rejects the same seed or name', () => {
    const replacement = proposeNewWorld(preview, () => proposal.seed, () => proposal.nameSeed, proposal)
    expect(replacement.seed).not.toBe(proposal.seed)
    expect(replacement.name).not.toBe(proposal.name)
  })
})
