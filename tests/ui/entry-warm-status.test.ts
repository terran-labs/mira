import { afterEach, expect, it, vi } from 'vitest'
import { Shell } from '../../src/ui/Shell'

afterEach(() => vi.unstubAllGlobals())

it('keeps one glass status outside the inert lobby as preparation advances and clears it on failure', async () => {
  const status = { className: '', textContent: '', setAttribute: vi.fn(), remove: vi.fn() }
  vi.stubGlobal('document', { createElement: () => status })
  const stack = { isConnected: true, append: vi.fn() }
  const failure = new Error('preparation stopped')
  const shell = Object.assign(Object.create(Shell.prototype), {
    bottomStack: stack,
    game: {
      precompile: async (report: (label: string) => void) => {
        expect(stack.append).toHaveBeenCalledWith(status)
        expect(status.setAttribute).toHaveBeenCalledWith('role', 'status')
        expect(status.className.split(' ')).toContain('liquid-glass')
        expect(status.textContent).toBe('Preparing world')
        for (const label of ['Preparing post effects', 'Preparing waterfall mist']) {
          report(label)
          expect(status.textContent).toBe(label)
        }
        throw failure
      },
    },
  })
  await expect(shell.warmEntryGraphics()).rejects.toBe(failure)
  expect(stack.append).toHaveBeenCalledOnce()
  expect(status.remove).toHaveBeenCalledOnce()
})

// The bug it would catch: every visit held behind the cover, or its status line changed, by what only a ?meet= link waits for (#1065).
it('ends preparation as before without a link to an animal, and says why it waits on the same line with one', async () => {
  const said: string[] = []
  const status = {
    className: '', setAttribute: vi.fn(), remove: vi.fn(() => said.push('removed')),
    set textContent(words: string) { said.push(words) }, get textContent() { return said.at(-1) ?? '' },
  }
  vi.stubGlobal('document', { createElement: () => status })
  const enter = (arrivalMoment?: Shell['arrivalMoment']) => Object.assign(Object.create(Shell.prototype), {
    bottomStack: { isConnected: true, append: vi.fn() }, arrivalMoment,
    game: { precompile: async (report: (label: string) => void) => report('Preparing post effects') },
  }).warmEntryGraphics() as Promise<void>
  await enter()
  expect(said).toEqual(['Preparing world', 'Preparing post effects', 'removed'])
  said.length = 0
  let land = () => {}
  const entered = enter(say => { say('The owl is coming in to land'); return new Promise<void>(resolve => { land = resolve }) })
  await vi.waitFor(() => expect(said.at(-1)).toBe('The owl is coming in to land'))
  expect(status.remove).toHaveBeenCalledTimes(1)
  land()
  await entered
  expect(said).toEqual(['Preparing world', 'Preparing post effects', 'The owl is coming in to land', 'removed'])
})
