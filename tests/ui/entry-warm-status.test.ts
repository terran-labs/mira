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
