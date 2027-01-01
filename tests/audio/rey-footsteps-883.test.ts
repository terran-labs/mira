/**
 * Rey's footsteps (issue 883).
 *
 * Bugs these catch: a step sound on every frame a boot stays down (a buzz), a sound while he
 * stands still or before a boot has landed, steps that keep sounding while paused or in the
 * lobby, a surface with no voice, and a puddle that sounds like dry ground.
 *
 * How loud and how long a step is are tuned by ear and are not held here.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Quaternion, Vector3 } from 'three'
import { GameAudio } from '../../src/audio'
import { FOOT_VOICES, synthFootstep } from '../../src/audio/Footsteps'
import { ContactLimiter, CrashWatcher, SURFACES } from '../../src/audio/Impacts'
import { ReyFootGait } from '../../src/vehicles/rey/footGait'
import { REY_REST_HEIGHT, reyWalkSpeed } from '../../src/vehicles/rey/params'

vi.mock('../../src/audio/Footsteps', async (original) => ({
  ...await original<typeof import('../../src/audio/Footsteps')>(),
  synthFootstep: vi.fn(() => vi.fn()),
}))

const DT = 1 / 60

/** Walk a gait in a straight line over flat ground for `seconds`; returns footfalls per frame. */
function walk(speed: number, seconds: number, gait = new ReyFootGait()) {
  const root = new Vector3(0, 1, 0), rotation = new Quaternion()
  const perFrame: number[] = []
  for (let t = 0; t < seconds; t += DT) {
    root.z -= speed * DT
    const before = gait.footfalls
    gait.update(DT, speed, root, rotation, undefined, speed, 0)
    perFrame.push(gait.footfalls - before)
  }
  return { gait, perFrame, total: gait.footfalls }
}

describe('the gait counts each boot coming down once', () => {
  it('counts nothing while standing still', () => {
    expect(walk(0, 2).total).toBe(0)
  })

  it.each([1.6, 4, 7])('at %s m/s a boot lands now and then, never on consecutive frames for long', (speed) => {
    const { perFrame, total } = walk(speed, 4)
    expect(total).toBeGreaterThan(2)
    // Two boots: at most two can land in one frame, and most frames have none.
    expect(Math.max(...perFrame)).toBeLessThanOrEqual(2)
    expect(perFrame.filter(n => n > 0).length).toBeLessThan(perFrame.length / 4)
  })

  it('does not count the boots already on the ground when a walk begins', () => {
    const gait = new ReyFootGait()
    walk(0, 0.5, gait)
    const first = walk(2, DT * 2, gait)
    expect(first.total).toBe(0)
  })
})

function fixture() {
  const position = { x: 0, y: 10, z: 0 }, velocity = { x: 3, y: 0, z: 0 }
  const vehicle = {
    kind: 'rey', zorbed: false, object: { position }, footfalls: 0,
    body: { isValid: () => true, translation: () => position, linvel: () => velocity },
    wingsOpen: false, landedThisStep: false, landingImpact: 0, wheelsGrounded: 2,
  }
  const terrain: Record<string, unknown> = { surfaceAt: () => 'snow' }
  const audio = Object.assign(Object.create(GameAudio.prototype), {
    context: { state: 'running', currentTime: 1 }, enabled: true, paused: false,
    local: vehicle, terrain, crashes: new CrashWatcher(), contacts: new ContactLimiter(), scrapes: new Map(),
    cueStops: new Set(), events: new Map(), remote: new Map(), impactSeed: 0,
    output: () => ({ node: {}, dispose: vi.fn() }), cue: vi.fn(),
  }) as any
  return { audio, vehicle, terrain }
}

describe('a slow climb still counts its steps', () => {
  it('counts the boots the uphill handoff plants', () => {
    // A steady slope rising ahead of her (she walks toward -z), steeper than the handoff's 0.25 grade.
    const height = (z: number) => -z * 0.4
    const probe = (x: number, z: number, _y: number, out: { point: Vector3; normal: Vector3 }) => {
      out.point.set(x, height(z), z); out.normal.set(0, 1, 0.4).normalize(); return true
    }
    const gait = new ReyFootGait()
    const speed = reyWalkSpeed.value * 0.5
    const root = new Vector3(0, REY_REST_HEIGHT, 0), rotation = new Quaternion()
    for (let t = 0; t < 8; t += DT) {
      root.z -= speed * DT
      root.y = height(root.z) + REY_REST_HEIGHT
      gait.update(DT, speed, root, rotation, probe, speed, 0)
    }
    // Eight seconds of walking is many steps whichever path plants them; none at all was the fault.
    expect(gait.footfalls).toBeGreaterThan(3)
  })
})

