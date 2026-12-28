import { afterEach, expect, it, vi } from 'vitest'
import { command } from '../../src/ui/searchVocabulary'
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
  dataset: Record<string, string> = {}
  innerHTML = ''
  textContent = ''
  onclick?: () => void
  value = ''
  open = false
  hidden = false
  children: SpotlightElement[] = []
  private readonly queried = new Map<string, SpotlightElement>()
  focus = vi.fn()
  setAttribute() {}
  removeAttribute() {}
  remove() {}
  replaceWith = vi.fn()
  matches() { return false }
  querySelectorAll() { return this.children.filter(child => 'directory' in child.dataset) }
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

function openSpotlight(quick = false) {
  const dialog = new SpotlightElement(), opener = new SpotlightElement()
  const control = new SpotlightElement(), slot = new SpotlightElement()
  vi.stubGlobal('document', {
    createElement: (tag: string) => tag === 'dialog' ? dialog : new SpotlightElement(),
    createComment: () => slot,
  })
  const abort = new AbortController(), closed = vi.fn()
  const spotlight = new LobbySpotlight(new SpotlightElement() as unknown as HTMLElement, abort.signal, {
    actions: () => [command('help', 'Help & Controls', () => spotlight.showHelp())],
    settings: () => [{ kind: 'setting', id: quick ? 'frame-cap' : 'fps', label: 'Frame rate cap', detail: 'Graphics',
      control: control as unknown as HTMLElement, activate: control.focus }],
    savedWorlds: () => [],
    publicResults: async () => [],
    closed,
  })
  spotlight.show(opener as unknown as HTMLElement)
  return { spotlight, dialog, opener, input: dialog.querySelector('input'), abort, closed, control, slot }
}

afterEach(() => vi.unstubAllGlobals())

it.each(['result', 'heading', 'command'])('carries the trimmed query through a Settings %s after closing Search', route => {
  const dialog = new SpotlightElement()
  vi.stubGlobal('document', { createElement: (tag: string) => tag === 'dialog' ? dialog : new SpotlightElement() })
  const abort = new AbortController()
  const openSettings = vi.fn(), showRow = vi.fn()
  const spotlight = new LobbySpotlight(new SpotlightElement() as unknown as HTMLElement, abort.signal, {
    actions: () => [command('settings', 'Settings', openSettings)],
    settings: () => [{ kind: 'setting', id: 'audio.surfaceFoley', label: 'Surface micro-foley volume', detail: 'Audio', activate: showRow }],
    savedWorlds: () => [], publicResults: async () => [],
  })
  spotlight.show(new SpotlightElement() as unknown as HTMLElement)
  const input = dialog.querySelector('input')
  const query = route === 'command' ? 'preferences' : 'surface micro'
  input.value = `  ${query}  `
  input.dispatchEvent(new Event('input'))
  if (route === 'heading') dialog.querySelector('[role=grid]').children[0].children[0].children[0].onclick!()
  else input.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter' }))
  expect(spotlight.open).toBe(false)
  expect(route === 'result' ? showRow : openSettings).toHaveBeenCalledWith(query)
  abort.abort()
})

it('keeps the active editor in place when directory results arrive and returns it on close', async () => {
  vi.useFakeTimers()
  const f = openSpotlight()
  try {
    f.input.value = 'frame rate'
    f.input.dispatchEvent(new Event('input'))
    expect(f.control.replaceWith).toHaveBeenCalledWith(f.slot)
    f.input.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter' }))
    expect(f.control.focus).toHaveBeenCalledOnce()
    await vi.runAllTimersAsync()
    expect(f.spotlight.open).toBe(true)
    expect(f.slot.replaceWith).not.toHaveBeenCalled()
    expect(f.control.replaceWith).toHaveBeenCalledOnce()
    f.spotlight.close()
    expect(f.slot.replaceWith).toHaveBeenCalledWith(f.control)
  } finally {
    f.abort.abort()
    vi.useRealTimers()
  }
})

it('opens the shared guide below Quick settings and returns to the same editor', () => {
  const f = openSpotlight(true)
  try {
    const groups = f.dialog.querySelector('[role=grid]').children
    expect(groups[0].children[0].textContent).toBe('Quick settings')
    const button = groups[1].children[0].children[0].children[0]
    expect(button.children[0].textContent).toBe('Help & Controls')
    button.onclick!()
    expect(f.dialog.dataset.guide).toBe('open')
    const guide = f.dialog.querySelector('.spotlight-guide').innerHTML
    expect(guide).toContain('>H</kbd></span>horn')
    expect(guide).toContain('>T</kbd></span>hold for Quick Ride Scope')
    expect(guide).toContain('Ways to play')
    expect(guide).not.toContain('<img')
    f.dialog.querySelector('.spotlight-back').onclick!()
    expect(f.dialog.dataset.guide).toBeUndefined()
    expect(f.spotlight.open).toBe(true)
    expect(f.slot.replaceWith).not.toHaveBeenCalled()
  } finally { f.abort.abort() }
})

it.each(['help', 'controls', 'keybinds'])('opens %s on Enter and isolates Escape', query => {
  const f = openSpotlight()
  try {
    f.input.value = query
    f.input.dispatchEvent(new Event('input'))
    const enter = () => f.input.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Enter' }))
    enter()
    expect(f.dialog.dataset.guide).toBe('open')
    f.dialog.querySelector('.spotlight-back').onclick!()
    expect(f.input.value).toBe(query)
    enter()
    const escape = Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' })
    f.dialog.dispatchEvent(escape)
    expect(escape.defaultPrevented).toBe(true)
    expect(f.spotlight.open).toBe(false)
    expect(f.closed).toHaveBeenCalledOnce()
    expect(f.opener.focus).toHaveBeenCalledOnce()
    expect(f.dialog.dataset.guide).toBeUndefined()
  } finally { f.abort.abort() }
})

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
