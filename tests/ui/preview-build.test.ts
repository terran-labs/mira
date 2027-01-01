import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadPreviewBuild, previewEnabled } from '../../src/ui/previewBuild'

describe('preview build visibility', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('does not probe public hosts or leak into filming', () => {
    for (const host of ['mira.cc', 'beta.mira.cc', 'www.mira.cc', 'unknown.example', 'mira.ts.net.example']) {
      expect(previewEnabled(host, false)).toBe(false)
    }
    for (const host of ['localhost', '127.0.0.1', '[::1]', 'preview.example.ts.net']) {
      expect(previewEnabled(host, false)).toBe(true)
      expect(previewEnabled(host, true)).toBe(false)
    }
  })

  it('leaves the lobby untouched when a local server returns a missing file, HTML or malformed JSON', async () => {
    const lobby = { append: vi.fn() }
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    for (const result of [new Response(null, { status: 404 }), new Response('<html>'), new Response('{')]) {
      fetch.mockResolvedValueOnce(result)
      await loadPreviewBuild(lobby as unknown as HTMLElement, new AbortController().signal)
    }
    expect(lobby.append).not.toHaveBeenCalled()
  })
})
