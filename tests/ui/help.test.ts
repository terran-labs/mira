import { afterEach, describe, expect, it, vi } from 'vitest'
import { gearHelp, gearTouchHelp, offeredGearHelp, inlineParts, quickHelp, touchHelp, vehicleHelp } from '../../src/ui/VehicleHelp'
import { params } from '../../shared/params'
import { setCreatorSession } from '../../src/vehicles/available'
import { sanitizeVehicleChoice } from '../../src/ui/VehicleChoice'

afterEach(() => { vi.unstubAllGlobals() })

describe('vehicle controls', () => {
  it('keeps jet and hovercraft choices and describes their different axes', () => {
    for (const vehicleKind of ['jet', 'hovercraft'] as const) expect(sanitizeVehicleChoice({ vehicleKind }).vehicleKind).toBe(vehicleKind)
    expect(vehicleHelp('jet').join(' ')).toContain('Hold E to lift off')
    expect(vehicleHelp('jet').join(' ')).not.toContain('yaw')
    expect(vehicleHelp('hovercraft').join(' ')).not.toContain('wings')
    expect(touchHelp('jet')).toContain('THR')
    expect(vehicleHelp('buggy')).toEqual(vehicleHelp('buggy-syn3h'))
  })

  it('omits cold-gas thruster controls for non-thruster Cyber configs (Behemoth, Tracks, Leviathan)', () => {
    // Standard config 0 retains cold-gas thruster controls
    expect(vehicleHelp('cyber', false, 0).join(' ')).toContain('vertical pop')
    expect(touchHelp('cyber', false, 0)).toContain('THRUST')
    expect(touchHelp('cyber', false, 0)).toContain('ROLL L / ROLL R')
    // Behemoth (1) and Leviathan (3) have no thrusters or air barrel roll
    for (const cfg of [1, 3]) {
      const desktop = vehicleHelp('cyber', false, cfg).join(' ')
      const quick = quickHelp('cyber', false, false, cfg).join(' ')
      const touch = touchHelp('cyber', false, cfg)
      expect(desktop).not.toContain('pop')
      expect(desktop).not.toContain('boost')
      expect(desktop).not.toContain('belly lift')
      expect(desktop).toContain('Z: zorb ball')
      expect(quick).not.toContain('boost')
      expect(quick).not.toContain('air lift')
      expect(touch).not.toContain('THRUST')
      expect(touch).not.toContain('LIFT')
      expect(touch).not.toContain('ROLL L')
      expect(touch).toContain('BRAKE')
    }
    // Tracks (2) advertises Q / E crab walk without cold-gas thrusters
    expect(vehicleHelp('cyber', false, 2).join(' ')).toContain('Q / E: crab walk')
    expect(vehicleHelp('cyber', false, 2).join(' ')).not.toContain('boost')
  })

  it('resolves live player config automatically when config argument is omitted', () => {
    vi.stubGlobal('window', { mira: { player: { kind: 'cyber', config: 3 } } })
    expect(vehicleHelp('cyber').join(' ')).not.toContain('vertical pop')
    expect(touchHelp('cyber')).not.toContain('THRUST')
    expect(quickHelp('cyber').join(' ')).not.toContain('boost')
  })

  it('teaches portal controls only to a player whose gear has them (#1075)', () => {
    const teaches = (lines: readonly string[]) => offeredGearHelp(lines).some(line => line.startsWith('Portals:'))
    setCreatorSession(false)
    try {
      expect([teaches(gearHelp), teaches(gearTouchHelp)]).toEqual([false, false])
      expect(offeredGearHelp(gearHelp)).toHaveLength(gearHelp.length - 1)
      setCreatorSession(true)
      expect([teaches(gearHelp), teaches(gearTouchHelp)]).toEqual([true, true])
      params.set('gear.portalGun', false)
      expect([teaches(gearHelp), teaches(gearTouchHelp)]).toEqual([false, false])
    } finally { params.set('gear.portalGun', true); setCreatorSession(null) }
  })

  it('includes Portal controls in desktop and touch gear help without false inline keycaps', () => {
    const portalDesktop = gearHelp.find(line => line.startsWith('Portals:'))
    const portalTouch = gearTouchHelp.find(line => line.startsWith('Portals:'))
    expect(portalDesktop).toBeDefined()
    expect(portalDesktop).toContain('R: close pair')
    expect(portalTouch).toBeDefined()
    expect(portalTouch).toContain('PORTAL A')
    expect(portalTouch).toContain('PORTAL B')
    // Only L and E should parse as inline keys on the first two segments (no false A/B keycaps)
    const keys = portalDesktop!.split(' · ').slice(0, 2).flatMap(seg => inlineParts(seg).flatMap(p => p.key ? [p.key] : []))
    expect(keys).toEqual(['L', 'E'])
  })
})
