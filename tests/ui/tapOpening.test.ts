import { afterEach, expect, it, vi } from 'vitest'
import { tapToBegin } from '../../src/ui/TapToBegin'
import { clearOpeningCue, openingCue, POP_SECONDS, resolveOpeningCue } from '../../src/ui/galaxy/opening'

vi.mock('../../src/audio/unlock', () => ({
  audioContext: () => ({ state: 'running' }),
  audioContextAge: () => 1000,
}))

afterEach(() => { clearOpeningCue(); vi.restoreAllMocks(); vi.unstubAllGlobals() })

function opening(search = '', automated = false, reduced = false, boot = 'loading') {
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([])
  vi.stubGlobal('location', { search })
  vi.stubGlobal('navigator', { webdriver: automated })
  vi.stubGlobal('document', { documentElement: { dataset: { boot } } })
  vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
  return { begin: vi.fn(), cancelBegin: vi.fn(), beginIfRunning: vi.fn(() => true), bangAt: { page: 123 } }
}

it('lifts the veil immediately and schedules once if audio is ready at the first visible frame', async () => {
  const audio = opening()
  audio.beginIfRunning.mockReturnValue(false)
  await new Promise<void>(resolve => tapToBegin(audio)!(resolve))
  expect(audio.beginIfRunning).not.toHaveBeenCalled()
  expect(openingCue.at).toBeNull()
  // The browser clock was running at reveal, but the app audio graph finished afterward.
  audio.beginIfRunning.mockReturnValue(true)
  resolveOpeningCue()
  expect(openingCue.at).toBe(audio.bangAt.page)
  openingCue.at = null
  resolveOpeningCue()
  expect(audio.beginIfRunning).toHaveBeenCalledExactlyOnceWith(POP_SECONDS)
  expect(audio.begin).not.toHaveBeenCalled()
})

it('does not wait or retry when the graph misses the first visible frame', async () => {
  const audio = opening()
  audio.beginIfRunning.mockReturnValue(false)
  await new Promise<void>(resolve => tapToBegin(audio)!(resolve))
  resolveOpeningCue()
  audio.beginIfRunning.mockReturnValue(true)
  resolveOpeningCue()
  expect(audio.beginIfRunning).toHaveBeenCalledOnce()
  expect(audio.begin).not.toHaveBeenCalled()
  expect(openingCue.at).toBeNull()
})

it('drops the first-frame request when the opening is skipped before drawing', async () => {
  const audio = opening()
  await new Promise<void>(resolve => tapToBegin(audio)!(resolve))
  clearOpeningCue()
  resolveOpeningCue()
  expect(audio.beginIfRunning).not.toHaveBeenCalled()
})

it('keeps the timestamp scheduled by a tap gate', () => {
  openingCue.at = 99
  resolveOpeningCue()
  expect(openingCue.at).toBe(99)
})

it('preserves the automated and direct-link bypasses', () => {
  expect(tapToBegin(opening('?room=friends'))).toBeUndefined()
  expect(tapToBegin(opening('', true))).toBeUndefined()
})

it.each([
  ['reduced motion', true, 'loading'],
  ['an already lifted veil', false, 'done'],
] as const)('does not schedule the normal opening with %s', async (_case, reduced, boot) => {
  const audio = opening('', false, reduced, boot)
  await new Promise<void>(resolve => tapToBegin(audio)!(resolve))
  resolveOpeningCue()
  expect(audio.beginIfRunning).not.toHaveBeenCalled()
})
