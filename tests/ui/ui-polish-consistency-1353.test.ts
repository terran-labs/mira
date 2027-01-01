/**
 * Blocking invariants for #1353 (UI consistency & polish):
 * 1. Global rule: no :hover rule anywhere in src/ui/ may lift a button or control vertically.
 * 2. Audio / Music labels and inverted switch polarity (ON = audible, OFF = muted).
 * 3. Single-line "Bots play with me" label and Game -> Me row order.
 * 4. Settings quality selector matches 44 px capsule pill geometry with zero white dashes below.
 * 5. Unified pillbox text fields (.wi-pill-field) with smaller inline label and integrated dice divider.
 * 6. Phone Home shorter height, larger borderless UFO icon, zero hover lift, tactile press pulse.
 * 7. Subtler toggle switches with zero bright outer bloom.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildTree,
  INVERTED_SWITCH_IDS,
  limits,
  SECTIONS,
  switchDisplayState,
  type PropertyDef,
} from '../../src/ui/inspector/model'
import { muted, musicMuted } from '../../src/audio/params'
import { playWithMe } from '../../src/bots/play/PlayDirector'
import { GLASS_FLAT, GLASS_HOLODECK, GLASS_LIQUID, glassStyle } from '../../shared/params'
import { glassShaderSelected, glassStyles, holodeckBlurEligible } from '../../src/ui/glassMaterial'

function walkFiles(dir: string, exts: string[]): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...walkFiles(full, exts))
    else if (exts.some(ext => full.endsWith(ext))) out.push(full)
  }
  return out
}

function stripCssComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '')
}

/**
 * Extract every CSS rule block whose selector contains :hover and flag any vertical
 * positional shift (translateY, translate/translate3d with non-zero Y, top, margin-top).
 */
function findHoverVerticalShifts(filePath: string, css: string): string[] {
  const violations: string[] = []
  const cleaned = stripCssComments(css)
  const blockRe = /([^{}@;][^{}]*?)\{([^{}]*)\}/g
  let match: RegExpExecArray | null
  while ((match = blockRe.exec(cleaned)) !== null) {
    const selector = match[1].trim().replace(/\s+/g, ' ')
    const body = match[2].trim()
    if (!selector.includes(':hover')) continue
    const hasTranslateY = /\btranslateY\s*\(\s*(?!0(?:px|%|em|rem)?\s*\))/i.test(body)
    const hasTranslate2dY = /\btranslate(?:3d)?\s*\(\s*[^,)]+,\s*(?!0(?:px|%|em|rem)?\s*[,)])[^,)]+/i.test(body)
    const hasStandaloneTranslateY = /(?:^|;)\s*translate\s*:\s*\S+\s+(?!0(?:px|%|em|rem)?(?:\s|;|$))/i.test(body)
    const hasTopShift = /(?:^|;)\s*(?:top|margin-top)\s*:/i.test(body)
    if (hasTranslateY || hasTranslate2dY || hasStandaloneTranslateY || hasTopShift) {
      violations.push(`${filePath}: "${selector}" -> { ${body} }`)
    }
  }
  return violations
}

describe('#1353 global no-hover-lift rule across src/ui/', () => {
  it('bans any :hover rule that lifts or shifts a control vertically in src/ui/**/*.{css,ts}', () => {
    const cssFiles = walkFiles('src/ui', ['.css'])
    expect(cssFiles.length).toBeGreaterThan(10)
    const violations: string[] = []
    for (const file of cssFiles) {
      violations.push(...findHoverVerticalShifts(file, readFileSync(file, 'utf8')))
    }
    const tsFiles = walkFiles('src/ui', ['.ts'])
    for (const file of tsFiles) {
      const src = readFileSync(file, 'utf8')
      if (!src.includes(':hover')) continue
      violations.push(...findHoverVerticalShifts(file, src))
    }
    expect(violations).toEqual([])
  })

  it('documents the permanent no-hover-lift rule in src/ui/AGENTS.md and ops/DECISIONS.md', () => {
    const uiAgents = readFileSync('src/ui/AGENTS.md', 'utf8')
    expect(uiAgents).toMatch(/never physically move a button upward on hover/i)
    const decisions = readFileSync('ops/DECISIONS.md', 'utf8')
    expect(decisions).toContain('#1353')
  })
})

