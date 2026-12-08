import { describe, expect, it } from 'vitest'
import { cleanKind, cleanVehicleConfig } from '../../shared/protocol'
import { registerVehicleConfigs, resolveVehicleConfig, vehicleConfigs } from '../../src/vehicles/configs'
import { announcedKind, needsRebuild } from '../../src/net/kinds'

describe('vehicle kinds across releases', () => {
  it('does not rebuild the copy of an older client that announces the retired buggy', () => {
    // The copy built for 'buggy-classic' is the Mira buggy and calls itself 'buggy'.
    expect(needsRebuild('buggy', 'buggy-classic')).toBe(false)
    // Nor between the two names of the Mira buggy.
    expect(needsRebuild('buggy', 'buggy-syn3h')).toBe(false)
    expect(needsRebuild('buggy-syn3h', 'buggy')).toBe(false)
  })

  it('still rebuilds when the vehicle really changes, in either direction', () => {
    expect(needsRebuild('buggy', 'jet')).toBe(true)
    expect(needsRebuild('jet', 'buggy-classic')).toBe(true)
    expect(needsRebuild('hovercraft', 'tank')).toBe(true)
    expect(needsRebuild('tank', 'tank')).toBe(false)
  })

  it('rebuilds for another configuration of the same kind, and never for a number this build does not offer', () => {
    // Bug this catches: a remote truck that stays in its old build, or one rebuilt on every
    // colour change because a newer client announces a configuration this build has not got.
    registerVehicleConfigs('hovercraft', [{ id: 0, name: 'Standard' }, { id: 2, name: 'Other' }])
    expect(needsRebuild('hovercraft', 'hovercraft', 0, 2)).toBe(true)
    expect(needsRebuild('hovercraft', 'hovercraft', 2, 0)).toBe(true)
    expect(needsRebuild('hovercraft', 'hovercraft', 2, 2)).toBe(false)
    expect(needsRebuild('hovercraft', 'hovercraft', 0, 7)).toBe(false)
    expect(resolveVehicleConfig('hovercraft', 7)).toBe(0)
    expect(resolveVehicleConfig('hovercraft', 2)).toBe(2)
    // A kind with one build ignores the number altogether.
    expect(needsRebuild('jet', 'jet', 0, 2)).toBe(false)
    expect(vehicleConfigs('jet')).toEqual([])
    // The registry refuses a list the room could not carry or that has no standard build.
    expect(() => registerVehicleConfigs('jet', [{ id: 1, name: 'No standard' }])).toThrow()
    expect(() => registerVehicleConfigs('jet', [{ id: 0, name: 'A' }, { id: 99, name: 'Too big' }])).toThrow()
    expect(() => registerVehicleConfigs('jet', [{ id: 0, name: 'A' }, { id: 0, name: 'Twice' }])).toThrow()
  })

  it('cleans a configuration number from the wire to a whole number in range, else the standard build', () => {
    expect([0, 1, 15, 16, -1, 1.5, NaN, '2', null, undefined, {}].map(cleanVehicleConfig)).toEqual([0, 1, 15, 0, 0, 0, 0, 0, 0, 0, 0])
  })

  it('leaves a vehicle that does not say its kind alone', () => {
    expect(needsRebuild(undefined, 'jet')).toBe(false)
  })

  it('announces a retired choice as the vehicle actually driven, and others unchanged', () => {
    expect(announcedKind('buggy-classic')).toBe('buggy')
    for (const kind of ['buggy', 'buggy-syn3h', 'jet', 'hovercraft', 'tank']) expect(announcedKind(kind)).toBe(kind)
    expect(announcedKind(undefined)).toBeUndefined()
  })

  it('still accepts the retired name from an older client on the wire', () => {
    expect(cleanKind('buggy-classic')).toBe('buggy-classic')
  })
})
