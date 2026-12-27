import { afterEach, expect, it, vi } from 'vitest'
import { MEET_LINKS } from '../../src/world/meetLinks'
import { discoveries, encounters, mountHiddenGems, studies } from '../../src/dev/theLab/hiddenGems'
import { sectionFromQuery, sections } from '../../src/dev/theLab/routes'

const views = vi.hoisted(() => ({ alpine: vi.fn(), planet: vi.fn(), atmosphere: vi.fn(), spaceBases: vi.fn(), audio: vi.fn(), npcs: vi.fn(), ufoStudies: vi.fn(), scene: vi.fn(), collection: vi.fn() }))
vi.mock('../../src/dev/theLab/lifetime', () => ({
  labLifetime: () => new AbortController().signal, disposeLabFrame: vi.fn(), disposeLabDocument: vi.fn(),
}))
vi.mock('../../src/ui/scrollBoundaryFade', () => ({ mountScrollBoundaryFades: vi.fn() }))
vi.mock('../../src/ui/cardClose', () => ({ CARD_CLOSE: '', trackFocusModality: vi.fn() }))
vi.mock('../../src/dev/theLab/showcaseView', () => ({ mountShowcase: vi.fn() }))
vi.mock('../../src/dev/theLab/alpine', () => ({ mountAlpine: views.alpine }))
vi.mock('../../src/dev/theLab/planetWorkbench', () => ({ mountPlanet: views.planet }))
vi.mock('../../src/dev/theLab/atmosphereWorkbench', () => ({ mountAtmosphere: views.atmosphere }))
vi.mock('../../src/dev/theLab/spaceBasesWorkbench', () => ({ mountSpaceBases: views.spaceBases }))
vi.mock('../../src/dev/theLab/audioWorkbench', () => ({ mountAudio: views.audio }))
vi.mock('../../src/dev/theLab/npcs', () => ({ mountNpcs: views.npcs }))
vi.mock('../../src/dev/theLab/ufoStudies', () => ({ mountUfoStudies: views.ufoStudies }))
vi.mock('../../src/dev/theLab/sceneView', () => ({ mountScene: views.scene }))
vi.mock('../../src/dev/theLab/page', () => ({ mountCollection: views.collection }))

