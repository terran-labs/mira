/**
 * Blocking invariants for #482:
 *   - Omega and Cyber (#450) are selectable together for ALL users when vehicles.newTrucks is enabled; Rey stays admin-only.
 *   - In-game config selectors exclude Tracks (2) for both Omega and Cyber and sanitize saved 2 -> 0.
 *   - Solar Laboratory (?forge=) continues to expose Tracks (2) as selectable and buildable for both Cyber and Omega.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import '../../src/vehicles'
import { isVehicleAvailable, isVehicleSelectable, resolveInitialVehicleKind, setCreatorSession } from '../../src/vehicles/available'
import { resolveVehicleConfig, vehicleConfigs } from '../../src/vehicles/configs'
import { PLAY_VEHICLES, playVehicles, sanitizeVehicleChoice, vehicleConfigFor } from '../../src/ui/VehicleChoice'
import { gameVehicles } from '../../src/dev/vehicleLab/exhibits/gameVehicles'

const prevNewTrucks = params.get('vehicles.newTrucks')?.value ?? 0

afterEach(() => {
  params.set('vehicles.newTrucks', prevNewTrucks)
  setCreatorSession(null)
})

describe('#482: Omega public selectability, in-game Tracks removal, and Solar Lab retention', () => {
  it('offers Cyber beside Omega to non-admins (5 vehicles) while keeping Rey admin-only (6 vehicles)', () => {
    // Truck setting off (vehicles.newTrucks = 0): neither truck is selectable.
    params.set('vehicles.newTrucks', 0)
    setCreatorSession(false)
    expect(playVehicles().map(v => v.id)).toEqual(['buggy-syn3h', 'jet', 'hovercraft'])
    expect(isVehicleSelectable('omega')).toBe(false)
    expect(isVehicleSelectable('cyber')).toBe(false)

    // Truck setting on (vehicles.newTrucks = 1), non-admin: Cyber sits right before Omega (#450); Rey is NOT offered.
    params.set('vehicles.newTrucks', 1)
    setCreatorSession(false)
    expect(isVehicleAvailable('omega')).toBe(true)
    expect(isVehicleSelectable('omega')).toBe(true)
    expect(isVehicleAvailable('cyber')).toBe(true)
    expect(isVehicleSelectable('cyber')).toBe(true)
    expect(isVehicleSelectable('rey')).toBe(false)
    expect(playVehicles().map(v => v.id)).toEqual(['buggy-syn3h', 'jet', 'hovercraft', 'cyber', 'omega'])
    expect(sanitizeVehicleChoice({ vehicleKind: 'omega' }).vehicleKind).toBe('omega')
    expect(sanitizeVehicleChoice({ vehicleKind: 'cyber' }).vehicleKind).toBe('cyber')
    expect(sanitizeVehicleChoice({ vehicleKind: 'rey' }).vehicleKind).toBe('buggy-syn3h')

    // Authenticated admin: all 6 vehicles selectable (adding admin-only Rey) in consistent order.
    setCreatorSession(true)
    expect(isVehicleSelectable('omega')).toBe(true)
    expect(isVehicleSelectable('cyber')).toBe(true)
    expect(isVehicleSelectable('rey')).toBe(true)
    expect(playVehicles().map(v => v.id)).toEqual(['buggy-syn3h', 'jet', 'hovercraft', 'cyber', 'omega', 'rey'])

    // Bots stay strictly on PLAY_VEHICLES.
    expect(PLAY_VEHICLES.map(v => v.id)).toEqual(['buggy-syn3h', 'jet', 'hovercraft'])
  })

  it('lets non-admins open ?vehicle=cyber and restore a saved Cyber like Omega, while blocking ?vehicle=rey', () => {
    params.set('vehicles.newTrucks', 1)
    setCreatorSession(false)
    expect(resolveInitialVehicleKind('cyber', 'omega')).toBe('cyber')
    expect(resolveInitialVehicleKind('cyber', null)).toBe('cyber')
    expect(resolveInitialVehicleKind(null, 'cyber')).toBe('cyber')
    expect(resolveInitialVehicleKind('omega', 'buggy-syn3h')).toBe('omega')
    expect(resolveInitialVehicleKind(null, 'omega')).toBe('omega')
    expect(resolveInitialVehicleKind('rey', 'cyber')).toBe('cyber')
    expect(resolveInitialVehicleKind('rey', null)).toBe('buggy')
    expect(resolveInitialVehicleKind(null, 'rey')).toBe('buggy')

    // Truck setting off: neither a link nor a saved choice reaches Cyber.
    params.set('vehicles.newTrucks', 0)
    expect(resolveInitialVehicleKind('cyber', 'cyber')).toBe('buggy')

    params.set('vehicles.newTrucks', 1)
    setCreatorSession(true)
    expect(resolveInitialVehicleKind('rey', 'buggy-syn3h')).toBe('rey')
  })

  it('excludes Tracks (2) from in-game selectors and sanitizes saved 2 -> 0 while keeping unified Standard/Behemoth/Leviathan', () => {
    expect(vehicleConfigs('omega').map(c => [c.id, c.name])).toEqual([
      [0, 'Standard'],
      [1, 'Behemoth'],
      [3, 'Leviathan'],
    ])
    expect(vehicleConfigs('cyber').map(c => [c.id, c.name])).toEqual([
      [0, 'Standard'],
      [1, 'Behemoth'],
      [3, 'Leviathan'],
    ])

    expect(resolveVehicleConfig('omega', 2)).toBe(0)
    expect(resolveVehicleConfig('cyber', 2)).toBe(0)
    expect(resolveVehicleConfig('omega', 1)).toBe(1)
    expect(resolveVehicleConfig('omega', 3)).toBe(3)
    expect(resolveVehicleConfig('cyber', 1)).toBe(1)
    expect(resolveVehicleConfig('cyber', 3)).toBe(3)

    params.set('vehicles.newTrucks', 1)
    setCreatorSession(true)
    const sanitized = sanitizeVehicleChoice({
      vehicleKind: 'omega',
      vehicleConfigs: { omega: 2, cyber: 2 },
    })
    expect(sanitized.vehicleConfigs).toBeUndefined()
    expect(vehicleConfigFor(sanitized, 'omega')).toBe(0)
    expect(vehicleConfigFor(sanitized, 'cyber')).toBe(0)
  })

  it('keeps Tracks (2) present and selectable in the Solar Laboratory (?forge=) for both Omega and Cyber', async () => {
    expect(resolveVehicleConfig('omega', 2, { includeLabOnly: true })).toBe(2)
    expect(resolveVehicleConfig('cyber', 2, { includeLabOnly: true })).toBe(2)

    const omegaExhibit = gameVehicles.find(e => e.id === 'game-omega')
    const cyberExhibit = gameVehicles.find(e => e.id === 'game-cyber')
    expect(omegaExhibit).toBeDefined()
    expect(cyberExhibit).toBeDefined()

    const omegaDesigns = await omegaExhibit!.designs()
    const cyberDesigns = await cyberExhibit!.designs()
    expect(omegaDesigns.map(d => [d.id, d.name])).toEqual([
      ['game', 'Standard'],
      ['cfg-1', 'Behemoth'],
      ['cfg-2', 'Tracks'],
      ['cfg-3', 'Leviathan'],
    ])
    expect(cyberDesigns.map(d => [d.id, d.name])).toEqual([
      ['game', 'Standard'],
      ['cfg-1', 'Behemoth'],
      ['cfg-2', 'Tracks'],
      ['cfg-3', 'Leviathan'],
    ])
  })
})
