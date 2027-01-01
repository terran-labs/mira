/**
 * Regression invariants for #1691:
 * Top-center planet name and biome type (.fh-top) hides when the desktop cursor is locked
 * (.is-focus) so the driving/flying sky stays clean, and fades in when unlocked alongside
 * the unlocked HUD chrome (.45s ease), while preserving touch/phone, Daydream, Pause,
 * Live Photo, and Reduce Motion behavior.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { hudReach } from '../../src/ui/sidebarWidth'

interface ParsedRule {
  media: string | null
  selector: string
  body: string
  order: number
}

const readUi = (rel: string) => readFileSync(resolve(process.cwd(), 'src/ui', rel), 'utf8')

function splitSelectors(selList: string): string[] {
  const out: string[] = []
  let depth = 0
  let start = 0
  for (let i = 0; i < selList.length; i++) {
    const ch = selList[i]
    if (ch === '(' || ch === '[') depth++
    else if (ch === ')' || ch === ']') depth = Math.max(0, depth - 1)
    else if (ch === ',' && depth === 0) {
      out.push(selList.slice(start, i).trim())
      start = i + 1
    }
  }
  const tail = selList.slice(start).trim()
  if (tail) out.push(tail)
  return out
}

function parseCss(source: string, startOrder = 0): ParsedRule[] {
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: ParsedRule[] = []
  let order = startOrder
  let i = 0
  const len = clean.length
  while (i < len) {
    while (i < len && /\s/.test(clean[i])) i++
    if (i >= len) break
    if (clean.startsWith('@media', i)) {
      const brace = clean.indexOf('{', i)
      const media = clean.slice(i + 6, brace).trim()
      let depth = 1
      let j = brace + 1
      while (j < len && depth > 0) {
        if (clean[j] === '{') depth++
        else if (clean[j] === '}') depth--
        j++
      }
      const inner = clean.slice(brace + 1, j - 1)
      for (const m of inner.matchAll(/([^{}@]+)\{([^{}]*)\}/g)) {
        for (const sel of splitSelectors(m[1])) out.push({ media, selector: sel, body: m[2], order: order++ })
      }
      i = j
      continue
    }
    if (clean[i] === '@') {
      const brace = clean.indexOf('{', i)
      let depth = 1
      let j = brace + 1
      while (j < len && depth > 0) {
        if (clean[j] === '{') depth++
        else if (clean[j] === '}') depth--
        j++
      }
      i = j
      continue
    }
    const brace = clean.indexOf('{', i)
    if (brace < 0) break
    const close = clean.indexOf('}', brace + 1)
    const selList = clean.slice(i, brace)
    const body = clean.slice(brace + 1, close)
    for (const sel of splitSelectors(selList)) out.push({ media: null, selector: sel, body, order: order++ })
    i = close + 1
  }
  return out
}

function specificity(selector: string): number {
  // :where(...) contributes 0 specificity.
  let s = selector
  while (/:where\([^()]*\)/.test(s)) s = s.replace(/:where\([^()]*\)/g, ' ')
  const bare = s.replace(/:(?:not|is)\(/g, ' (')
  const ids = (bare.match(/#[\w-]+/g) ?? []).length
  const classes = (bare.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g) ?? []).length
  const tags = (bare.replace(/\.[\w-]+|\[[^\]]*\]|::?[\w-]+|#[\w-]+/g, ' ').match(/[a-z][\w-]*/gi) ?? []).length
  return ids * 1e6 + classes * 1e3 + tags
}

interface ShellState {
  playing: boolean
  focus: boolean
  touch: boolean
  inspector: boolean
  daydream: boolean
  narrowPhone?: boolean
  reducedMotion?: boolean
}

function mediaMatches(media: string | null, st: ShellState): boolean {
  if (!media) return true
  if (media.includes('max-width: 700px') && !st.narrowPhone) return false
  if (media.includes('max-height: 500px')) return false
  if (media.includes('prefers-reduced-motion: reduce') && !st.reducedMotion) return false
  return true
}

