import { expect, it } from 'vitest'
import { historyGapExceeded } from '../../src/fx/post/PostChain'
import { postHistoryGap } from '../../src/fx/post/params'

it('keeps picture history through an ordinary frame and never trusts a broken clock (#824)', () => {
  const limit = postHistoryGap.def.default as number
  // A 60 fps and a 15 fps frame are play, not a gap: clearing history there would blink the sky every frame.
  expect(historyGapExceeded(1 / 60, limit)).toBe(false)
  expect(historyGapExceeded(1 / 15, limit)).toBe(false)
  // A clock that went backwards or is not a number is a gap; so is a limit that is not a number.
  expect(historyGapExceeded(NaN, limit)).toBe(true)
  expect(historyGapExceeded(10, NaN)).toBe(true)
  expect(historyGapExceeded(1 / 60, NaN)).toBe(false)
  // However the setting is tuned, some gap still clears the history: a minute away is never the same picture.
  expect(historyGapExceeded(60, postHistoryGap.def.max as number)).toBe(true)
})
