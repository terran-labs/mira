import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

interface ViewportCase {
  name: string
  width: number
  height: number
  touch: boolean
  reducedMotion: boolean
  expectedX: '-50%' | '0'
}

interface ParsedRule {
  media: string | null
  selector: string
  body: string
}

const readUi = (rel: string) => readFileSync(resolve(process.cwd(), 'src/ui', rel), 'utf8')

/** Parse top-level rules and single-level @media blocks, preserving source order. */
function parseCss(source: string): ParsedRule[] {
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, '')
  const out: ParsedRule[] = []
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
        for (const sel of m[1].split(',')) out.push({ media, selector: sel.trim(), body: m[2] })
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
    for (const sel of selList.split(',')) out.push({ media: null, selector: sel.trim(), body })
    i = close + 1
  }
  return out
}

function mediaMatches(media: string | null, vp: ViewportCase): boolean {
  if (!media) return true
  const maxW = media.match(/max-width:\s*(\d+)px/)
  if (maxW && vp.width > Number(maxW[1])) return false
  const minW = media.match(/min-width:\s*(\d+)px/)
  if (minW && vp.width < Number(minW[1])) return false
  const maxH = media.match(/max-height:\s*(\d+)px/)
  if (maxH && vp.height > Number(maxH[1])) return false
  if (media.includes('orientation: portrait') && !(vp.height >= vp.width)) return false
  if (media.includes('orientation: landscape') && !(vp.width > vp.height)) return false
  if (media.includes('pointer: coarse') && !vp.touch) return false
  if (media.includes('prefers-reduced-motion: reduce') && !vp.reducedMotion) return false
  if (media.includes('prefers-reduced-motion: no-preference') && vp.reducedMotion) return false
  return true
}

function selectorMatchesFhTop(selector: string, touch: boolean): boolean {
  if (!/\.fh-top\b/.test(selector)) return false
  if (/\.fh-top\s+small\b/.test(selector)) return false
  if (selector.includes('[data-touch-hand="left"]')) return false
  if (selector.includes('.has-touch') && !touch) return false
  if (selector.includes(':not(.has-touch)') && touch) return false
  return true
}

function selectorSpecificity(selector: string): number {
  const bare = selector.replace(/:(?:not|is|where)\(/g, ' (')
  const ids = (bare.match(/#[\w-]+/g) ?? []).length
  const classes = (bare.match(/\.[\w-]+|\[[^\]]*\]|:(?!:)[\w-]+/g) ?? []).length
  const tags = (bare.replace(/\.[\w-]+|\[[^\]]*\]|::?[\w-]+|#[\w-]+/g, ' ').match(/[a-z][\w-]*/gi) ?? []).length
  return ids * 1e6 + classes * 1e3 + tags
}

function resolveProp(rules: ParsedRule[], vp: ViewportCase, prop: string, matchFn: (sel: string) => boolean): string | null {
  let bestSpec = -1
  let bestOrder = -1
  let value: string | null = null
  const re = new RegExp(`(?:^|;)\\s*${prop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:\\s*([^;]+)`)
  rules.forEach((rule, order) => {
    if (!mediaMatches(rule.media, vp) || !matchFn(rule.selector)) return
    const m = rule.body.match(re)
    if (!m) return
    const spec = selectorSpecificity(rule.selector)
    if (spec > bestSpec || (spec === bestSpec && order >= bestOrder)) {
      bestSpec = spec
      bestOrder = order
      value = m[1].trim()
    }
  })
  return value
}

describe('world name (.fh-top) HUD entrance horizontal alignment (#1592)', () => {
  const layoutRules = [
    ...parseCss(readUi('inspector/inspector.css')),
    ...parseCss(readUi('inspector/focus-readouts.css')),
  ]
  const revealRules = parseCss(readUi('hud-reveal.css'))

  const cases: ViewportCase[] = [
    { name: 'desktop 1280x800 (reduce)', width: 1280, height: 800, touch: false, reducedMotion: true, expectedX: '-50%' },
    { name: 'desktop 1280x800 (motion)', width: 1280, height: 800, touch: false, reducedMotion: false, expectedX: '-50%' },
    { name: 'portrait phone 390x844 touch (reduce)', width: 390, height: 844, touch: true, reducedMotion: true, expectedX: '0' },
    { name: 'portrait phone 390x844 touch (motion)', width: 390, height: 844, touch: true, reducedMotion: false, expectedX: '0' },
    { name: 'landscape phone 880x412 touch (reduce)', width: 880, height: 412, touch: true, reducedMotion: true, expectedX: '-50%' },
    { name: 'landscape phone 880x412 touch (motion)', width: 880, height: 412, touch: true, reducedMotion: false, expectedX: '-50%' },
    { name: 'tablet 1024x768 touch (reduce)', width: 1024, height: 768, touch: true, reducedMotion: true, expectedX: '-50%' },
    { name: 'tablet 1024x768 touch (motion)', width: 1024, height: 768, touch: true, reducedMotion: false, expectedX: '-50%' },
    { name: 'portrait tablet 768x1024 touch (reduce)', width: 768, height: 1024, touch: true, reducedMotion: true, expectedX: '-50%' },
    { name: 'narrow portrait desktop 390x844 non-touch (reduce)', width: 390, height: 844, touch: false, reducedMotion: true, expectedX: '-50%' },
  ]

  it.each(cases)('matches settled horizontal translate and expected vertical travel on $name', (vp) => {
    const settledTranslate = resolveProp(layoutRules, vp, 'translate', sel => selectorMatchesFhTop(sel, vp.touch))
    expect(settledTranslate).not.toBeNull()
    const settledX = settledTranslate === 'none' ? '0' : settledTranslate!.split(/\s+/)[0]
    expect(settledX).toBe(vp.expectedX)

    const revealFrom = resolveProp(revealRules, vp, '--reveal-from', sel => selectorMatchesFhTop(sel, vp.touch))
    expect(revealFrom).not.toBeNull()
    const [fromX, ...fromYParts] = revealFrom!.split(/\s+/)
    const fromY = fromYParts.join(' ')

    // Horizontal starting offset must match the settled translate X so the bar never slides sideways.
    expect(fromX).toBe(settledX)
    // Vertical travel uses --reveal-far (0px under Reduce Motion, 24px otherwise).
    expect(fromY).toBe('calc(-1 * var(--reveal-far))')

    const revealFar = resolveProp(
      revealRules,
      vp,
      '--reveal-far',
      // During the reveal, the shell matches both its base and active rules.
      sel => sel === '.mira-shell' || sel === '.mira-shell[data-hud-reveal]',
    )
    expect(revealFar).toBe(vp.reducedMotion ? '0px' : '24px')
  })
})
