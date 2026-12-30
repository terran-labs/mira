import { afterEach, expect, it, vi } from 'vitest'
import { Shell } from '../../src/ui/Shell'
import { prepareHudReveal, startHudReveal } from '../../src/ui/hudReveal'

afterEach(() => vi.unstubAllGlobals())

it('restores only the controls it exposed if the menu stays open', () => {
  const nav = { hidden: true }
  const attrs = new Map<string, string>()
  const root = {
    classList: { contains: () => false }, querySelector: () => nav, style: { setProperty: vi.fn() },
    hasAttribute: attrs.has.bind(attrs), setAttribute: attrs.set.bind(attrs),
    getAttribute: attrs.get.bind(attrs), removeAttribute: attrs.delete.bind(attrs),
  } as unknown as HTMLElement
  const cover = { isConnected: true } as HTMLElement
  const style = { display: 'flex', visibility: 'visible', opacity: '0.5' }
  vi.stubGlobal('getComputedStyle', () => style)
  prepareHudReveal(root, cover)
  expect(nav.hidden).toBe(true)
  style.opacity = '1'
  for (const hidden of [true, false]) {
    nav.hidden = hidden
    prepareHudReveal(root, cover)
    expect(nav.hidden).toBe(false)
    startHudReveal(root)
    expect(root.hasAttribute('data-hud-ready')).toBe(false)
    expect(nav.hidden).toBe(hidden)
  }
})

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
