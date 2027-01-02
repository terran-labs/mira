import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { spatialGuide, welcomeOnEntry, type GuideVehicle } from '../../src/ui/help/spatialGuide'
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
  closest() { return null }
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

function openSpotlight(quick = false, touch = false, leftHanded = false, guideVehicle?: () => GuideVehicle) {
  const dialog = new SpotlightElement(), opener = new SpotlightElement()
  const control = new SpotlightElement(), slot = new SpotlightElement()
  vi.stubGlobal('document', {
    createElement: (tag: string) => tag === 'dialog' ? dialog : new SpotlightElement(),
    createComment: () => slot,
  })
  const abort = new AbortController(), closed = vi.fn()
  const spotlight = new LobbySpotlight(new SpotlightElement() as unknown as HTMLElement, abort.signal, {
    touch: () => touch, leftHanded: () => leftHanded, guideVehicle,
    actions: () => [command('help', 'Help & Controls', () => spotlight.showHelp())],
    settings: () => [
      { kind: 'setting', id: quick ? 'audio.master' : 'fps', label: quick ? 'Master volume' : 'Frame rate cap', detail: quick ? 'Sound' : 'Graphics',
        control: control as unknown as HTMLElement, activate: control.focus },
      ...(quick ? [{ kind: 'setting' as const, id: 'frame-cap', label: 'Frame rate cap', detail: 'Graphics',
        activate: vi.fn() }] : []),
    ],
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

it('opens the shared guide below Quick settings without Frame rate cap and returns to the same editor', () => {
  const f = openSpotlight(true)
  try {
    const groups = f.dialog.querySelector('[role=grid]').children
    expect(groups[0].children[0].textContent).toBe('Quick settings')
    // Frame rate cap must not appear in empty-query Quick settings (#1706).
    expect(groups[0].children.length).toBe(2)
    const button = groups[1].children[0].children[0].children[0]
    expect(button.children[0].textContent).toBe('Help & Controls')
    button.onclick!()
    expect(f.dialog.dataset.guide).toBe('search')
    const guide = f.dialog.querySelector('.spotlight-guide').innerHTML
    expect(guide).toContain('>H</kbd>')
    expect(guide).toContain('>T</kbd>')
    expect(guide).toContain('Quick Ride Scope')
    expect(guide).toContain('Drive and steer')
    expect(guide).not.toMatch(/guide-halves|stickFill|Tap twice/)
    expect(guide).not.toContain('Ways to play')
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
    expect(f.dialog.dataset.guide).toBe('search')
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

it.each([false, true])('opens Help directly from the rail and restores focus on dismissal (touch %s)', touch => {
  const f = openSpotlight(false, touch)
  try {
    f.spotlight.close(false)
    const button = new SpotlightElement()
    f.input.focus.mockClear()
    f.spotlight.showHelp('rail', button as unknown as HTMLElement)
    expect(f.spotlight.open).toBe(true)
    expect(f.dialog.querySelector('h2').textContent).toBe('Help & Controls')
    const guide = f.dialog.querySelector('.spotlight-guide').innerHTML
    expect(guide).toContain(touch ? 'Drag on the left' : 'guide-cluster')
    expect(guide).toContain('guide-prompt')
    expect(guide.indexOf('guide-prompt')).toBeLessThan(guide.indexOf('guide-cards'))
    expect(f.dialog.querySelector('.card-close').focus).toHaveBeenCalledOnce()
    expect(f.input.focus).not.toHaveBeenCalled()
    if (touch) f.dialog.dispatchEvent(new Event('click'))
    else f.dialog.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }))
    expect(f.spotlight.open).toBe(false)
    expect(button.focus).toHaveBeenCalledOnce()
  } finally { f.abort.abort() }
})

it.each([false, true])('maps both touch views to the driving hand (left-handed %s)', left => {
  const f = openSpotlight(true, true, left)
  try {
    const search = f.dialog.querySelector('[role=grid]').children[1].children[0].children[0].children[0]
    search.onclick!()
    const guide = f.dialog.querySelector('.spotlight-guide')
    const drive = 'Drag on the ' + (left ? 'right' : 'left') + '</strong><span>Drive and steer'
    const look = 'Drag on the ' + (left ? 'left' : 'right') + '</strong><span>Look around'
    expect(guide.innerHTML).toContain(drive)
    expect(guide.innerHTML).toContain(look)
    expect(guide.innerHTML.indexOf(look) < guide.innerHTML.indexOf(drive)).toBe(left)
    expect(guide.innerHTML).toContain(left ? 'Tap twice on the left' : 'Tap twice on the right')
    expect(guide.innerHTML).toContain('<span>Zoom</span><strong>Two-finger pinch</strong>')
    expect(guide.innerHTML).toContain('Tap anywhere to play')
    expect(guide.innerHTML).not.toMatch(/Zoom in|Zoom out|Spread two fingers|guide-actions|glass-round/)
    const headings = [...guide.innerHTML.matchAll(/<h3>.*?<\/svg>(.*?)<\/h3>/g)].map(match => match[1])
    expect(headings).toEqual(['Tips &amp; Extras', left ? 'Camera' : 'On the Right Side'])
    expect(guide.innerHTML).not.toContain('About Mira')
    const help = guide.innerHTML
    f.dialog.dispatchEvent(new Event('click'))
    expect(f.spotlight.open).toBe(false)
    f.spotlight.showHelp('welcome')
    expect(f.dialog.querySelector('h2').textContent).toBe('Help & Controls')
    expect(guide.innerHTML).toBe(help)
    f.dialog.querySelector('.card-close').dispatchEvent(new Event('click'))
    expect(f.spotlight.open).toBe(false)
  } finally { f.abort.abort() }
})

it('reads the current vehicle on every opening and keeps both movement clusters on desktop only', () => {
  let vehicle: GuideVehicle = { kind: 'rey' }
  const f = openSpotlight(false, false, false, () => vehicle)
  try {
    const guide = f.dialog.querySelector('.spotlight-guide')
    f.spotlight.showHelp()
    expect(guide.innerHTML).toContain('Move Rey')
    expect(guide.innerHTML).toContain('>Shift</kbd> Jump')
    expect(guide.innerHTML).toContain('>Space</kbd> Hoverboard')
    expect(guide.innerHTML).not.toMatch(/guide-halves|stickFill|Drive and steer/)
    expect(guide.innerHTML.match(/class="guide-cluster"/g)).toHaveLength(2)
    for (const key of 'WASD↑←↓→') expect(guide.innerHTML).toContain('>' + key + '</kbd>')
    f.spotlight.close(false)
    vehicle = { kind: 'omega' }
    f.spotlight.showHelp('welcome')
    expect(guide.innerHTML).toContain('Click anywhere to play')
    expect(guide.innerHTML).not.toContain('guide-halves')
    expect(guide.innerHTML).toContain('Drive and steer')
    expect(guide.innerHTML).toContain('>Space</kbd> Toggle roof')
    expect(guide.innerHTML).not.toContain('Move Rey')
  } finally { f.abort.abort() }
})

it('teaches parkour instead of the old board, camera and Zorb bindings when Rey jumps on Space', () => {
  const rey: GuideVehicle = { kind: 'rey', jumpOnSpace: true }
  const keyboard = spatialGuide(false, false, rey)
  for (const action of ['Shift</kbd> Sprint', 'Space</kbd> Jump', 'Z</kbd> Hoverboard']) expect(keyboard).toContain(action)
  expect(keyboard).not.toMatch(/Zorb|Cycle cameras|guide-halves/)
  const touch = spatialGuide(true, false, rey)
  expect(touch).toContain('Hold JUMP in the air')
  expect(touch).toContain('Hold TUCK as you run')
  expect(touch).not.toMatch(/BRAKE|ZORB|<kbd|Space|Shift|guide-actions|glass-round/)
})

it('keeps touch free of keyboard hints, omits redundant pill captions, combines zoom, and restores the center divider (#2159)', () => {
  const vehicles: GuideVehicle[] = [
    { kind: 'buggy' },
    { kind: 'hovercraft' },
    { kind: 'rey' },
    { kind: 'cyber', config: 2 },
    { kind: 'jet' },
    { kind: 'hovercraft', subMode: 'sub' },
    { kind: 'buggy', zorbed: true },
  ]
  const views = vehicles.map(vehicle => spatialGuide(true, false, vehicle))
  for (const guide of views) {
    expect(guide).toContain('guide-halves')
    expect(guide).toContain('<span>Zoom</span><strong>Two-finger pinch</strong>')
    expect(guide).not.toMatch(/Zoom in|Zoom out|Spread two fingers|Pinch two fingers/)
    expect(guide).not.toMatch(/guide-actions|glass-round/)
    expect(guide).not.toMatch(/<kbd|W\s*A\s*S\s*D|arrow keys|mouse|keyboard|guide-cluster/i)
  }
  expect(views[0]).not.toMatch(/BRAKE|WINGS|ZORB/)
  expect(views[1]).not.toMatch(/BRAKE|HOP|ZORB/)
  expect(views[0]).toContain('Drive and steer')
  expect(views[2]).toContain('Move Rey')
  expect(views[4]).toContain('Pitch and bank')
  expect(views[6]).toContain('Roll and steer')

  const css = readFileSync(new URL('../../src/ui/help/spatialGuide.css', import.meta.url), 'utf8')
  expect(css).toMatch(/--divider:\s*linear-gradient\(/)
  expect(css).toMatch(/\.guide-halves\s*\{[^}]*position:\s*relative;[^}]*\}/s)
  expect(css).toMatch(/\.guide-halves::before\s*\{[^}]*width:\s*1px;[^}]*background:\s*var\(--divider\);[^}]*\}/s)
  expect(css).not.toMatch(/\.guide-touch\s+\.guide-actions|b\.glass-round/)
})

