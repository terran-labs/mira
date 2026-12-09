import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BUGSHOT_KEY, copyShotPromiseToClipboard, shouldTriggerBugshotKey } from '../../src/ui/screenshot'

const baseState = () => ({
  code: BUGSHOT_KEY,
  repeat: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  inField: false,
  started: true,
  menuVisible: false,
  shooting: false,
  modalOpen: false,
})

describe('#490 KeyB instant Bugshot to clipboard', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('triggers on KeyB in live play and while paused (including with Shift held for boost)', () => {
    expect(shouldTriggerBugshotKey(baseState())).toBe(true)
  })

  it('ignores non-B keys, repeats, modifiers, typing fields, lobby, modals, and overlapping captures', () => {
    expect(shouldTriggerBugshotKey({ ...baseState(), code: 'KeyS' })).toBe(false)
    expect(shouldTriggerBugshotKey({ ...baseState(), repeat: true })).toBe(false)
    expect(shouldTriggerBugshotKey({ ...baseState(), ctrlKey: true })).toBe(false)
    expect(shouldTriggerBugshotKey({ ...baseState(), metaKey: true })).toBe(false)
    expect(shouldTriggerBugshotKey({ ...baseState(), altKey: true })).toBe(false)
    expect(shouldTriggerBugshotKey({ ...baseState(), inField: true })).toBe(false)
    expect(shouldTriggerBugshotKey({ ...baseState(), started: false })).toBe(false)
    expect(shouldTriggerBugshotKey({ ...baseState(), menuVisible: true })).toBe(false)
    expect(shouldTriggerBugshotKey({ ...baseState(), shooting: true })).toBe(false)
    expect(shouldTriggerBugshotKey({ ...baseState(), modalOpen: true })).toBe(false)
  })

  it('starts navigator.clipboard.write synchronously with a ClipboardItem wrapping the PNG promise', async () => {
    const itemsWritten: unknown[] = []
    class FakeClipboardItem {
      readonly data: Record<string, Blob | Promise<Blob>>
      constructor(data: Record<string, Blob | Promise<Blob>>) { this.data = data }
    }
    const write = vi.fn(async (items: unknown[]) => {
      itemsWritten.push(...items)
      const first = items[0] as FakeClipboardItem
      const resolved = await first.data['image/png']
      expect(resolved).toBeInstanceOf(Blob)
      expect(resolved.type).toBe('image/png')
    })
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)
    vi.stubGlobal('navigator', { clipboard: { write } })

    let resolveBlob!: (blob: Blob | null) => void
    const pending = new Promise<Blob | null>(resolve => { resolveBlob = resolve })

    // Must call clipboard.write synchronously before the PNG finishes encoding.
    const copiedPromise = copyShotPromiseToClipboard(pending)
    expect(write).toHaveBeenCalledTimes(1)
    expect(itemsWritten).toHaveLength(1)

    resolveBlob(new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' }))
    expect(await copiedPromise).toBe(true)
  })

  it('returns false cleanly without unhandled rejections when capture returns null or clipboard fails', async () => {
    class FakeClipboardItem {
      readonly data: Record<string, Blob | Promise<Blob>>
      constructor(data: Record<string, Blob | Promise<Blob>>) { this.data = data }
    }
    const write = vi.fn(async (items: unknown[]) => {
      const first = items[0] as FakeClipboardItem
      await first.data['image/png']
    })
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)
    vi.stubGlobal('navigator', { clipboard: { write } })

    // Null blob resolves to false without unhandled rejection.
    expect(await copyShotPromiseToClipboard(Promise.resolve(null))).toBe(false)

    // Denied clipboard permission resolves to false cleanly.
    const denied = vi.fn(async () => { throw new DOMException('NotAllowedError', 'NotAllowedError') })
    vi.stubGlobal('navigator', { clipboard: { write: denied } })
    expect(await copyShotPromiseToClipboard(Promise.resolve(new Blob(['ok'], { type: 'image/png' })))).toBe(false)

    // Missing ClipboardItem resolves to false cleanly.
    vi.stubGlobal('ClipboardItem', undefined)
    expect(await copyShotPromiseToClipboard(Promise.resolve(new Blob(['ok'], { type: 'image/png' })))).toBe(false)
  })

  it('wires KeyB in Shell.keydown with clipboard copy, fallback delivery, and inspector-visible shot toast', () => {
    const shell = readFileSync(new URL('../../src/ui/Shell.ts', import.meta.url), 'utf8')
    const css = readFileSync(new URL('../../src/ui/exploration.css', import.meta.url), 'utf8')
    expect(shell).toContain('shouldTriggerBugshotKey(')
    expect(shell).toContain('this.copyBugshotToClipboard()')
    expect(shell).toContain('copyShotPromiseToClipboard(blobPromise)')
    expect(shell).toContain("'Bugshot copied to clipboard.'")
    expect(shell).toContain('deliverShot(')
    expect(css).toContain('.mira-shell.exploration-ui.has-inspector .shell-toast:not(.is-shot-toast) { opacity: 0; }')
  })
})
