import { beforeEach, describe, expect, it, vi } from 'vitest'
import { FIXED_DT, initPhysics, RAPIER, TIMBER_GROUPS } from '../../src/core/physics'
import { struckTimber, timberImpact } from '../../src/world/terrain/timber'
import { GameAudio } from '../../src/audio'
import { ContactLimiter, CrashWatcher, ScrapeVoice, synthImpact } from '../../src/audio/Impacts'
import { resetHaptics } from '../../src/audio/haptics'

vi.mock('../../src/audio/Impacts', async (original) => ({
  ...await original<typeof import('../../src/audio/Impacts')>(),
  synthImpact: vi.fn(() => vi.fn()),
  ScrapeVoice: vi.fn(function (this: object) { Object.assign(this, { update: vi.fn(), release: vi.fn(), stop: vi.fn() }) }),
}))

// Exercise event routing without starting a browser's audio device or the score graph.
function fixture() {
  const position = { x: 0, y: 10, z: 0 }, velocity = { x: 20, y: 0, z: 0 }
  const vehicle = {
    kind: 'tank', zorbed: false, object: { position },
    body: { isValid: () => true, translation: () => position, linvel: () => velocity },
    wingsOpen: false, landedThisStep: false, landingImpact: 12, wheelsGrounded: 4, touchingSolid: () => false,
  }
  const audio = Object.assign(Object.create(GameAudio.prototype), {
    context: { state: 'running', currentTime: 1 }, enabled: true, paused: false,
    local: vehicle, terrain: { surfaceAt: () => 'snow' }, crashes: new CrashWatcher(), contacts: new ContactLimiter(), scrapes: new Map(),
    cueStops: new Set(), events: new Map(), remote: new Map(), impactSeed: 0,
    output: () => ({ node: {}, dispose: vi.fn() }), cue: vi.fn(),
  }) as any
  return { audio, vehicle, velocity, position }
}

describe('production crash routing', () => {
  beforeEach(() => vi.clearAllMocks())
  it('uses the local hull for network contact and suppresses a duplicate terrain blow', () => {
    const { audio, velocity } = fixture()
    audio.fixedUpdate()
    audio.impact(15)
    velocity.x = 0
    audio.fixedUpdate()
    expect(synthImpact).toHaveBeenCalledTimes(1)
    expect(vi.mocked(synthImpact).mock.calls[0][2]).toMatchObject({ kind: 'vehicle', hull: 'tank' })
  })
  it('plays one snow landing rather than both a landing and a sudden-stop sound', () => {
    const { audio, vehicle, velocity } = fixture()
    audio.fixedUpdate()
    vehicle.landedThisStep = true; velocity.x = 0
    audio.fixedUpdate(); audio.fixedUpdate()
    expect(synthImpact).toHaveBeenCalledTimes(1)
    expect(vi.mocked(synthImpact).mock.calls[0][2]).toMatchObject({ kind: 'snow', hull: 'tank' })
  })
  it('hears a grounded terrain crash without a landing event', () => {
    const { audio, velocity } = fixture()
    audio.fixedUpdate(); velocity.x = 0; audio.fixedUpdate()
    expect(synthImpact).toHaveBeenCalledTimes(1)
    expect(vi.mocked(synthImpact).mock.calls[0][2].kind).toBe('snow')
  })
  // Bug caught: a hovercraft meeting the shore at 21 m/s, or a car coming down on its roof, in silence.
  it('hears and feels a crash with no wheel down, but not a tow or a hop', () => {
    const vibrate = vi.fn(() => true); vi.stubGlobal('navigator', { vibrate })
    try {
      for (const [touching, after, crash] of [[true, 0, true], [false, 0, false], [true, 40, false]] as const) {
        vi.mocked(synthImpact).mockClear(); vibrate.mockClear(); resetHaptics()
        const { audio, vehicle, velocity } = fixture()
        vehicle.wheelsGrounded = 0; vehicle.touchingSolid = () => touching
        audio.fixedUpdate(); velocity.x = after; audio.fixedUpdate()
        expect(synthImpact).toHaveBeenCalledTimes(crash ? 1 : 0)
        expect(vibrate).toHaveBeenCalledTimes(crash ? 1 : 0)
      }
    } finally { vi.unstubAllGlobals() }
  })
  it('hears and feels an airborne strike before the bumper rests against the wood', async () => {
    await initPhysics()
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    const vibrate = vi.fn(() => true)
    vi.stubGlobal('navigator', { vibrate })
    try {
      resetHaptics()
      const { audio, vehicle } = fixture()
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 3, 0))
      world.createCollider(RAPIER.ColliderDesc.cuboid(1, .5, 1), body)
      world.createCollider(RAPIER.ColliderDesc.cylinder(5, .5).setTranslation(1.9, 3, 0).setCollisionGroups(TIMBER_GROUPS))
      world.step()
      Object.assign(vehicle, { body, wheelsGrounded: 0 })
      body.setLinvel({ x: 30, y: 0, z: 0 }, true)
      audio.fixedUpdate(FIXED_DT)
      timberImpact(world, body, FIXED_DT)
      audio.fixedUpdate(FIXED_DT)
      expect(synthImpact).toHaveBeenCalledTimes(1)
      expect(vibrate).toHaveBeenCalledTimes(1)
      timberImpact(world, body, FIXED_DT)
      expect(struckTimber(body)).toBe(false)
    } finally {
      vi.unstubAllGlobals()
      world.free()
    }
  })
  // Bug caught: ramming another player felt only by someone who has muted the game.
  it('feels a ram into another vehicle once', () => {
    const vibrate = vi.fn(() => true); vi.stubGlobal('navigator', { vibrate }); resetHaptics()
    try {
      const { audio, velocity } = fixture()
      audio.fixedUpdate(); audio.impact(15); velocity.x = 0; audio.fixedUpdate()
      expect(vibrate).toHaveBeenCalledTimes(1)
    } finally { vi.unstubAllGlobals() }
  })
  // Muting stops the audio clock. The first blow then silenced every later one for good (#851).
  it('still feels a crash after a landing with the sound muted', () => {
    const vibrate = vi.fn(() => true); vi.stubGlobal('navigator', { vibrate }); resetHaptics()
    const wall = vi.spyOn(performance, 'now').mockReturnValue(1000)
    try {
      const { audio, vehicle, velocity } = fixture()
      audio.context.state = 'suspended'
      audio.fixedUpdate()
      vehicle.landedThisStep = true; audio.fixedUpdate(); vehicle.landedThisStep = false
      expect(vibrate).toHaveBeenCalledTimes(1)
      for (let step = 0; step < 60; step++) audio.fixedUpdate()
      wall.mockReturnValue(2000); velocity.x = 0; audio.fixedUpdate()
      expect(vibrate).toHaveBeenCalledTimes(2)
    } finally { wall.mockRestore(); vi.unstubAllGlobals() }
  })
  it('stays quiet while zorbed, paused or in the lobby', () => {
    for (const state of ['zorb', 'paused', 'lobby']) {
      const { audio, vehicle, velocity } = fixture()
      audio.fixedUpdate()
      if (state === 'zorb') vehicle.zorbed = true
      if (state === 'paused') audio.paused = true
      if (state === 'lobby') audio.enabled = false
      velocity.x = 0; vehicle.landedThisStep = true
      audio.fixedUpdate(); audio.impact(20)
    }
    expect(synthImpact).not.toHaveBeenCalled()
  })
  it('resets its history when the player vehicle changes', () => {
    const { audio, vehicle, velocity } = fixture()
    audio.fixedUpdate(); velocity.x = 0
    audio.setPlayer(vehicle, audio.terrain); audio.fixedUpdate()
    expect(synthImpact).not.toHaveBeenCalled()
  })
  it('does not treat remote interpolation as a terrain collision', () => {
    const { audio, vehicle, velocity } = fixture()
    audio.local = undefined; audio.remote.set(vehicle, {})
    audio.fixedUpdate(); velocity.x = 0; audio.fixedUpdate()
    expect(synthImpact).not.toHaveBeenCalled()
  })
})