function shellMatches(shellPart: string, st: ShellState): boolean {
  if (shellPart.includes('.is-focus') && !shellPart.includes(':not(.is-focus)') && !st.focus) return false
  if (shellPart.includes(':not(.is-focus)') && st.focus) return false
  if (shellPart.includes('.is-daydream') && !st.daydream) return false
  if (shellPart.includes('.has-touch') && !shellPart.includes(':not(.has-touch)') && !st.touch) return false
  if (shellPart.includes(':not(.has-touch)') && st.touch) return false
  if (shellPart.includes('.has-inspector') && !shellPart.includes(':not(.has-inspector)') && !st.inspector) return false
  if (shellPart.includes(':is(.is-playing, [data-hud-ready])') && !st.playing) return false
  if (shellPart.includes(':not(.is-playing, [data-hud-ready])') && st.playing) return false
  if (shellPart.includes('[data-hud-ready]') && !shellPart.includes(':is(.is-playing, [data-hud-ready])') && !shellPart.includes(':not(.is-playing, [data-hud-ready])')) return false
  if (shellPart.includes('[data-hud-reveal]')) return false
  if (shellPart.includes('.is-paused') || shellPart.includes('.is-live-photo')) return false
  return true
}

function resolveProp(
  rules: ParsedRule[],
  st: ShellState,
  target: 'focus-hud' | 'fh-top' | 'fh-left' | 'fh-right' | 'svg',
  prop: string,
): string | null {
  let bestSpec = -1
  let bestOrder = -1
  let bestImportant = false
  let value: string | null = null
  const propRe = new RegExp(`(?:^|;)\\s*${prop}\\s*:\\s*([^;]+)`)

  for (const r of rules) {
    if (!mediaMatches(r.media, st)) continue
    const sel = r.selector
    if (sel.includes('data-touch-hand') || sel.includes('data-reticle') || sel.includes('data-touch-aim') || sel.includes('data-drive')) continue
    const idx = sel.indexOf('.focus-hud')
    if (idx < 0) continue
    const shellPart = sel.slice(0, idx)
    const tail = sel.slice(idx + '.focus-hud'.length).trim()
    if (!shellMatches(shellPart, st)) continue

    let matched = false
    if (target === 'focus-hud') {
      matched = tail === ''
    } else if (target === 'fh-top') {
      matched = tail === '.fh-top' || tail === '[data-style="0"]'
    } else if (target === 'fh-left') {
      matched = tail === '.fh-left' || tail === '[data-style="0"]' || tail === '[data-style="0"]:not(.fh-top)'
    } else if (target === 'fh-right') {
      matched = tail === '.fh-right' || tail === '[data-style="0"]' || tail === '[data-style="0"]:not(.fh-top)'
    } else if (target === 'svg') {
      matched = tail === '> svg'
    }
    if (!matched) continue

    const m = r.body.match(propRe)
    if (!m) continue
    const raw = m[1].trim()
    const important = raw.endsWith('!important')
    const cleanVal = raw.replace(/\s*!important\s*$/, '').trim()
    const spec = specificity(sel)
    const wins =
      (important && !bestImportant) ||
      (important === bestImportant && (spec > bestSpec || (spec === bestSpec && r.order >= bestOrder)))
    if (wins) {
      bestImportant = important
      bestSpec = spec
      bestOrder = r.order
      value = cleanVal
    }
  }
  return value
}

