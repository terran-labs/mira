/**
 * Landscape phone touch layout invariants (#714):
 * - Single-word touch button labels (WINGS, BRAKE, THRUST, MODE, ZORB) never break mid-word
 *   on compact 56 px landscape/narrow circles.
 * - First-run touch-stick ghost hint steps aside on landscape phones when contextual piloting
 *   hints (.hud-help) occupy the same narrow vertical band above the minimap.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const touchStickCss = readFileSync(resolve(__dirname, '../../src/ui/touch-stick.css'), 'utf8')

describe('landscape phone touch controls & hint clearance (#714)', () => {
  it('forbids mid-word breaking on touch action buttons and compacts 56 px landscape and 360 px compact-phone labels', () => {
    expect(touchStickCss).not.toMatch(/\.touch-controls\s+\.touch-actions\s+button\s*\{[^}]*overflow-wrap:\s*anywhere/)
    expect(touchStickCss).toMatch(/\.touch-controls\s+\.touch-actions\s+button\s*\{[^}]*overflow-wrap:\s*normal/)
    expect(touchStickCss).toMatch(/@media\s*\(max-width:\s*370px\)\s*\{\s*:root\s*\{\s*--thumb-size:\s*56px;\s*--thumb-gap:\s*8px;\s*--thumb-margin:\s*12px;\s*\}\s*\}/)
    expect(touchStickCss).toMatch(/@media\s*\(max-width:\s*370px\),\s*\(max-height:\s*500px\)\s+and\s+\(orientation:\s*landscape\)\s+and\s+\(pointer:\s*coarse\)\s*\{[\s\S]*?\.touch-controls\s+\.touch-actions\s+button:not\(\.is-sub-arrow\)\s*\{[^}]*font-size:\s*10px/)
  })

  it('steps the landscape first-run touch-stick hint aside while piloting .hud-help rows are visible', () => {
    expect(touchStickCss).toMatch(/body:has\(\.mira-shell\.is-playing\.has-touch\s+\.hud-help:not\(\[hidden\]\)\s+\.hh-row:not\(\[data-id="vehicles"\],\s*\.is-learned,\s*\.is-leaving\)\)\s+\.touch-controls\s+\.touch-stick-hint\s*\{[^}]*opacity:\s*0;[^}]*visibility:\s*hidden;/)
  })
})
