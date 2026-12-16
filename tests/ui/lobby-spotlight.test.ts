import { afterEach, expect, it, vi } from 'vitest'
import { LobbySpotlight, rankSpotlightResults } from '../../src/ui/galaxy/LobbySpotlight'

it('keeps exact labels and label words ahead of twelve earlier incidental matches', () => {
  const incidental = Array.from({ length: 12 }, (_, i) => ({
    label: `Other setting ${i}`, detail: 'Graphics', keywords: 'Frame rate cap',
  }))
  const partial = { label: 'Frame rates cap', detail: 'Graphics' }
  const words = { label: 'Desktop frame rate cap', detail: 'Graphics' }
  const exact = { label: 'Frame rate cap', detail: 'Graphics' }
  const results = rankSpotlightResults([...incidental, partial, words, exact], '  FRAME rate cap ')
  expect(results).toHaveLength(12)
  expect(results.slice(0, 3)).toEqual([exact, words, partial])
})

it('ignores the selector used to locate a setting', () => {
  const setting = { id: '.wi-framecap-select', label: 'Frame rate cap', detail: 'Graphics' }
  expect(rankSpotlightResults([setting], 'select')).toEqual([])
})

class SpotlightElement extends EventTarget {
  value = ''
  open = false
  hidden = false
  children: SpotlightElement[] = []
  private readonly queried = new Map<string, SpotlightElement>()
  focus = vi.fn()
  setAttribute() {}
  removeAttribute() {}
  remove() {}
  showModal() { this.open = true }
  close() { this.open = false }
  append(...children: SpotlightElement[]) { this.children.push(...children) }
  replaceChildren() { this.children = [] }
  get childElementCount() { return this.children.length }
  querySelector(selector: string) {
    const child = this.queried.get(selector) ?? new SpotlightElement()
    this.queried.set(selector, child)
    return child
  }
}

function openSpotlight() {
  const dialog = new SpotlightElement(), opener = new SpotlightElement()
  vi.stubGlobal('document', { createElement: (tag: string) => tag === 'dialog' ? dialog : new SpotlightElement() })
  const abort = new AbortController(), closed = vi.fn()
  const spotlight = new LobbySpotlight(new SpotlightElement() as unknown as HTMLElement, abort.signal, {
    settings: () => [{ kind: 'setting', id: 'fps', label: 'Frame rate cap', detail: 'Graphics', activate: vi.fn() }],
    savedWorlds: () => [],
    publicResults: async () => [],
    closed,
  })
  spotlight.show(opener as unknown as HTMLElement)
  return { spotlight, dialog, opener, input: dialog.querySelector('input'), abort, closed }
}

afterEach(() => vi.unstubAllGlobals())

it.each(['', 'frame rate'])('closes Spotlight and restores focus on the first Escape (%s)', query => {
  const f = openSpotlight()
  try {
    f.input.value = query
    f.input.dispatchEvent(new Event('input'))
    const escape = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' })
    f.dialog.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(true)
    expect(f.spotlight.open).toBe(false)
    expect(f.closed).toHaveBeenCalledOnce()
    expect(f.opener.focus).toHaveBeenCalledOnce()
  } finally {
    f.abort.abort()
  }
})

it('lets Escape finish IME editing before closing Spotlight', () => {
  const f = openSpotlight()
  try {
    f.input.dispatchEvent(new Event('compositionstart'))
    const composingEscape = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape', isComposing: false })
    f.dialog.dispatchEvent(composingEscape)
    expect(composingEscape.defaultPrevented).toBe(false)
    const cancel = new Event('cancel', { cancelable: true })
    f.dialog.dispatchEvent(cancel)
    expect(cancel.defaultPrevented).toBe(true)
    expect(f.spotlight.open).toBe(true)
    expect(f.opener.focus).not.toHaveBeenCalled()
    f.input.dispatchEvent(new Event('compositionend'))
    const escape = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' })
    f.dialog.dispatchEvent(escape)
    expect(f.spotlight.open).toBe(false)
    expect(f.opener.focus).toHaveBeenCalledOnce()
  } finally {
    f.abort.abort()
  }
})
