/**
 * On a touch screen the strip at the bottom centre lets touches through to the game, so a steering
 * thumb is never caught by a notice, and gives taps back to its buttons.
 *
 * The bug: on a phone a tap on "Mic on" went through the button, and a player who meant to mute kept
 * sending. Taps were given back only to buttons inside a notice, and that button, like the build
 * notice before it, stands in the strip itself.
 */
import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync(new URL('../../src/ui/touch-stick.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const strip = 'html .mira-shell.exploration-ui.has-touch > .drive-notices '

/** Selectors below the strip whose rule sets pointer-events to `value`. A comma inside :is() does not split one. */
const selectors = (value: string) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, , body]) => new RegExp(`pointer-events:\\s*${value}\\b`).test(body))
  .flatMap(([, list]) => list.split(/,(?![^()]*\))/).map(s => s.trim().replace(/\s+/g, ' ')))
  .filter(s => s.startsWith(strip)).map(s => s.slice(strip.length))

it('gives taps back to every kind of control, inside a notice and standing in the strip itself', () => {
  expect(selectors('none')).toEqual(['> *']) // the reason the rest is needed
  const back = selectors('auto')
  for (const place of ['> ', '> * ']) {
    const controls = back.filter(s => s.startsWith(`${place}:is(`)).flatMap(s => s.slice(place.length + 4, -1).split(',').map(c => c.trim()))
    expect(controls, place).toEqual(expect.arrayContaining(['button', 'a', 'input', 'select', '[role="button"]']))
  }
})