describe('Game and Vehicle Switcher glass controls', () => {
  const me = readFileSync('src/ui/inspector/me-card.css', 'utf8')
  const glass = readFileSync('src/ui/glass.css', 'utf8')
  const chrome = readFileSync('src/ui/card-chrome.css', 'utf8')
  const rows = readFileSync('src/ui/inspector/switch.css', 'utf8')

  it('shares the mode icon inset across the paint cells and actions', () => {
    expect(chrome).toMatch(/game\.mode[^{}]+> button \{[^}]+var\(--game-icon-inset\)/)
    expect(me).toMatch(/wi-swatch input\[type=color\] \{[^}]+left: var\(--game-icon-inset\)/)
    expect(me).toMatch(/wi-tint-actions button > svg \{[^}]+left: var\(--game-icon-inset\)/)
  })

  it('centers the name dice independently of the editable text', () => {
    expect(me).toMatch(/button\.wi-name-roll \{[^}]+flex: 0 0 [^;]+;[^}]+place-items: center;/)
  })

  it('lets panel glass show through the input and group tracks', () => {
    expect(glass).toMatch(/holodeck"\] .mira-shell .wi-pill-field \{[^}]+background: transparent;/)
    expect(glass.match(/--seg-track-bg: [^;]+;/g)?.every(rule => rule.includes('transparent'))).toBe(true)
  })

  it('fades row highlights to transparent on both sides of the hit area', () => {
    expect(rows).toMatch(/\.wi-hit, label\.s3-switch-field[^{}]+\{[^}]+linear-gradient\(90deg, transparent, var\(--row-shimmer\)[^;]+transparent\)/)
  })
})

describe('#1353 Audio, Music, Bots, and Game -> Me row order', () => {
  it('renames Mute audio -> Audio, Mute music -> Music, and Bots may play with me -> Bots play with me', () => {
    expect(muted.def.label).toBe('Audio')
    expect(musicMuted.def.label).toBe('Music')
    expect(playWithMe.def.label).toBe('Bots play with me')
    // Underlying defaults stay false (audible) and true (bots play with me).
    expect(muted.def.default).toBe(false)
    expect(musicMuted.def.default).toBe(false)
    expect(playWithMe.def.default).toBe(true)
  })

  it('inverts Audio and Music switch polarity so ON = audible ("on") and OFF = muted ("muted")', () => {
    expect(INVERTED_SWITCH_IDS.has('audio.muted')).toBe(true)
    expect(INVERTED_SWITCH_IDS.has('audio.musicMuted')).toBe(true)

    expect(switchDisplayState('audio.muted', false)).toEqual({ checked: true, word: 'on' })
    expect(switchDisplayState('audio.muted', true)).toEqual({ checked: false, word: 'muted' })
    expect(switchDisplayState('audio.musicMuted', false)).toEqual({ checked: true, word: 'on' })
    expect(switchDisplayState('audio.musicMuted', true)).toEqual({ checked: false, word: 'muted' })

    // Non-inverted switches remain unchanged.
    expect(switchDisplayState('bots.playWithMe', true)).toEqual({ checked: true, word: 'on' })
    expect(switchDisplayState('bots.playWithMe', false)).toEqual({ checked: false, word: 'off' })

    const audioDef: PropertyDef = { id: 'audio.muted', label: 'Audio', group: 'Sound', scope: 'client', default: false }
    expect(limits(audioDef)).toBe('on or muted · default on · yours only')
  })

  it('orders Player & Audio rows as Audio, Music, Bots play with me, Show my location to other players', () => {
    const gameSpec = SECTIONS.find(s => s.id === 'game')!
    const mePart = gameSpec.parts.find(p => p.title === 'Player & Audio')!
    expect(mePart.leadIds).toEqual([
      'audio.muted',
      'audio.musicMuted',
      'bots.playWithMe',
      'net.shareLocation',
    ])

    const defs: PropertyDef[] = [
      { id: 'net.shareLocation', label: 'Show my location to other players', group: 'Share', scope: 'client', default: true },
      { id: 'bots.playWithMe', label: 'Bots play with me', group: 'Bots', scope: 'client', default: true },
      { id: 'audio.muted', label: 'Audio', group: 'Sound', scope: 'client', default: false },
      { id: 'audio.musicMuted', label: 'Music', group: 'Sound', scope: 'client', default: false },
    ]
    const tree = buildTree(defs)
    const gameNode = tree.find(s => s.id === 'game')!
    const meNode = gameNode.parts.find(p => p.title === 'Player & Audio')!
    const ids = meNode.groups.flatMap(g => g.properties.map(d => d.id))
    expect(ids).toEqual([
      'audio.muted',
      'audio.musicMuted',
      'bots.playWithMe',
      'net.shareLocation',
    ])
  })
})

