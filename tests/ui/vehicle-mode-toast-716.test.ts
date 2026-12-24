/**
 * Blocking invariants for #716 / #758 UI audit:
 * 1. Hovercraft Sub/Hover toggle shows accurate "Sub mode" / "Hover mode" toast copy instead of
 *    "Wings deployed" / "Wings folded"; Buggy keeps glider wings copy; Jet avoids duplicate wings
 *    toasts alongside its dedicated Hover mode / Flight mode toast; Rey uses hoverboard copy.
 * 2. Modal dialog headers align their .card-close X glyph cleanly with the content right edge.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { vehicleModeToast } from '../../src/ui/Shell'

describe('vehicleModeToast copy (#716)', () => {
  it('uses Sub mode / Hover mode for Hovercraft instead of Wings deployed / Wings folded', () => {
    expect(vehicleModeToast('hovercraft', true)).toEqual({ message: 'Sub mode', key: 'sub-mode' })
    expect(vehicleModeToast('hovercraft', false)).toEqual({ message: 'Hover mode', key: 'sub-mode' })
  })

  it('keeps glider wings copy for Buggy, suppresses duplicate wings toast for Jet, and labels Rey hoverboard', () => {
    expect(vehicleModeToast('buggy', true)).toEqual({ message: 'Wings deployed', key: 'wings' })
    expect(vehicleModeToast('buggy', false)).toEqual({ message: 'Wings folded', key: 'wings' })
    expect(vehicleModeToast('jet', true)).toBeNull()
    expect(vehicleModeToast('jet', false)).toBeNull()
    expect(vehicleModeToast('rey', true)).toEqual({ message: 'Hoverboard', key: 'hoverboard' })
    expect(vehicleModeToast('rey', false)).toEqual({ message: 'On foot', key: 'hoverboard' })
  })

  it('aligns dialog.modal-card close X glyph with the content right edge (#758)', () => {
    const css = readFileSync(new URL('../../src/ui/card-chrome.css', import.meta.url), 'utf8')
    expect(css).toContain('html .mira-shell.exploration-ui dialog.modal-card > header .card-close { margin: -10px -12px -10px 0; }')
  })
})
