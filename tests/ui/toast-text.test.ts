/** Toasts stay one line on a phone: a long room name would wrap across the readouts. */
import { expect, it } from 'vitest'
import { joinedText, middleTruncate } from '../../src/ui/toastText'

it('says "Joined as" in the public room and names any other room', () => {
  expect(joinedText('lobby', 'Zimipel')).toBe('Joined as Zimipel')
  expect(joinedText('race-night', 'Zimipel')).toBe('Joined room race-night as Zimipel')
  // Bug (#1008): a made public world announced itself as "Joined room public-vol…351f41559".
  expect(joinedText('public-volcanic#1025~5c7ffc99-b187-4735-9dd3-1a0351f41559', 'Jibu')).toBe('Joined as Jibu')
})

it('cuts long room names from the middle, keeping both ends', () => {
  const short = middleTruncate('touch-aim-portrait-1794854727804')
  expect(short).toHaveLength(20)
  expect(short.startsWith('touch-aim')).toBe(true)
  expect(short.endsWith('4727804')).toBe(true)
  expect(short).toContain('…')
  expect(middleTruncate('lobby')).toBe('lobby')
})
