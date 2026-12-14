import { afterEach, describe, expect, it, vi } from 'vitest'
import { BIOME_NAMES } from '../../shared/recipes'
import { LOBBY_ORBIT_HIDDEN, PLANETS, lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { applyStartWorld } from '../../src/core/startWorld'
import { currentPlanet } from '../../src/world/planets'
import { joinRoom, namesItsOwnWorld } from '../../src/core/publicWorlds'
import { DEFAULT_ROOM, roomFromQuery } from '../../src/core/roomAddress'
import { worldSeed } from '../../shared/params'
import { marsEntryURL, renderMarsFeaturedCard } from '../../src/dev/theLab/marsCard'
import { bodyOf, orbitLayout } from '../../src/ui/galaxy/Galaxy'

interface FakeNode {
  tagName: string
  className: string
  id: string
  textContent: string
  href: string
  innerHTML: string
  dataset: Record<string, string>
  attrs: Record<string, string>
  children: FakeNode[]
  listeners: Record<string, Array<(e: { preventDefault: () => void }) => void>>
  setAttribute: (k: string, v: string) => void
  append: (...nodes: FakeNode[]) => void
  addEventListener: (type: string, fn: (e: { preventDefault: () => void }) => void) => void
}

function makeFakeDocument() {
  const create = (tag: string): FakeNode => {
    const node: FakeNode = {
      tagName: tag.toUpperCase(),
      className: '',
      id: '',
      textContent: '',
      href: '',
      innerHTML: '',
      dataset: {},
      attrs: {},
      children: [],
      listeners: {},
      setAttribute(k, v) { this.attrs[k] = v },
      append(...nodes) { this.children.push(...nodes) },
      addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn) },
    }
    return node
  }
  return { createElement: create }
}

function walk(node: FakeNode, out: FakeNode[] = []): FakeNode[] {
  out.push(node)
  for (const child of node.children) walk(child, out)
  return out
}

describe('#485 Mars lobby exclusion and Central Sun featured card', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('excludes Mars and merged Obsidian from the primary orbiting lobby while keeping all 8 other worlds (7 planets + Moon) intact', () => {
    const orbit = lobbyOrbitPlanets()
    expect(LOBBY_ORBIT_HIDDEN.has('ares')).toBe(true)
    expect(LOBBY_ORBIT_HIDDEN.has('obsidian')).toBe(true)
    expect(orbit.some(p => p.id === 'ares')).toBe(false)
    expect(orbit.some(p => p.id === 'obsidian')).toBe(false)
    expect(orbit).toHaveLength(PLANETS.length - 2)
    expect(orbit.map(p => p.id)).toEqual(['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'badlands', 'moon', 'swamp'])

    // Orbit layout still computes 7 orbiting planet lanes + Alpine's Moon cleanly.
    const bodies = orbit.map(p => bodyOf({ id: p.id, recipe: p.id, label: p.label, land: p.swatch[0], sea: p.swatch[1], glow: false, seed: 1 }))
    const places = orbitLayout(bodies, 0)
    expect(places.filter(p => p.parent === undefined)).toHaveLength(7)
    expect(places[orbit.findIndex(p => p.id === 'moon')].parent).toBe(orbit.findIndex(p => p.id === 'alpine'))
  })

  it('builds a canonical Enter Mars URL that launches straight into the public Mars world', () => {
    const from = new URL('https://beta.mira.cc/assets/creation-abc/lab.html?portal=1&v=26.12.900&gfx=3&webgl=1')
    const url = marsEntryURL(from)
    expect(url.origin).toBe('https://beta.mira.cc')
    expect(url.pathname).toBe('/')
    expect(url.searchParams.get('planet')).toBe('ares')
    expect(url.searchParams.has('seed')).toBe(false)
    expect(url.searchParams.has('room')).toBe(false)
    expect(url.searchParams.get('autoplay')).toBe('1')
    expect(url.searchParams.get('gfx')).toBe('3')
    expect(url.searchParams.get('webgl')).toBe('1')
    expect(url.searchParams.get('v')).toBe('26.12.900')

    // Starting from this URL selects Mars ('ares') and routes straight into public-ares (not a parallel room).
    expect(applyStartWorld(url.searchParams, null).source).toBe('link')
    expect(currentPlanet().id).toBe('ares')
    expect(currentPlanet().label).toBe('Mars')
    expect(BIOME_NAMES[9]).toBe('Mars')
    expect(namesItsOwnWorld(url.searchParams, worldSeed.value)).toBe(false)
    expect(roomFromQuery(url.searchParams)).toBe(DEFAULT_ROOM)
    expect(joinRoom(roomFromQuery(url.searchParams), 'ares')).toEqual({ room: 'public-ares', recipe: 'ares' })
  })

  it('renders a procedural zero-bitmap featured Mars card inside the Central Sun portal that dispatches mira-lab-playtest', () => {
    const posted: Array<{ data: unknown; origin: string }> = []
    vi.stubGlobal('document', makeFakeDocument())
    vi.stubGlobal('location', { origin: 'https://beta.mira.cc', href: 'https://beta.mira.cc/lab.html?portal=1' })
    vi.stubGlobal('parent', { postMessage: (data: unknown, origin: string) => posted.push({ data, origin }) })

    const card = renderMarsFeaturedCard(new URL('https://beta.mira.cc/lab.html?portal=1'), true) as unknown as FakeNode
    const all = walk(card)
    expect(card.className).toBe('mars-featured-card')
    expect(card.dataset.featuredWorld).toBe('ares')
    expect(all.find(n => n.tagName === 'H3')?.textContent).toBe('Mars')
    const art = all.find(n => n.className === 'mars-featured-art')
    expect(art?.innerHTML).toContain('<svg')
    expect(art?.innerHTML).not.toContain('<img')

    const cta = all.find(n => n.dataset.enterMars === 'ares')!
    expect(cta).toBeDefined()
    expect(cta.textContent).toBe('Enter Mars')

    let prevented = false
    for (const fn of cta.listeners.click ?? []) fn({ preventDefault: () => { prevented = true } })
    expect(prevented).toBe(true)
    expect(posted).toHaveLength(1)
    expect(posted[0].origin).toBe('https://beta.mira.cc')
    expect(posted[0].data).toEqual({
      type: 'mira-lab-playtest',
      href: marsEntryURL(new URL('https://beta.mira.cc/lab.html?portal=1')).href,
    })
  })
})
