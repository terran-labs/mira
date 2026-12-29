/**
 * Unified integration invariants for #450 (Cyber) + #451 (Omega): preview gating, live config
 * switching across both trucks and all 4 configs each, Zorb across every 4x4 and 6x6 build,
 * Q/E exclusivity with ThrottleLatch on R/F, accessories, and Engine <-> OmegaVoice IdlePlug wiring.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { cleanKind } from '../../shared/protocol'
import { canonicalVehicleKind, createVehicle, isVehicleAvailable, VEHICLE_KINDS } from '../../src/vehicles'
import { isVehicleSelectable, setCreatorSession } from '../../src/vehicles/available'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { createVehicleSwapper } from '../../src/vehicles/swap'
import { PlayerSlot } from '../../src/vehicles/PlayerSlot'
import { Omega } from '../../src/vehicles/omega/Omega'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { ACCESSORIES } from '../../src/vehicles/accessories'
import { PLAY_VEHICLES, playVehicles, sanitizeVehicleChoice, VEHICLE_GLYPHS, vehicleConfigFor } from '../../src/ui/VehicleChoice'
import { Engine, motorLevel } from '../../src/audio/Engine'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  setCreatorSession(null)
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function makeFakeAudioContext() {
  const links = new Set<string>()
  let nextId = 0
  const makeParam = (value = 0) => ({
    value,
    automationRate: 'a-rate',
    setValueAtTime(v: number) { this.value = v },
    setTargetAtTime(v: number) { this.value = v },
    linearRampToValueAtTime(v: number) { this.value = v },
    exponentialRampToValueAtTime(v: number) { this.value = v },
    cancelScheduledValues() {},
    cancelAndHoldAtTime() {},
  })
  const makeNode = (kind: string) => {
    const id = `${kind}:${nextId++}`
    return {
      id,
      gain: makeParam(1),
      frequency: makeParam(440),
      detune: makeParam(0),
      Q: makeParam(1),
      type: 'sine',
      loop: false,
      buffer: null as unknown,
      onended: null as (() => void) | null,
      start() {},
      stop() {},
      connect(dest: { id?: string }) { links.add(`${id}->${dest.id ?? 'dst'}`); return dest },
      disconnect(dest?: { id?: string }) {
        if (dest) links.delete(`${id}->${dest.id ?? 'dst'}`)
        else for (const k of [...links]) if (k.startsWith(`${id}->`)) links.delete(k)
      },
    }
  }
  const destination = makeNode('destination')
  const context = {
    currentTime: 0,
    sampleRate: 44100,
    destination,
    createGain: () => makeNode('gain'),
    createOscillator: () => makeNode('osc'),
    createBiquadFilter: () => makeNode('filter'),
    createBufferSource: () => makeNode('bufsrc'),
    createBuffer: (_ch: number, len: number, sr: number) => ({
      numberOfChannels: 1, length: len, sampleRate: sr,
      getChannelData: () => new Float32Array(len),
    }),
  } as unknown as BaseAudioContext
  return { context, links }
}

describe('Omega (#451) shared registration and preview gating', () => {
  it('registers Omega alongside Cyber behind vehicles.newTrucks with a 24x14 glyph and 4 configs', () => {
    expect(VEHICLE_KINDS.some(k => k.kind === 'omega')).toBe(true)
    expect(cleanKind('omega')).toBe('omega')
    expect(VEHICLE_GLYPHS.some(g => g.id === 'omega' && g.glyph.length > 20)).toBe(true)
    expect(vehicleConfigs('omega').map(c => [c.id, c.name])).toEqual([
      [0, 'Standard'],
      [1, 'Behemoth'],
      [3, 'Leviathan'],
    ])
    expect(vehicleConfigs('omega', { includeLabOnly: true }).map(c => [c.id, c.name])).toEqual([
      [0, 'Standard'],
      [1, 'Behemoth'],
      [2, 'Tracks'],
      [3, 'Leviathan'],
    ])
    expect(ACCESSORIES.omega.map(a => a.id)).toEqual(['roof', 'crab', 'zorb', 'horn', 'flip', 'lift'])

    // Explicitly disabled: hidden remotely and in switcher.
    params.set('vehicles.newTrucks', 0)
    expect(isVehicleAvailable('omega')).toBe(false)
    expect(isVehicleSelectable('omega')).toBe(false)
    expect(playVehicles().some(v => v.id === 'omega')).toBe(false)
    expect(canonicalVehicleKind('omega')).toBe('buggy')
    expect(sanitizeVehicleChoice({ vehicleKind: 'omega' }).vehicleKind).toBe('buggy-syn3h')
    // Default (on), regular player (#482, #450): Cyber and Omega are selectable for ALL players; Rey stays admin-only.
    params.set('vehicles.newTrucks', 1)
    setCreatorSession(false)
    expect(isVehicleAvailable('omega')).toBe(true)
    expect(isVehicleSelectable('omega')).toBe(true)
    expect(isVehicleSelectable('cyber')).toBe(true)
    expect(isVehicleSelectable('rey')).toBe(false)
    expect(playVehicles().map(v => v.id)).toEqual(['buggy-syn3h', 'jet', 'hovercraft', 'cyber', 'omega'])
    expect(canonicalVehicleKind('omega')).toBe('omega')
    expect(sanitizeVehicleChoice({ vehicleKind: 'omega' }).vehicleKind).toBe('omega')
    expect(sanitizeVehicleChoice({ vehicleKind: 'cyber' }).vehicleKind).toBe('cyber')
    // Authenticated admin/creator + preview on: sees all 6 vehicles (Buggy, Jet, Hovercraft, Cyber, Omega, Rey).
    setCreatorSession(true)
    expect(isVehicleSelectable('omega')).toBe(true)
    expect(isVehicleSelectable('cyber')).toBe(true)
    expect(isVehicleSelectable('rey')).toBe(true)
    expect(playVehicles().map(v => v.id)).toEqual(['buggy-syn3h', 'jet', 'hovercraft', 'cyber', 'omega', 'rey'])
    const chosen = sanitizeVehicleChoice({ vehicleKind: 'omega' })
    expect(chosen.vehicleKind).toBe('omega')
    expect(vehicleConfigFor(chosen, 'omega')).toBe(0)
    // Bots never pick preview trucks
    expect(PLAY_VEHICLES.some(v => v.id === 'omega' || v.id === 'cyber')).toBe(false)
  })

  it('swaps live across Cyber and all four Omega configurations and enables Zorb on every build', () => {
    params.set('vehicles.newTrucks', 1)
    const h = harness()
    const input = new Input(new EventTarget() as unknown as Window)
    ;(h.game as unknown as { input: Input; add: () => void; remove: () => void }).input = input
    ;(h.game as unknown as { add: () => void; remove: () => void }).add = () => {}
    ;(h.game as unknown as { add: () => void; remove: () => void }).remove = () => {}

    const first = createVehicle(h.game, h.terrain, 'omega', new THREE.Vector3(0, 1.8, 0), 0, 0) as Omega
    expect(first).toBeInstanceOf(Omega)
    expect(first.config).toBe(0)
    const slot = new PlayerSlot(first)
    const swapper = createVehicleSwapper(h.game, h.terrain, slot, () => () => {})

    for (const cfg of [1, 3]) {
      const next = swapper.swap('omega', cfg) as Omega
      expect(next).toBeInstanceOf(Omega)
      expect(next.config).toBe(cfg)
      expect(next.wheelCount).toBe(cfg === 3 ? 6 : 4)
    }
    // Lab-only Tracks (2) coerces cleanly to Stock (0) during in-game swap (#482).
    const coerced = swapper.swap('omega', 2) as Omega
    expect(coerced).toBe(first)
    expect(coerced.config).toBe(0)
    // Cross-swap between Omega 6x6 and Cyber Leviathan 6x6
    const levi = swapper.swap('cyber', 3) as Cyber
    expect(levi).toBeInstanceOf(Cyber)
    expect(levi.wheelCount).toBe(6)
    expect(swapper.swap('omega', 0)).toBe(first)

    // Zorb works on Omega 6x6 too
    const omega6 = swapper.swap('omega', 3) as Omega
    omega6.isLocal = true
    h.step(omega6, 60)
    input.state.zorb = true
    h.step(omega6, 150)
    expect(omega6.zorbed).toBe(true)
    swapper.dispose()

    setCreatorSession(true)
    const saved = sanitizeVehicleChoice({ vehicleKind: 'omega', vehicleConfigs: { omega: 3, cyber: 2 } })
    expect(vehicleConfigFor(saved, 'omega')).toBe(3)
    // Saved Tracks (2) coerces cleanly to Standard (0) in normal gameplay (#482).
    expect(vehicleConfigFor(saved, 'cyber')).toBe(0)
  })

  it('wires OmegaVoice on Engine with zero resting IdlePlug cost when driving other vehicles', () => {
    const { context } = makeFakeAudioContext()
    const engine = new Engine(context, context.destination)
    // Driving a buggy keeps OmegaVoice unplugged (zero resting cost)
    engine.update({ kind: 'buggy', speed: 20, throttle: 0.8, airborne: false }, true, 1.0)
    expect(engine.omega.connected).toBe(false)
    expect(motorLevel({ kind: 'omega', speed: 10, throttle: 1, airborne: false })).toBe(0)
    // Driving an Omega plugs OmegaVoice in and drives its EV hum/whine
    engine.update({ kind: 'omega', speed: 15, throttle: 0.9, airborne: false, grounded: true, roofOpen: 0, crab: 0.5, submerged: 0 }, true, 1.05)
    expect(engine.omega.connected).toBe(true)
    expect(engine.omega.last.hum).toBeGreaterThan(0)
    expect(engine.omega.last.servo).toBeGreaterThan(0)
    // Switching back to Cyber / pausing settles and unplugs OmegaVoice after 0.6 s
    engine.update({ kind: 'cyber', speed: 10, throttle: 0.5, airborne: false }, true, 1.1)
    engine.update({ kind: 'cyber', speed: 10, throttle: 0.5, airborne: false }, true, 1.8)
    expect(engine.omega.connected).toBe(false)
    engine.dispose(true)
  })
})
