import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const root = resolve(import.meta.dirname, '..', '..')
const readUi = (rel: string) => readFileSync(resolve(root, 'src/ui', rel), 'utf8')

describe('mobile Graphics Settings touch targets (44x44 px on touch, compact on desktop)', () => {
  const motionCss = readUi('inspector/motion.css')
  const resetCss = readUi('reset-control.css')
  const chromeCss = readUi('card-chrome.css')

  it('scopes .wi-level-tools button styling away from .reset-control and reserves the Auto quality reset slot', () => {
    expect(motionCss).toContain('.wi-level-tools button:not(.reset-control)')
    expect(motionCss).not.toMatch(/\.wi-level-tools\s+button\s*\{/)
    expect(motionCss).toContain('.wi-auto.has-reset { padding-right: calc(var(--reset-slot, 24px) + 4px); }')
  })

  it('sizes Reset all to <Level> and Render resolution Auto to >= 44 px on .has-touch and pointer: coarse while keeping desktop compact', () => {
    // Desktop compact defaults stay intact.
    expect(motionCss).toContain('.wi-level-tools button:not(.reset-control) { position: relative; min-height: 30px;')
    expect(motionCss).toContain('.wi-resolution .wi-res-auto { grid-column: 3; grid-row: 2; position: relative; min-height: 28px;')

    // Touch rules for both .has-touch and @media (pointer: coarse).
    expect(motionCss).toContain('.mira-shell.exploration-ui.has-touch .world-inspector .wi-cards .wi-level-tools button:not(.reset-control) { min-height: var(--wi-hit); min-width: var(--wi-hit);')
    expect(motionCss).toContain('.mira-shell.exploration-ui.has-touch .world-inspector .wi-cards .wi-resolution .wi-res-auto { min-height: var(--wi-hit); min-width: var(--wi-hit);')
    expect(motionCss).toMatch(/@media \(pointer: coarse\)\s*\{\s*\.mira-shell\.exploration-ui \.world-inspector \.wi-cards \.wi-level-tools \{[\s\S]*?\.wi-level-tools button:not\(\.reset-control\) \{ min-height: var\(--wi-hit\); min-width: var\(--wi-hit\);/)
    expect(motionCss).toMatch(/@media \(pointer: coarse\)\s*\{\s*\.mira-shell\.exploration-ui \.world-inspector \.wi-cards \.wi-level-tools \{[\s\S]*?\.wi-resolution \.wi-res-auto \{ min-height: var\(--wi-hit\); min-width: var\(--wi-hit\);/)
  })

  it('sizes Copy/Apply JSON buttons and summary reset ("No changes") buttons to >= 44x44 px on .has-touch and pointer: coarse', () => {
    // Desktop stays 30x30 px for JSON icon buttons.
    expect(resetCss).toContain('width: 30px; min-width: 30px; height: 30px; min-height: 30px;')

    // Touch sizing for .has-touch.
    expect(resetCss).toContain('html .mira-shell.has-touch .world-inspector button.panel-action.wi-json-btn.wi-json-btn.wi-json-btn {')
    expect(resetCss).toContain('width: var(--wi-hit, 44px); min-width: var(--wi-hit, 44px); height: var(--wi-hit, 44px); min-height: var(--wi-hit, 44px);')
    expect(resetCss).toContain('html .mira-shell.exploration-ui.has-touch .world-inspector button.panel-action.reset-all.reset-all:not([hidden]) {')
    expect(resetCss).toContain('height: auto; min-height: var(--wi-hit, 44px); min-width: var(--wi-hit, 44px);')

    // Touch sizing for @media (pointer: coarse).
    const coarseBlock = resetCss.slice(resetCss.lastIndexOf('@media (pointer: coarse)'))
    expect(coarseBlock).toContain('button.panel-action.wi-json-btn.wi-json-btn.wi-json-btn {')
    expect(coarseBlock).toContain('width: var(--wi-hit, 44px); min-width: var(--wi-hit, 44px); height: var(--wi-hit, 44px); min-height: var(--wi-hit, 44px);')
    expect(coarseBlock).toContain('button.panel-action.reset-all.reset-all:not([hidden]) {')
    expect(coarseBlock).toContain('min-height: var(--wi-hit, 44px); min-width: var(--wi-hit, 44px);')
  })

  it('sizes inspector card-actions panel-action buttons to >= 44x44 px on touch and pointer: coarse', () => {
    expect(chromeCss).toContain('html .mira-shell.exploration-ui.has-touch .world-inspector .card-actions > button.panel-action:not([hidden]) {')
    expect(chromeCss).toContain('height: auto; min-height: var(--wi-hit, 44px); min-width: var(--wi-hit, 44px);')
    const coarseBlock = chromeCss.slice(chromeCss.lastIndexOf('@media (pointer: coarse)'))
    expect(coarseBlock).toContain('.world-inspector .card-actions > button.panel-action:not([hidden]) {')
    expect(coarseBlock).toContain('min-height: var(--wi-hit, 44px); min-width: var(--wi-hit, 44px);')
  })
})
