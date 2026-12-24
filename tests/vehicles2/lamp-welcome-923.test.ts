/**
 * Issue #923: the lamp welcome sweep on Omega and Cyber.
 *
 * What must stay true for a player:
 *  - after the sweep a truck's lamps are exactly what they would have been without it, in day,
 *    night, braking and reversing (a lamp left dim, bright or dark is a visible fault), and a
 *    lit brake lamp is never dimmed or flashed by it: the brake ends the welcome at once;
 *  - the sweep is light only: it adds no mesh and no material and asks for no material rebuild
 *    (a build in view is a hitch, and fails a release);
 *  - with prefers-reduced-motion, or a length of 0, the lamps are simply on.
 * The look of the sweep (its timing and peak) is tuned by eye and is not pinned here.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { initPhysics } from '../../src/core/physics'
import { Omega } from '../../src/vehicles/omega/Omega'
import { Cyber, CYBER_WHEELS } from '../../src/vehicles/cyber/Cyber'
import { CyberSkin } from '../../src/vehicles/cyber/CyberSkin'
import { LampWelcome, lampWelcomeBrightness, lampWelcomeDelay, lampWelcomeSeconds, welcomeLamps } from '../../src/vehicles/effects/lampWelcome'
import { makeBed } from '../vehicles/harness'

beforeAll(initPhysics)
afterEach(() => {
  vi.unstubAllGlobals()
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

const DT = 1 / 60
/** Frames from the arrival letting go to the sweep's end, at the current settings. */
const sweepFrames = (): number => Math.ceil((Number(lampWelcomeDelay.value) + Number(lampWelcomeSeconds.value)) / DT)
type Bed = Awaited<ReturnType<typeof makeBed>>
type Truck = Omega | Cyber
type Lamps = Record<'head' | 'tail' | 'amber', THREE.MeshStandardMaterial>

/** The three lamp materials a truck's lamp code drives. */
function lampsOf(truck: Truck): Lamps {
  if (truck instanceof Omega) {
    const body = truck.craft as unknown as { head: THREE.MeshStandardMaterial; tail: THREE.MeshStandardMaterial }
    return { head: body.head, tail: body.tail, amber: truck.craft.glbMaterial('amber')! }
  }
  const skin = (truck as unknown as { skin: { head: THREE.MeshStandardMaterial; tail: THREE.MeshStandardMaterial; amber: THREE.MeshStandardMaterial } }).skin
  return { head: skin.head, tail: skin.tail, amber: skin.amber }
}

const glow = (lamps: Lamps): number[] => [lamps.head, lamps.tail, lamps.amber].flatMap(m => m.emissive.toArray())

/** Everything drawn for the truck: its meshes, and the materials and geometries they use. */
function drawn(truck: Truck): { meshes: number; materials: number; geometries: number; versions: number } {
  const materials = new Set<THREE.Material>(), geometries = new Set<THREE.BufferGeometry>()
  let meshes = 0
  truck.object.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return
    meshes++
    geometries.add(o.geometry)
    for (const m of Array.isArray(o.material) ? o.material : [o.material]) materials.add(m)
  })
  let versions = 0
  for (const m of materials) versions += m.version
  return { meshes, materials: materials.size, geometries: geometries.size, versions }
}

const TRUCKS: [string, (bed: Bed, x: number) => Truck][] = [
  ['Omega Standard', (b, x) => new Omega(b.game, b.terrain, new THREE.Vector3(x, 1.8, 0), 0, 0)],
  ['Omega Behemoth', (b, x) => new Omega(b.game, b.terrain, new THREE.Vector3(x, 1.8, 0), 0, 1)],
  ['Omega Leviathan', (b, x) => new Omega(b.game, b.terrain, new THREE.Vector3(x, 1.8, 0), 0, 3)],
  ['Cyber', (b, x) => new Cyber(b.game, b.terrain, new THREE.Vector3(x, 1.8, 0), 0, () => new CyberSkin(CYBER_WHEELS), 0)],
]

/** Night level, and the driver's input, for each lamp state the issue names. */
const STATES: [string, number, { y: number; brakes: boolean }][] = [
  ['day', 0, { y: 0, brakes: false }],
  ['night', 1, { y: 0, brakes: false }],
  ['braking by day', 0, { y: 0, brakes: true }],
  ['braking at night', 1, { y: 0, brakes: true }],
  ['reversing at night', 1, { y: -1, brakes: false }],
]

