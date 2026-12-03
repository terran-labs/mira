import { expect, it, vi } from 'vitest'
import { bindPortalHeading } from '../../src/ui/creatorReveal'

it('opens only after five heading taps within the time window', () => {
  const heading = new EventTarget() as HTMLElement
  const open = vi.fn()
  let time = 0
  bindPortalHeading(heading, new AbortController().signal, open, () => time)
  const tap = () => heading.dispatchEvent(new Event('click'))
  for (let i = 0; i < 4; i++) tap()
  time = 2501
  tap()
  expect(open).not.toHaveBeenCalled()
  for (let i = 0; i < 4; i++) tap()
  expect(open).toHaveBeenCalledTimes(1)
})