describe('vehicle contacts', () => {
  beforeEach(() => vi.clearAllMocks())
  const other = (velocity: { x: number; y: number; z: number }, kind = 'hovercraft') => {
    const position = { x: 3, y: 10, z: 0 }
    return { kind, zorbed: false, object: { position }, body: { isValid: () => true, translation: () => position, linvel: () => velocity } }
  }
  it('rings both hulls, sized by the closing speed rather than the sliding speed', () => {
    const { audio, velocity } = fixture()
    velocity.x = 8
    audio.vehicleContact(other({ x: 0, y: 0, z: 0 }))
    const head = vi.mocked(synthImpact).mock.calls[0][2]
    expect(head).toMatchObject({ kind: 'vehicle', hull: 'tank', other: 'hovercraft' })
    // The same relative speed, but sliding past rather than closing.
    const glance = fixture(); glance.velocity.x = 0; glance.velocity.z = 8
    glance.audio.vehicleContact(other({ x: 0, y: 0, z: 0 }))
    expect(vi.mocked(synthImpact).mock.calls[1][2].strength).toBeLessThan(head.strength)
  })
  it('stays silent for a touch below the floor and thins a pile-up', () => {
    const { audio, velocity } = fixture()
    velocity.x = 0.2
    audio.vehicleContact(other({ x: 0, y: 0, z: 0 }))
    expect(synthImpact).not.toHaveBeenCalled()
    velocity.x = 10
    const pile = [0, 1, 2, 3, 4, 5, 6, 7].map(() => other({ x: 0, y: 0, z: 0 }))
    for (const v of pile) audio.vehicleContact(v)
    const calls = vi.mocked(synthImpact).mock.calls.map(c => c[2])
    expect(calls.length).toBeLessThan(pile.length)
    expect(calls.at(-1)!.gain).toBeLessThan(1)
  })
  it('scrapes while two vehicles slide together and lets go when the contact ends', () => {
    const { audio, velocity } = fixture()
    velocity.x = 0; velocity.z = 6
    const them = other({ x: 0, y: 0, z: 0 })
    audio.vehicleRub(them); audio.vehicleRub(them)
    expect(ScrapeVoice).toHaveBeenCalledTimes(1)
    const voice = audio.scrapes.get(them).voice
    expect(voice.update).toHaveBeenCalledTimes(2)
    audio.context.currentTime += 0.2
    audio.fixedUpdate()
    expect(voice.release).toHaveBeenCalledOnce()
    expect(audio.scrapes.size).toBe(0)
  })
})