describe('planet name (.fh-top) pointer-lock visibility inversion (#1691)', () => {
  const cssFiles = ['inspector/inspector.css', 'exploration.css', 'hud-column.css', 'inspector/focus-readouts.css']
  const rules: ParsedRule[] = []
  let seq = 0
  for (const file of cssFiles) {
    const parsed = parseCss(readUi(file), seq)
    rules.push(...parsed)
    seq += parsed.length + 1
  }

  it('desktop unlocked shows .fh-top with .45s ease cadence while hiding driving instruments', () => {
    const st: ShellState = { playing: true, focus: false, touch: false, inspector: true, daydream: false }
    expect(resolveProp(rules, st, 'focus-hud', 'opacity')).toBe('1')
    expect(resolveProp(rules, st, 'fh-top', 'opacity')).toBe('1')
    expect(resolveProp(rules, st, 'fh-top', 'transition')).toContain('opacity .45s ease')
    expect(resolveProp(rules, st, 'fh-left', 'opacity')).toBe('0')
    expect(resolveProp(rules, st, 'fh-right', 'opacity')).toBe('0')
    expect(resolveProp(rules, st, 'svg', 'opacity')).toBe('0')
  })

  it('desktop pointer-locked hides .fh-top while showing driving instruments', () => {
    const st: ShellState = { playing: true, focus: true, touch: false, inspector: false, daydream: false }
    expect(resolveProp(rules, st, 'focus-hud', 'opacity')).toBe('1')
    expect(resolveProp(rules, st, 'fh-top', 'opacity')).toBe('0')
    expect(resolveProp(rules, st, 'fh-left', 'opacity')).toBe('1')
    expect(resolveProp(rules, st, 'fh-right', 'opacity')).toBe('1')
    expect(resolveProp(rules, st, 'svg', 'opacity')).toBe('1')
  })

  it('touch/phone keeps .fh-top and instruments visible in play and hides both when panels open', () => {
    const tablet: ShellState = { playing: true, focus: false, touch: true, inspector: false, daydream: false }
    expect(resolveProp(rules, tablet, 'focus-hud', 'opacity')).toBe('1')
    expect(resolveProp(rules, tablet, 'fh-top', 'opacity')).toBe('1')
    expect(resolveProp(rules, tablet, 'fh-left', 'opacity')).toBe('1')
    expect(resolveProp(rules, tablet, 'fh-right', 'opacity')).toBe('1')

    const phone: ShellState = { playing: true, focus: false, touch: true, inspector: false, daydream: false, narrowPhone: true }
    expect(resolveProp(rules, phone, 'focus-hud', 'opacity')).toBe('.65')
    expect(resolveProp(rules, phone, 'fh-top', 'opacity')).toBe('1')

    const phonePanels: ShellState = { playing: true, focus: false, touch: true, inspector: true, daydream: false, narrowPhone: true }
    expect(resolveProp(rules, phonePanels, 'focus-hud', 'opacity')).toBe('0')
  })

  it('Daydream hides .fh-top and driving instruments in both unlocked and locked states', () => {
    for (const focus of [false, true]) {
      const st: ShellState = { playing: true, focus, touch: false, inspector: !focus, daydream: true }
      expect(resolveProp(rules, st, 'fh-top', 'opacity')).toBe('0')
      expect(resolveProp(rules, st, 'fh-top', 'visibility')).toBe('hidden')
      expect(resolveProp(rules, st, 'fh-left', 'opacity')).toBe('0')
      expect(resolveProp(rules, st, 'fh-right', 'opacity')).toBe('0')
    }
  })

  it('Pause and Live Photo Camera continue hiding .focus-hud (including .fh-top) and Reduce Motion disables transitions', () => {
    const pauseCss = readUi('pause-screen.css')
    expect(pauseCss).toContain('.mira-shell.is-paused > :not(')
    expect(pauseCss).toContain('.mira-shell.is-live-photo > :not(')
    expect(pauseCss).not.toContain('.focus-hud')

    const reduced: ShellState = { playing: true, focus: false, touch: false, inspector: true, daydream: false, reducedMotion: true }
    expect(resolveProp(rules, reduced, 'fh-top', 'transition')).toBe('none')
  })

  it('hudReach accounts for .fh-top when unlocked and excludes .fh-top when cursor is locked', () => {
    const makeEl = (left: number, right: number, cls: string) => ({
      classList: { contains: (c: string) => c === cls },
      getClientRects: () => [{ left, right }],
      getBoundingClientRect: () => ({ left, right, top: 34, bottom: 50 }),
    })
    const topEl = makeEl(460, 820, 'fh-top') // reaches 180 px from center of 1280 px viewport
    const leftEl = makeEl(360, 440, 'fh-left')

    const makeDoc = (locked: boolean) => ({
      querySelector: (sel: string) => (sel === '.mira-shell.is-focus' ? (locked ? {} : null) : null),
      querySelectorAll: (sel: string) => {
        if (sel.includes('.bottom-stack')) return []
        if (sel === '.focus-hud .fh-top') return [topEl]
        if (sel.includes(':not(.fh-top)')) return [leftEl]
        return []
      },
    }) as unknown as Document

    // Unlocked: top world title extends hudReach to 180 px from center (above default 160 px STACK_HALF).
    expect(hudReach(makeDoc(false), 1280)).toBe(180)
    // Locked: .fh-top is hidden, while .fh-left drives reach.
    expect(hudReach(makeDoc(true), 1280)).toBeGreaterThan(200)
  })
})