class Element extends EventTarget {
  id = ''
  dataset: Record<string, string> = {}
  hidden = true
  href = ''
  src = ''
  textContent = ''
  children: Element[] = []
  attributes = new Map<string, string>()
  constructor(readonly tag = '') { super() }
  append(...children: Element[]) {
    this.children.push(...children)
  }
  prepend(child: Element) {
    this.children.unshift(child)
  }
  setAttribute(key: string, value: string) {
    this.attributes.set(key, value)
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it('offers every meet and discovery once, with Open and Copy pointing to the same clean URL', async () => {
  const entry = new URL('https://example.test/forge?section=hidden-gems&token=private#note')
  vi.stubGlobal('location', entry)
  vi.stubGlobal('document', { createElement: (tag: string) => new Element(tag) })
  const writeText = vi.fn((_text: string) => Promise.resolve())
  vi.stubGlobal('navigator', { clipboard: { writeText } })
  const main = new Element(), lifetime = new AbortController()
  mountHiddenGems(main as unknown as HTMLElement, lifetime.signal)
  const all = (node: Element): Element[] => [node, ...node.children.flatMap(all)]
  const cards = all(main).filter(node => node.tag === 'article')
  const christmas = new URL(discoveries.find(gem => gem.title === 'Christmas at Camp')!.path, 'https://mira.cc')
  expect(christmas.searchParams.get('meet')).toBe('yeti')
  expect(christmas.searchParams.get('celebration')).toBe('christmas')
  expect(christmas.searchParams.has('time')).toBe(false)
  const expected = [...encounters, ...discoveries, ...studies].map(gem => gem.path)
  expect(new Set(expected).size).toBe(expected.length)
  expect(cards).toHaveLength(expected.length)
  for (const name of MEET_LINKS) expect(expected).toContain('/?meet=' + name)
  for (const card of cards) {
    const nodes = all(card)
    const open = nodes.find(node => node.tag === 'a')!
    const path = nodes.find(node => node.tag === 'code')!.textContent
    expect(expected).toContain(path)
    expect(open.href).toBe(entry.origin + path)
    expect(open.textContent).toBe('Open')
    const url = new URL(open.href)
    if (url.pathname === '/forge') expect(sectionFromQuery(url.searchParams)).toBeDefined()
    else expect(url.pathname).toBe('/')
    const copy = nodes.find(node => node.tag === 'button')!
    expect(copy.children[0].textContent).toBe('Copy Invite Link')
    copy.dispatchEvent(new Event('click'))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(writeText).toHaveBeenLastCalledWith(open.href)
    expect(copy.children[0].textContent).toBe('Copied')
  }
  expect(new Set(writeText.mock.calls.map(([href]) => href)).size).toBe(expected.length)
  lifetime.abort()
})

it.each(sections)('mounts %s from its navigation link', async (section) => {
  vi.resetModules()
  const url = new URL('https://example.test/lab.html?section=' + section.toLowerCase())
  if (section === 'NPCs') url.searchParams.set('item', 'omega-pilot')
  const nodes = new Map<string, Element>()
  const get = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, new Element())
    return nodes.get(id)!
  }
  const error = vi.spyOn(console, 'error')
  vi.stubGlobal('location', url)
  const window = new EventTarget()
  vi.stubGlobal('window', window)
  vi.stubGlobal('parent', window)
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    querySelector: get,
    getElementById: (id: string) => get('#' + id),
    createElement: () => new Element(),
  }))
  await import('../../src/dev/theLab/shell')
  await vi.waitFor(() => {
    const current = get('nav').children.filter((link) => link.attributes.has('aria-current'))
    expect(current.map((link) => link.textContent)).toEqual([section])
    if (section === 'Hidden Gems') {
      expect(get('main').children[0]?.id).toBe('hidden-gems')
      expect(get('main').dataset.ready).toBe('true')
    } else if (section === 'Alpine') {
      const panel = get('main').children[0]
      expect(panel?.id).toBe('alpine-panel')
      expect(views.alpine).toHaveBeenCalledExactlyOnceWith(panel, expect.any(AbortSignal))
      expect(get('main').dataset.ready).toBe('true')
    } else if (section === 'NPCs') {
      const panel = get('main').children[0]
      expect(panel?.id).toBe('npc-panel')
      expect(views.npcs).toHaveBeenCalledExactlyOnceWith(panel, url.searchParams, expect.any(AbortSignal))
      expect(views.collection).not.toHaveBeenCalled()
    } else if (section === 'Scenes') {
      expect(get('main').children[0]?.id).toBe('scene-panel')
      expect(views.scene).toHaveBeenCalledOnce()
    } else if (section === 'UFO Studies') {
      expect(get('main').children[0]?.id).toBe('ufo-panel')
      expect(views.ufoStudies).toHaveBeenCalledOnce()
    } else {
      const panel =
        section === 'Vehicles' ? '#showroom'
          : section === 'Planets' ? '#planet-panel'
            : section === 'Atmosphere' ? '#atmosphere-panel'
              : section === 'Space Bases' ? '#space-bases-panel'
                : section === 'Audio' ? '#audio-panel'
                  : section === 'In This Build' ? '#showcase'
                    : '#collection'
      expect(get(panel).hidden).toBe(false)
      if (section === 'Planets') expect(views.planet).toHaveBeenCalledOnce()
      else if (section === 'Atmosphere') expect(views.atmosphere).toHaveBeenCalledOnce()
      else if (section === 'Space Bases') expect(views.spaceBases).toHaveBeenCalledOnce()
      else if (section === 'Audio') expect(views.audio).toHaveBeenCalledOnce()
      else if (section === 'Vehicles') expect(get(panel).children[0].src).toContain('/vehicle-lab.html?')
      else if (section !== 'In This Build') expect(views.collection).toHaveBeenCalledWith(section === 'Effects' ? 'FX' : section, expect.any(AbortSignal))
    }
    expect(get('nav').children.map((link) => new URL(link.href, url).searchParams.get('section'))).toEqual(
      sections.map((s) => s.toLowerCase()),
    )
  })
  if (section === 'Alpine') {
    const [panel, signal] = views.alpine.mock.calls[0]
    // Back/forward between fragment entries stays within the mounted Alpine document.
    for (const hash of ['#alpine-wildlife-title', '#alpine-vista', '#alpine-wildlife-title']) {
      url.hash = hash
      window.dispatchEvent(new Event('popstate'))
      window.dispatchEvent(new Event('hashchange'))
    }
    await vi.dynamicImportSettled()
    expect(views.alpine).toHaveBeenCalledOnce()
    expect(get('main').children).toEqual([panel])
    expect(signal.aborted).toBe(false)
  }
  expect(error).not.toHaveBeenCalled()
})

it('opens a legacy vehicle link from the standalone shell and returns to a clean Galaxy URL', async () => {
  vi.resetModules()
  const assign = vi.fn()
  const url = Object.assign(new URL('https://mira.cc/?forge=hover-sub&room=private-room&v=26.12.1601&webgl=1'), { assign })
  const nodes = new Map<string, Element>()
  const get = (id: string) => {
    if (!nodes.has(id)) nodes.set(id, new Element())
    return nodes.get(id)!
  }
  const window = new EventTarget()
  vi.stubGlobal('window', window)
  vi.stubGlobal('parent', window)
  vi.stubGlobal('location', url)
  vi.stubGlobal('history', { replaceState: (_state: unknown, _title: string, href: string) => { url.href = href } })
  vi.stubGlobal('document', Object.assign(new EventTarget(), {
    querySelector: (selector: string) => selector.startsWith('meta') ? { content: '/assets/creation-pinned' } : get(selector),
    getElementById: (id: string) => get('#' + id),
    createElement: () => new Element(),
    body: new Element(),
  }))
  await import('../../src/dev/theLab/shell')
  await vi.waitFor(() => expect(get('main').dataset.ready).toBe('true'))
  expect(url.pathname).toBe('/forge')
  expect(url.searchParams.get('section')).toBe('vehicles')
  expect(url.searchParams.has('room')).toBe(false)
  const vehicle = new URL(get('#showroom').children[0].src)
  expect(vehicle.pathname).toBe('/v/26.12.1601/assets/creation-pinned/vehicle-lab.html')
  expect(vehicle.searchParams.get('vehicle')).toBe('hover-sub-morph')
  expect(vehicle.searchParams.has('room')).toBe(false)
  get('.card-close').dispatchEvent(new Event('click'))
  expect(assign).toHaveBeenCalledExactlyOnceWith('https://mira.cc/?v=26.12.1601&webgl=1')
})
