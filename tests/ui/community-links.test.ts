import { expect, it } from 'vitest'
import { communityLinks } from '../../src/ui/communityLinks'

it('leaves Discord out until an invite is configured', () => {
  expect(communityLinks('  ').map(({ href, label }) => [href, label])).toEqual([
    ['https://github.com/terran-labs/mira', 'Mira on GitHub'],
    ['https://terranlabs.com', 'Terran Labs'],
  ])
})

it('orders GitHub before the configured Discord invite and keeps Terran Labs as text', () => {
  const invite = 'https://discord.gg/test-fixture'
  const [github, discord, studio] = communityLinks(invite)
  expect(discord).toMatchObject({ href: invite, label: 'Join the Mira community on Discord' })
  expect(discord?.icon).toContain('<path')
  expect(github?.icon).toContain('<path')
  expect(studio).toEqual({ href: 'https://terranlabs.com', label: 'Terran Labs', text: 'terranlabs.com' })
})

it('uses the permanent Mira invite by default', () => {
  expect(communityLinks()[1]?.href).toBe('https://discord.gg/dxTFZRM')
})