describe('#1353 Settings pill selector, Phone Home, unified pillbox inputs, and subtle switches', () => {
  it('removes the 6 white dashes beneath Settings quality and matches 44 px pill geometry', () => {
    const panelTs = readFileSync('src/ui/PerformancePanel.ts', 'utf8')
    const panelCss = readFileSync('src/ui/performance-panel.css', 'utf8')
    expect(panelTs).not.toContain('performance-level-meter')
    expect(panelTs).not.toContain('performance-level-seg')
    expect(panelCss).not.toContain('performance-level-meter')
    expect(panelCss).not.toContain('performance-level-seg')
    expect(panelCss).toMatch(/\.performance-card\s+\.wi-level\s*\{[^}]*height:\s*var\(--wi-hit,\s*44px\)/)
    expect(panelCss).toMatch(/\.performance-card\s+\.wi-level\s*\{[^}]*border-radius:\s*999px/)
  })

  it('makes Phone Home shorter, borderless around a larger UFO icon, with tactile press pulse', () => {
    const haloCss = readFileSync('src/ui/theme-halo.css', 'utf8')
    const inspectorTs = readFileSync('src/ui/inspector/Inspector.ts', 'utf8')
    expect(haloCss).toMatch(/wi-phone-home:not\(\[hidden\]\)\s*\{[^}]*height:\s*42px/)
    expect(haloCss).toMatch(/\.wi-phone-home-emblem\s*\{[^}]*border:\s*0;[^}]*background:\s*none/)
    expect(haloCss).toMatch(/\.wi-phone-home-icon\s*\{[^}]*width:\s*28px;[^}]*height:\s*24px/)
    expect(haloCss).toContain('@keyframes wi-ph-press')
    expect(inspectorTs).toContain("'is-pressing'")
  })

  it('uses unified pillbox text fields across panels and integrates Name dice with a vertical divider', () => {
    const meCss = readFileSync('src/ui/inspector/me-card.css', 'utf8')
    expect(meCss).toMatch(/\.wi-pill-field\s*\{[^}]*height:\s*44px;[^}]*border-radius:\s*999px/)
    expect(meCss).toMatch(/\.wi-pill-field\s*>\s*\.wi-pill-label\s*\{[^}]*11\.5px/)
    expect(meCss).toMatch(/\.wi-person-name\s*>\s*button\.wi-name-roll\s*\{[^}]*border-left:\s*1px solid/)
    for (const file of [
      'src/ui/inspector/Inspector.ts',
      'src/ui/LobbySettings.ts',
      'src/ui/ColorPaletteModal.ts',
      'src/ui/report/sheetHtml.ts',
      'src/ui/players/PlayerPanel.ts',
      'src/ui/creatorKeyRow.ts',
      'src/ui/Shell.ts',
    ]) {
      expect(readFileSync(file, 'utf8')).toContain('wi-pill-field')
    }
  })

  it('tones down toggle switch ON-state bloom for subtle frosted contrast', () => {
    const haloCss = readFileSync('src/ui/theme-halo.css', 'utf8')
    const switchCss = readFileSync('src/ui/inspector/switch.css', 'utf8')
    expect(haloCss).toMatch(/--s3-on-glow:\s*0 0 0 transparent/)
    expect(switchCss).not.toContain('0 0 10px rgb(255 255 255')
    expect(switchCss).toMatch(/\.wi-row\.is-switch\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+var\(--wi-hit,\s*44px\)/)
  })
})

