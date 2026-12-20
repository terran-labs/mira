/**
 * Blocking invariants for #788: Omega portrait Ride camera passive HUD drive meter.
 *
 * Verifies:
 * - Visibility gating strictly requires Omega + Ride camera + non-zorbed + non-materializing
 *   + visible cabin dashboard (respects rideVehicleVisibility fade).
 * - Live drive signal and fade opacity update FocusHud's passive [data-drive] bar in place.
 * - CSS keeps .fh-drive hidden on desktop and landscape phones, showing it only under
 *   portrait touch (.mira-shell.has-touch inside @media (max-width: 700px) and (orientation: portrait)),
 *   leaving handedness and non-Omega HUD layouts untouched.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { FocusHud, omegaRideDriveTelemetry } from '../../src/ui/inspector/FocusHud'
import { rideVisibilityMix } from '../../src/vehicles/effects/rideVisibility'

const read = (rel: string) => readFileSync(new URL('../../src/' + rel, import.meta.url), 'utf8')

function makeDom() {
  const makeNode = (tag = 'DIV') => {
    const attrs = new Map<string, string>()
    const props = new Map<string, string>()
    const node: any = {
      tagName: tag,
      className: '',
      hidden: false,
      textContent: '',
      dataset: {} as Record<string, string>,
      style: {
        setProperty: (k: string, v: string) => props.set(k, v),
        getPropertyValue: (k: string) => props.get(k) ?? '',
      },
      setAttribute: (k: string, v: string) => attrs.set(k, v),
      getAttribute: (k: string) => attrs.get(k) ?? null,
      remove() {},
    }
    return node
  }
  const nodes: Record<string, any> = {
    '[data-t="speed"]': makeNode('SPAN'),
    '[data-t="altitude"]': makeNode('SPAN'),
    '[data-t="speedUnit"]': makeNode('I'),
    '[data-t="heightUnit"]': makeNode('I'),
    '[data-t="world"]': makeNode('SMALL'),
    '[data-t="thrust"]': makeNode('SPAN'),
    '[data-drive]': Object.assign(makeNode('DIV'), { hidden: true }),
    '[data-drive-fill]': makeNode('SPAN'),
    '[data-thrust-hold]': Object.assign(makeNode('SPAN'), { hidden: true }),
    '[data-arc=speed]': makeNode('PATH'),
    '[data-arc=altitude]': makeNode('PATH'),
  }
  const thrustRow = Object.assign(makeNode('SMALL'), { hidden: true })
  const root = Object.assign(makeNode('DIV'), {
    innerHTML: '',
    querySelector: (sel: string) => nodes[sel] ?? null,
    querySelectorAll: (sel: string) => sel === '[data-thrust]' ? [thrustRow] : [],
  })
  const parent = { append() {} } as unknown as HTMLElement
  const origDoc = (globalThis as any).document
  ;(globalThis as any).document = { createElement: () => root }
  return {
    parent,
    nodes,
    restore() { (globalThis as any).document = origDoc },
  }
}

describe('#788 Omega portrait Ride passive HUD drive meter', () => {
  it('gates telemetry strictly to Omega in Ride camera with visible dashboard fade', () => {
    const omega = { kind: 'omega', zorbed: false, driveReadout: 0.64, object: { userData: { materializing: false } } }
    const defaultSolid = rideVisibilityMix(80).solid
    expect(omegaRideDriveTelemetry(omega, true, defaultSolid)).toEqual({ drive: 0.64, opacity: defaultSolid })

    // Clamps out-of-range or non-finite drive values safely.
    expect(omegaRideDriveTelemetry({ ...omega, driveReadout: 1.4 }, true, 1)).toEqual({ drive: 1, opacity: 1 })
    expect(omegaRideDriveTelemetry({ ...omega, driveReadout: -0.2 }, true, 1)).toEqual({ drive: 0, opacity: 1 })
    expect(omegaRideDriveTelemetry({ ...omega, driveReadout: NaN }, true, 1)).toEqual({ drive: 0, opacity: 1 })

    // Hidden outside Ride camera, inside Zorb, during materialization, or for every other vehicle.
    expect(omegaRideDriveTelemetry(omega, false, 1)).toBeNull()
    expect(omegaRideDriveTelemetry({ ...omega, zorbed: true }, true, 1)).toBeNull()
    expect(omegaRideDriveTelemetry({ ...omega, object: { userData: { materializing: true } } }, true, 1)).toBeNull()
    for (const kind of ['buggy', 'jet', 'hovercraft', 'tank', 'cyber']) {
      expect(omegaRideDriveTelemetry({ kind, zorbed: false, driveReadout: 0.8 }, true, 1)).toBeNull()
    }
    expect(omegaRideDriveTelemetry(null, true, 1)).toBeNull()

    // Respects Ride dashboard fade: visible at 50%/80%/100%, hidden once solid fascia fades to 0 (<= 18% / 0%).
    expect(omegaRideDriveTelemetry(omega, true, rideVisibilityMix(50).solid)?.opacity).toBeCloseTo(0.42, 2)
    expect(omegaRideDriveTelemetry(omega, true, rideVisibilityMix(18).solid)).toBeNull()
    expect(omegaRideDriveTelemetry(omega, true, rideVisibilityMix(0).solid)).toBeNull()
  })

  it('updates FocusHud [data-drive] visibility, fill level, and fade opacity in place', () => {
    const dom = makeDom()
    try {
      const hud = new FocusHud(dom.parent)
      const base = { speed: 12, altitude: 4, heading: 0, world: 'Alpine · Test', hour: 12 }

      // Non-Omega / non-Ride keeps the meter hidden.
      hud.update(true, base)
      expect(dom.nodes['[data-drive]'].hidden).toBe(true)

      // Omega in Ride view reveals the bar and writes quantized fill + fade CSS variables.
      hud.update(true, { ...base, drive: 0.68, driveOpacity: 0.74 })
      expect(dom.nodes['[data-drive]'].hidden).toBe(false)
      expect(dom.nodes['[data-drive-fill]'].style.getPropertyValue('--fh-drive-level')).toBe('0.68')
      expect(dom.nodes['[data-drive]'].style.getPropertyValue('--fh-drive-fade')).toBe('0.74')

      // Live propulsion changes and dashboard fade adjustments update immediately.
      hud.update(true, { ...base, drive: 1.0, driveOpacity: 0.42 })
      expect(dom.nodes['[data-drive-fill]'].style.getPropertyValue('--fh-drive-level')).toBe('1.00')
      expect(dom.nodes['[data-drive]'].style.getPropertyValue('--fh-drive-fade')).toBe('0.42')

      // Dashboard faded completely out (0) hides the passive meter cleanly.
      hud.update(true, { ...base, drive: 0.5, driveOpacity: 0 })
      expect(dom.nodes['[data-drive]'].hidden).toBe(true)

      // Switching away from Ride camera or Omega hides the passive meter cleanly.
      hud.update(true, { ...base, drive: 0.5, driveOpacity: 1 })
      expect(dom.nodes['[data-drive]'].hidden).toBe(false)
      hud.update(true, base)
      expect(dom.nodes['[data-drive]'].hidden).toBe(true)
    } finally {
      dom.restore()
    }
  })

  it('keeps desktop and landscape unchanged in CSS while showing passively only on portrait touch', () => {
    const css = read('ui/inspector/focus-readouts.css')
    // Hidden by default (desktop, tablet, landscape phone, non-touch).
    expect(css).toContain('.focus-hud .fh-drive { display: none; }')
    // Shown ONLY inside the portrait phone media query and strictly under .mira-shell.has-touch.
    const portraitIdx = css.indexOf('@media (max-width: 700px) and (orientation: portrait)')
    const showIdx = css.indexOf('.mira-shell.has-touch .focus-hud .fh-drive:not([hidden])')
    expect(portraitIdx).toBeGreaterThan(-1)
    expect(showIdx).toBeGreaterThan(portraitIdx)
    expect(css).toContain('opacity: var(--fh-drive-fade, 1);')
    expect(css).toContain('pointer-events: none;')
    // Handedness mirror stays on .fh-top while .fh-left stays clear at upper-left.
    expect(css).toContain('html[data-touch-hand="left"] .mira-shell.has-touch .focus-hud .fh-top')

    // Omega exposes its live instrumentDrive readout cleanly for Shell telemetry.
    const omegaSrc = read('vehicles/omega/Omega.ts')
    expect(omegaSrc).toContain('get driveReadout(): number { return this.instrumentDrive }')
  })
})