describe('the audio engine plays a step when a boot comes down', () => {
  beforeEach(() => vi.clearAllMocks())

  it('never starts a car horn as Rey and routes a remote chirp through the spatial bus', () => {
    const { audio, vehicle } = fixture()
    audio.onHornDown = vi.fn()
    audio.hornDown()
    expect(audio.onHornDown).not.toHaveBeenCalled()
    const at = vehicle.object.position
    audio.remoteReyHello(at)
    expect(audio.cue).toHaveBeenCalledWith('reyHello', at, undefined, true)
    audio.paused = true
    audio.remoteReyHello(at)
    expect(audio.cue).toHaveBeenCalledTimes(1)
  })

  it('sounds a wave once and never plays back muted greetings or breaths', () => {
    const { vehicle, audio } = fixture()
    const rider = Object.assign(vehicle, { waving: false, jumps: 0, landings: 0, greetings: 0 })
    audio.fixedUpdate()
    rider.waving = true
    audio.fixedUpdate()
    audio.fixedUpdate()
    audio.enabled = false
    rider.greetings++
    rider.jumps++
    audio.fixedUpdate()
    audio.enabled = true
    audio.context.currentTime++
    audio.fixedUpdate()
    expect(audio.cue.mock.calls.map(([cue]: string[]) => cue)).toEqual(['reyHello'])
    rider.jumps++
    audio.fixedUpdate()
    audio.context.currentTime++
    rider.landings++
    audio.fixedUpdate()
    expect(audio.cue.mock.calls.map(([cue]: string[]) => cue)).toEqual(['reyHello', 'reyJump', 'reyLand'])
  })

  it('plays one step per footfall, on the surface underfoot', () => {
    const { audio, vehicle } = fixture()
    audio.fixedUpdate()
    expect(synthFootstep).not.toHaveBeenCalled()
    vehicle.footfalls = 1
    audio.fixedUpdate(); audio.fixedUpdate()
    expect(synthFootstep).toHaveBeenCalledTimes(1)
    expect(vi.mocked(synthFootstep).mock.calls[0][2]).toMatchObject({ surface: 'snow' })
    vehicle.footfalls = 2
    audio.fixedUpdate()
    expect(synthFootstep).toHaveBeenCalledTimes(2)
  })

  it('splashes where water stands over the sole', () => {
    const { audio, vehicle, terrain } = fixture()
    terrain.liquidKindAt = () => 'water'
    terrain.liquidHeightAt = () => 10.2
    audio.fixedUpdate()
    vehicle.footfalls = 1
    audio.fixedUpdate()
    expect(vi.mocked(synthFootstep).mock.calls[0][2]).toMatchObject({ surface: 'water' })
  })

  it('keeps the ground\'s voice for a boot in shallow lava: a splash is water\'s sound', () => {
    const { audio, vehicle, terrain } = fixture()
    terrain.liquidKindAt = () => 'lava'
    terrain.liquidHeightAt = () => 10.2
    audio.fixedUpdate()
    vehicle.footfalls = 1
    audio.fixedUpdate()
    expect(vi.mocked(synthFootstep).mock.calls[0][2]).toMatchObject({ surface: 'snow' })
  })

  it('gives a step its strength from the body when no velocity is handed in, as for another rider', () => {
    const { audio, vehicle } = fixture()
    const velocity = vehicle.body.linvel()
    velocity.x = 7
    audio.footstep(vehicle, vehicle.object.position, -Infinity, null)
    expect(vi.mocked(synthFootstep).mock.calls[0][2].strength).toBeGreaterThan(0.9)
  })

  it('stays quiet while zorbed, paused or in the lobby', () => {
    for (const state of ['zorb', 'paused', 'lobby']) {
      const { audio, vehicle } = fixture()
      audio.fixedUpdate()
      if (state === 'zorb') vehicle.zorbed = true
      if (state === 'paused') audio.paused = true
      if (state === 'lobby') audio.enabled = false
      vehicle.footfalls = 1
      audio.fixedUpdate()
    }
    expect(synthFootstep).not.toHaveBeenCalled()
  })

  it('has a voice for every surface a landing can name, and for water', () => {
    for (const surface of [...SURFACES, 'water'] as const) {
      const voice = FOOT_VOICES[surface]
      expect(voice, surface).toBeDefined()
      for (const value of [...voice.thump, ...voice.grain.slice(1), ...(voice.tail?.slice(1) ?? [])]) {
        expect(Number.isFinite(value as number) && (value as number) > 0, surface).toBe(true)
      }
    }
  })
})