describe('#1353 Holodeck default Glass Style and lobby hover/press parity', () => {
  it('defaults Glass Style to Holodeck with option order Holodeck | Liquid | Flat and zero shader overhead', () => {
    expect(glassStyle.def.default).toBe(GLASS_HOLODECK)
    expect(glassStyles.map(s => s.label)).toEqual(['Holodeck', 'Liquid', 'Flat'])
    expect(glassStyles.map(s => s.value)).toEqual([GLASS_HOLODECK, GLASS_LIQUID, GLASS_FLAT])
    expect(glassShaderSelected(true, 5)).toBe(false)
    expect(holodeckBlurEligible(0)).toBe(false)
    expect(holodeckBlurEligible(1)).toBe(false)
    expect(holodeckBlurEligible(2)).toBe(true)
  })

  it('disables Holodeck backdrop-filter blur automatically on low rendering tiers and styles lobby buttons/icons', () => {
    const glassCss = readFileSync('src/ui/glass.css', 'utf8')
    expect(glassCss).toContain('html[data-glass-material="holodeck"]')
    expect(glassCss).toContain('not([data-gfx="0"], [data-gfx="1"], [data-drive-glass="shed"])')
    expect(glassCss).toContain('html[data-glass-material="holodeck"]:is([data-gfx="0"], [data-gfx="1"], [data-drive-glass="shed"])')
    expect(glassCss).toMatch(/html\[data-glass-material="holodeck"\]:is\(\[data-gfx="0"\],\s*\[data-gfx="1"\],\s*\[data-drive-glass="shed"\]\)[\s\S]*--holo-card-filter:\s*none/)

    const lobbyCss = readFileSync('src/ui/lobby-settings.css', 'utf8')
    expect(lobbyCss).toContain('.lobby-quick-controls > button:hover:not(:disabled)')
    expect(lobbyCss).toContain('.lobby-quick-controls > button:active:not(:disabled)')
    expect(lobbyCss).toMatch(/button\.lobby-settings-foot:hover:not\(:disabled\)\s*\{[^}]*background:\s*transparent;[^}]*border:\s*0;[^}]*box-shadow:\s*none/)
    // Neutral Lobby Holodeck vs biome-tinted in-world Holodeck (.is-playing)
    expect(glassCss).toContain('html[data-glass-material="holodeck"] .mira-shell.exploration-ui.is-playing')
    expect(glassCss).toContain('--holo-tint-land: var(--world-land')
    expect(glassCss).toContain('--holo-float-surface')
    // Unclipped rail drop shadow bleed & flush biome modal rim + generous Search Mira spacing
    const haloCss = readFileSync('src/ui/theme-halo.css', 'utf8')
    expect(haloCss).toContain('--wi-shadow-bleed-x:')
    const biomeModalsCss = readFileSync('src/ui/biome-modals.css', 'utf8')
    expect(biomeModalsCss).toMatch(/#lobby-spotlight\[open\][\s\S]*?border:\s*0;/)
    const spotlightCss = readFileSync('src/ui/galaxy/lobby-spotlight.css', 'utf8')
    expect(spotlightCss).toMatch(/#lobby-spotlight\s*>\s*header\s*\{[^}]*gap:\s*20px\s+12px/)
  })

  it('presents Auto resolution as a toggle switch above Frame rate cap and hides the manual slider while Auto is on', () => {
    const perfTs = readFileSync('src/ui/PerformancePanel.ts', 'utf8')
    expect(perfTs).toContain("createSwitch('Auto resolution'")
    expect(perfTs).toContain('this.resManualEl.hidden = autoOn')
    expect(perfTs).not.toContain('wi-res-auto"')
    const resIdx = perfTs.indexOf('class="wi-resolution"')
    const capIdx = perfTs.indexOf('class="wi-framecap"')
    expect(resIdx).toBeGreaterThan(-1)
    expect(capIdx).toBeGreaterThan(resIdx)
  })

  it('wraps adjacent segmented radio groups in a shared outer highlight track with bolder inner active highlight', () => {
    const cardChrome = readFileSync('src/ui/card-chrome.css', 'utf8')
    const perfCss = readFileSync('src/ui/performance-panel.css', 'utf8')
    const haloCss = readFileSync('src/ui/theme-halo.css', 'utf8')
    const glassCss = readFileSync('src/ui/glass.css', 'utf8')
    expect(haloCss).toContain('--seg-track-bg:')
    expect(haloCss).toContain('--seg-active-bg:')
    expect(glassCss).toContain('--seg-track-bg:')
    expect(glassCss).toContain('--seg-active-bg:')
    expect(cardChrome).toMatch(/:is\(\.wi-seg,\s*\.glass-stops\)\s*\{[^}]*border:\s*1px solid var\(--seg-track-border/)
    expect(cardChrome).toMatch(/:is\(\.wi-seg\s*>\s*button,\s*\.glass-stops\s*>\s*button\):is\(\.is-on[^)]*\)\s*\{[^}]*background:\s*var\(--seg-active-bg/)
    expect(perfCss).toMatch(/\.performance-cap-seg\s*\{[^}]*border:\s*1px solid var\(--seg-track-border/)
    expect(perfCss).toMatch(/\.performance-cap-seg\s*>\s*button\.is-on\s*\{[^}]*background:\s*var\(--seg-active-bg/)

    const uiAgents = readFileSync('src/ui/AGENTS.md', 'utf8')
    expect(uiAgents).toMatch(/shared outer highlight track/i)
  })
})
