import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'
import { createNoticeAction } from '../../src/core/noticeAction'
// @ts-expect-error The rule checker is also a standalone Node script.
import { checkActionStyles, checkRules } from '../../tools/check-rules.mjs'

it('keeps player actions out of inline styles, including links and short variable names', () => {
  expect(checkRules()).toEqual([])
  const file = 'src/core/noticeAction.ts'
  const source = readFileSync(file, 'utf8')
  for (const removed of ['display: inline-flex', 'align-items: center', ':hover', '<svg']) {
    expect(checkActionStyles(file, source.replace(removed, '')), removed).not.toEqual([])
  }
  const check = (source: string) => checkActionStyles('src/ui/Example.ts', source)
  for (const tag of ['button', 'a']) {
    const create = "const b = document.createElement('" + tag + "')"
    expect(check(create + '; b.style.cssText = BUTTON_STYLE')).toHaveLength(1)
    expect(check(create + '; const alias = b; alias.style.cssText = css')).toHaveLength(1)
    expect(check(`const html = '<${tag} style="color:red">Go</${tag}>'`)).toHaveLength(1)
  }
  expect(check("const b = document.createElement('div'); b.style.cssText = layout")).toEqual([])
  expect(checkActionStyles('src/ui/Example.css', 'button:hover { transform: translateY(-1px) }')).toHaveLength(1)
})

it('renders both recovery controls with centered icons and stationary feedback before UI CSS loads', () => {
  const styles: HTMLStyleElement[] = []
  const doc = {
    head: { append: (style: HTMLStyleElement) => styles.push(style) },
    getElementById: (id: string) => styles.find(style => style.id === id),
    createElement: (tagName: string) => ({
      tagName, setAttribute() {}, addEventListener() {}, append() {},
    }),
  } as unknown as Document
  for (const element of [
    createNoticeAction(doc, { label: 'Reload', icon: 'reload', run() {} }),
    createNoticeAction(doc, { label: 'Return to the lobby', icon: 'lobby', href: '/' }),
  ]) {
    expect(element.className).toBe('mira-notice-action')
    expect(element.innerHTML).toMatch(/<svg\b[^>]*aria-hidden="true"[^>]*>\s*<(?:path|circle|ellipse)\b/)
  }
  expect(styles).toHaveLength(1)
  const css = styles[0].textContent!.replace(/\/\*[\s\S]*?\*\//g, '')
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  const declarations = (selector: string) => rules.filter(([, list]) => list.split(',').some(s => s.trim() === selector))
    .map(([, , body]) => body).join(' ')
  const base = declarations('.mira-notice-action')
  expect(base).toMatch(/display:\s*inline-flex\b/)
  expect(base).toMatch(/align-items:\s*center\b/)
  for (const state of [':hover', ':focus-visible']) {
    const feedback = declarations('.mira-notice-action' + state)
    expect(feedback).toMatch(/(?:background(?:-color)?|box-shadow):\s*(?!none\b)\S+/)
    expect(feedback).not.toMatch(/(?:transform|translate|top|bottom|margin|padding)\s*:/)
  }
  for (const file of ['main.ts', 'core/diagnostics.ts']) {
    expect(readFileSync('src/' + file, 'utf8')).toContain('createNoticeAction(')
  }
})
