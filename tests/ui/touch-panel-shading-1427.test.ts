import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parse } from 'postcss'
import { Shell } from '../../src/ui/Shell'

const glass = parse(readFileSync(new URL('../../src/ui/glass.css', import.meta.url), 'utf8'))

function rule(...parts: string[]) {
  const match = glass.nodes.find(node => node.type === 'rule' && parts.every(part => node.selector.includes(part)))
  if (match?.type !== 'rule') throw new Error(`Missing shared glass rule for ${parts.join(', ')}`)
  return match
}

describe('touch controls use the open panel material (#1427)', () => {
  it('keeps both DOM roots on the same palette when entering and changing worlds', () => {
    const root = () => {
      const tokens = new Map<string, string>()
      return { tokens, dataset: {}, style: { setProperty: tokens.set.bind(tokens), removeProperty: tokens.delete.bind(tokens) } }
    }
    const shell = { element: root(), touch: { element: root() } }
    const sync = (Shell.prototype as unknown as { syncWorldBiome(recipe: string): void }).syncWorldBiome
    for (const recipe of ['alpine', 'volcanic']) {
      sync.call(shell, recipe)
      expect(shell.touch.element.dataset).toMatchObject({ worldBiome: recipe })
      expect(shell.element.tokens.has('--world-land')).toBe(true)
      expect(shell.touch.element.tokens).toEqual(shell.element.tokens)
    }
  })

  it('gives the whole thumb grid the in-world panel tint, sheen and frost', () => {
    const holo = 'html[data-glass-material="holodeck"]'
    const world = rule(holo, '.is-playing,', '.is-playing ~ .touch-controls')
    const card = rule(holo, '.wi-card.is-open')
    const button = rule(holo + ' .liquid-glass')
    for (const token of ['--holo-surface', '--holo-sheen']) {
      expect(world.toString()).toContain(token + ':')
      expect(card.toString()).toContain('var(' + token + ')')
      expect(button.toString()).toContain('var(' + token + ')')
    }
    expect(rule(holo, '.touch-actions', '.hud-navigation').toString()).toContain('--holo-control-filter: var(--holo-card-filter)')
    expect(card.toString()).toContain('backdrop-filter: var(--holo-card-filter')
    expect(button.toString()).toContain('backdrop-filter: var(--holo-control-filter')
  })

  it('shares Flat card frost and Liquid fallback tint without painting over shader glass', () => {
    const flat = rule('[data-glass-material="flat"]', '.touch-actions', '.wi-card.is-open')
    const liquid = rule('[data-glass-material="liquid"]', '.touch-actions', '.wi-card')
    expect(flat.toString()).toContain('backdrop-filter: var(--flat-card-filter')
    expect(liquid.toString()).toContain('var(--interface-tint)')
    for (const surface of [flat, liquid]) {
      expect(surface.selector.split('.touch-actions')[1]).toContain(':not([data-glass-surface="shader"])')
    }
  })
})
