import { describe, expect, it } from 'vitest'
import { DEFAULT_TRIM } from '../../shared/protocol'
import { resetTintFor, sanitizeVehicleChoice, setTintFor, tintFor } from '../../src/ui/VehicleChoice'
import { SIGNATURE_TINTS } from '../../src/vehicles/tints'

describe('saved vehicle choices', () => {
  it('keeps supported models and hexadecimal colours', () => {
    expect(sanitizeVehicleChoice({ vehicleKind: 'buggy-syn3h', bodyColor: '#ab3456', accentColor: '#FFEEAA' })).toEqual({ vehicleKind: 'buggy-syn3h', bodyColor: '#ab3456', accentColor: '#FFEEAA' })
  })
  it('recovers safely from malformed or obsolete preferences', () => {
    expect(sanitizeVehicleChoice({ bodyColor: 'red', accentColor: '<script>' })).toEqual(sanitizeVehicleChoice(null))
  })
  it('applies vehicle signature defaults for Omega and Cyber while isolating per-vehicle overrides from shared colours', () => {
    const choice = sanitizeVehicleChoice({ bodyColor: '#ab3456', accentColor: '#ffeeaa' })
    // Default resolution: Omega and Cyber arrive in their signature pairs; other vehicles wear the shared pair.
    expect(tintFor(choice, 'omega')).toEqual({ body: SIGNATURE_TINTS.omega.body, accent: SIGNATURE_TINTS.omega.accent, trim: DEFAULT_TRIM })
    expect(tintFor(choice, 'cyber')).toEqual({ body: SIGNATURE_TINTS.cyber.body, accent: SIGNATURE_TINTS.cyber.accent, trim: DEFAULT_TRIM })
    expect(tintFor(choice, 'jet')).toEqual({ body: '#ab3456', accent: '#ffeeaa', trim: DEFAULT_TRIM })
    expect(tintFor(choice, 'buggy-syn3h')).toEqual({ body: '#ab3456', accent: '#ffeeaa', trim: DEFAULT_TRIM })

    // Customising Omega saves for Omega alone, leaving Cyber and shared vehicles untouched.
    setTintFor(choice, { body: '#112233', accent: '#445566' }, 'omega')
    expect(tintFor(choice, 'omega')).toEqual({ body: '#112233', accent: '#445566', trim: DEFAULT_TRIM })
    expect(tintFor(choice, 'cyber')).toEqual({ body: SIGNATURE_TINTS.cyber.body, accent: SIGNATURE_TINTS.cyber.accent, trim: DEFAULT_TRIM })
    expect(tintFor(choice, 'jet')).toEqual({ body: '#ab3456', accent: '#ffeeaa', trim: DEFAULT_TRIM })

    // Customising Jet updates shared vehicles without touching Omega or Cyber.
    setTintFor(choice, { body: '#778899', accent: '#aabbcc' }, 'jet')
    expect(tintFor(choice, 'buggy-syn3h')).toEqual({ body: '#778899', accent: '#aabbcc', trim: DEFAULT_TRIM })
    expect(tintFor(choice, 'hovercraft')).toEqual({ body: '#778899', accent: '#aabbcc', trim: DEFAULT_TRIM })
    expect(tintFor(choice, 'omega')).toEqual({ body: '#112233', accent: '#445566', trim: DEFAULT_TRIM })

    // Survives JSON round-trip and recovers cleanly from malformed vehicleTints entries.
    expect(tintFor(sanitizeVehicleChoice(JSON.parse(JSON.stringify(choice))), 'omega')).toEqual({ body: '#112233', accent: '#445566', trim: DEFAULT_TRIM })
    const cleaned = sanitizeVehicleChoice({ vehicleTints: { omega: { body: 'red', accent: 7 }, jet: { body: '#000000', accent: '#000000' } } } as never)
    expect(tintFor(cleaned, 'omega')).toEqual({ body: SIGNATURE_TINTS.omega.body, accent: SIGNATURE_TINTS.omega.accent, trim: DEFAULT_TRIM })
    expect(cleaned.vehicleTints?.jet).toBeUndefined()

    // Resetting a signature vehicle restores its factory signature pair and clears the override.
    expect(resetTintFor(choice, 'omega')).toEqual({ body: SIGNATURE_TINTS.omega.body, accent: SIGNATURE_TINTS.omega.accent, trim: DEFAULT_TRIM })
    expect(choice.vehicleTints).toBeUndefined()
  })
})