describe('lamp welcome sweep (#923)', () => {
  for (const [name, build] of TRUCKS) {
    it(`${name}: lamps end in their normal state, and the sweep is light only`, async () => {
      for (const [state, night, input] of STATES) {
        const bed = await makeBed()
        bed.game.scene.userData.headlightLevel = night
        // Two of the same truck with the same input: one is welcomed, one is not.
        const swept = bed.add(build(bed, 0)), plain = bed.add(build(bed, 30))
        // A driven truck reads the game's input each step, so the state is set there.
        const drive = bed.game.input.state
        drive.y = input.y; drive.brakes = input.brakes
        const frame = () => { bed.run(DT); swept.update(DT, 1); plain.update(DT, 1) }
        // Headless, the Omega makes its marker lamp material on first request: ask before the first write.
        lampsOf(swept); lampsOf(plain)
        frame()
        const normal = glow(lampsOf(plain))
        expect(glow(lampsOf(swept)), `${state}: the same before the sweep`).toEqual(normal)
        const before = drawn(swept)

        // Armed for an arrival: dark. Then the sweep from the moment the arrival lets go.
        let release!: () => void
        welcomeLamps(swept, new Promise<void>(resolve => { release = resolve }))
        expect(swept.lampWelcome.active, `${state}: armed`).toBe(true)
        frame()
        if (input.brakes) {
          // The brake lamp always reads true: a held brake ends the welcome and the lamps are normal.
          expect(swept.lampWelcome.active, `${state}: the brake ends it`).toBe(false)
          expect(glow(lampsOf(swept)), `${state}: normal under the brake`).toEqual(glow(lampsOf(plain)))
        } else {
          const dark = lampsOf(swept)
          expect(dark.head.emissive.toArray(), `${state}: dark while arriving`).toEqual([0, 0, 0])
          expect(dark.tail.emissive.toArray(), `${state}: dark while arriving`).toEqual([0, 0, 0])
        }
        release()
        await Promise.resolve()
        let lit = false
        const frames = sweepFrames() + 4
        for (let i = 0; i < frames; i++) {
          frame()
          const now = glow(lampsOf(swept))
          expect(now.every(Number.isFinite), `${state}: finite at frame ${i}`).toBe(true)
          if (swept.lampWelcome.active && now.some(v => v > 0)) lit = true
          if (input.brakes) expect(now, `${state}: normal under the brake at frame ${i}`).toEqual(glow(lampsOf(plain)))
          expect(drawn(swept), `${state}: nothing added or rebuilt at frame ${i}`).toEqual(before)
        }
        expect(lit, `${state}: the sweep plays unless the brake is held`).toBe(!input.brakes)
        expect(swept.lampWelcome.active, `${state}: over`).toBe(false)
        expect(glow(lampsOf(swept)), `${state}: the normal state after the sweep`).toEqual(glow(lampsOf(plain)))

        // A change after the sweep still reaches the lamps: nothing is left latched.
        drive.brakes = !input.brakes
        frame()
        expect(swept.input.brakes, `${state}: the brake reached the truck`).toBe(!input.brakes)
        expect(glow(lampsOf(swept)), `${state}: follows the brake afterwards`).toEqual(glow(lampsOf(plain)))
        swept.dispose(); plain.dispose()
      }
    })
  }

  it('with reduced motion the lamps are simply on', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    const bed = await makeBed()
    bed.game.scene.userData.headlightLevel = 1
    const swept = bed.add(TRUCKS[0][1](bed, 0)), plain = bed.add(TRUCKS[0][1](bed, 30))
    const frame = () => { bed.run(DT); swept.update(DT, 1); plain.update(DT, 1) }
    lampsOf(swept); lampsOf(plain)
    frame()
    welcomeLamps(swept, Promise.resolve())
    expect(swept.lampWelcome.active).toBe(false)
    for (let i = 0; i < 5; i++) {
      await Promise.resolve()
      frame()
      expect(swept.lampWelcome.active).toBe(false)
      expect(glow(lampsOf(swept))).toEqual(glow(lampsOf(plain)))
    }
    swept.dispose(); plain.dispose()
  })

  it('a length of 0 turns it off, and a vehicle without lamps to sweep is left alone', () => {
    lampWelcomeSeconds.value = 0
    const welcome = new LampWelcome()
    welcome.start(welcome.arm())
    expect(welcome.active).toBe(false)
    expect([welcome.front, welcome.marker, welcome.rear]).toEqual([1, 1, 1])
    expect(() => welcomeLamps({}, Promise.resolve())).not.toThrow()
  })

  it('never leaves lamps dark: a late report from an earlier arrival, a switch away, or an arrival that never reports', async () => {
    const vehicle = { lampWelcome: new LampWelcome() }
    const welcome = vehicle.lampWelcome
    // The first arrival is replaced by a second; its late report must not start the second's sweep.
    let first!: () => void, second!: () => void
    welcomeLamps(vehicle, new Promise<void>(resolve => { first = resolve }))
    welcomeLamps(vehicle, new Promise<void>(resolve => { second = resolve }))
    first()
    await Promise.resolve()
    welcome.step(DT)
    expect(welcome.front, 'still dark, waiting for the second arrival').toBe(0)
    second()
    await Promise.resolve()
    for (let i = 0; i < sweepFrames() + 2; i++) welcome.step(DT)
    expect(welcome.active).toBe(false)
    expect([welcome.front, welcome.marker, welcome.rear]).toEqual([1, 1, 1])

    // The player switched away before the arrival ended: no sweep, lamps normal.
    welcomeLamps(vehicle, Promise.resolve(), () => false)
    await Promise.resolve()
    expect(welcome.active).toBe(false)
    expect(welcome.step(DT), 'one plain write after a cancel').toBe(true)
    expect(welcome.step(DT)).toBe(false)

    // An arrival that never reports: the lamps come back by themselves.
    welcomeLamps(vehicle, new Promise<void>(() => {}))
    for (let i = 0; i < 20 / DT && welcome.active; i++) welcome.step(DT)
    expect(welcome.active).toBe(false)
    expect([welcome.front, welcome.marker, welcome.rear]).toEqual([1, 1, 1])
  })

  it('stays finite and ends normal across the whole range of its settings', () => {
    for (const seconds of [lampWelcomeSeconds.def.min!, 0.05, lampWelcomeSeconds.def.max!]) {
      for (const peak of [lampWelcomeBrightness.def.min!, lampWelcomeBrightness.def.max!]) {
        lampWelcomeSeconds.value = seconds
        lampWelcomeBrightness.value = peak
        const welcome = new LampWelcome()
        welcome.start()
        for (let i = 0; i < sweepFrames() + 2; i++) {
          welcome.step(DT)
          for (const gain of [welcome.front, welcome.marker, welcome.rear]) {
            expect(gain).toBeGreaterThanOrEqual(0)
            expect(gain).toBeLessThanOrEqual(peak + 1e-9)
          }
        }
        expect(welcome.active).toBe(false)
        expect([welcome.front, welcome.marker, welcome.rear]).toEqual([1, 1, 1])
      }
    }
  })
})
