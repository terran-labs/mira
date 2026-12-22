import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Inspector Copy/Paste icon-only actions (#174) and active search border (#177)', () => {
  it('renders WORLD_ACTIONS and SETTINGS_ACTIONS Copy and Paste buttons as circular icon-only wi-json-btn controls without visible labels', () => {
    const source = readFileSync('src/ui/inspector/Inspector.ts', 'utf8')
    const worldMatch = /const WORLD_ACTIONS = ([\s\S]*?)\n\/\*\*/.exec(source)
    const settingsMatch = /const SETTINGS_ACTIONS = ([\s\S]*?)\n\nexport interface/.exec(source)
    expect(worldMatch).not.toBeNull()
    expect(settingsMatch).not.toBeNull()

    const worldHtml = worldMatch![1]!
    const settingsHtml = settingsMatch![1]!

    // Copy/Paste actions in World and This device (Settings) use circular .wi-json-btn without <span>Copy</span> or <span>Paste</span>.
    for (const [blockName, html] of [['WORLD_ACTIONS', worldHtml], ['SETTINGS_ACTIONS', settingsHtml]] as const) {
      expect(html, blockName).toContain('wi-json-actions')
      expect(html, blockName).toContain('panel-action wi-json-btn')
      expect(html, blockName).not.toMatch(/<span>\s*(Copy|Paste)\s*<\/span>/i)
      expect(html, blockName).toContain('aria-label=')
      expect(html, blockName).toContain('data-tip=')
    }

    expect(worldHtml).toContain('data-wi="copy-world"')
    expect(worldHtml).toContain('data-wi="paste-world"')
    expect(worldHtml).toContain('data-wi="reset"')
    expect(settingsHtml).toContain('data-wi="copy-section"')
    expect(settingsHtml).toContain('data-wi="paste-section"')
  })

  it('toggles .is-active on the search input alongside .is-searching and defines a pulsing border with reduced-motion fallback', () => {
    const inspectorTs = readFileSync('src/ui/inspector/Inspector.ts', 'utf8')
    const inspectorCss = readFileSync('src/ui/inspector/inspector.css', 'utf8')
    const haloCss = readFileSync('src/ui/theme-halo.css', 'utf8')

    expect(inspectorTs).toContain("classList.toggle('is-searching', active)")
    expect(inspectorTs).toContain("querySelector<HTMLInputElement>('.wi-search')?.classList.toggle('is-active', active)")

    for (const css of [inspectorCss, haloCss]) {
      expect(css).toContain('.wi-search')
      expect(css).toContain('.is-active')
      expect(css).toContain('.is-searching')
      expect(css).toContain('wi-search-active-pulse')
      expect(css).toContain('prefers-reduced-motion: reduce')
      expect(css).toContain('animation: none')
    }
    expect(inspectorCss).toContain('@keyframes wi-search-active-pulse')
  })

  it('syncs .wi-search on native search events and capture-phase Escape so clearing never leaves .is-searching stuck', () => {
    const inspectorTs = readFileSync('src/ui/inspector/Inspector.ts', 'utf8')
    expect(inspectorTs).toContain("searchInput.addEventListener('search', syncSearch, { signal })")
    expect(inspectorTs).toContain("event.code === 'Escape' && event.target === searchInput")
    expect(inspectorTs).toContain("searchInput.value = ''")
  })
})