it('offers Help once on first world entry and only remembers a successful opening', () => {
  const storage = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) })
  vi.stubGlobal('navigator', { webdriver: true })
  const open = vi.fn(() => true)
  welcomeOnEntry(open)
  vi.stubGlobal('navigator', { webdriver: false })
  storage.set('mira.touch.driven', '1')
  welcomeOnEntry(open)
  expect(open).not.toHaveBeenCalled()
  storage.clear()
  welcomeOnEntry(() => false)
  expect(storage.size).toBe(0)
  welcomeOnEntry(open)
  welcomeOnEntry(open)
  expect(open).toHaveBeenCalledOnce()
  expect(storage.size).toBe(1)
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

it('opens with the Find field alone and reserves title and close controls for Help (#1815)', () => {
  const f = openSpotlight()
  try {
    expect(f.dialog.innerHTML.indexOf('<input')).toBeLessThan(f.dialog.innerHTML.indexOf('<button'))
    expect(f.dialog.innerHTML).toContain('placeholder="Find friends, places, settings"')
    expect(f.dialog.innerHTML).toContain('<h2 id="lobby-spotlight-title" hidden>Find</h2>')
    expect(f.dialog.innerHTML).toContain('aria-label="Find"')
    expect(f.dialog.innerHTML).toContain('class="card-close" hidden')
    f.spotlight.showHelp('search')
    expect(f.dialog.querySelector('h2').textContent).toBe('Help & Controls')
    f.dialog.querySelector('.spotlight-back').onclick!()
    expect(f.dialog.querySelector('h2').hidden).toBe(true)
    expect(f.dialog.querySelector('.card-close').hidden).toBe(true)
  } finally {
    f.abort.abort()
  }
})
