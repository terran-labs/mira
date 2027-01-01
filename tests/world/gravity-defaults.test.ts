import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Room, type Peer } from '../../server/room'
import { params, worldAtmosphere, worldGravity } from '../../shared/params'
import { PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { canonicalSeed } from '../../shared/publicWorldIdentity'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import type { ResumeSnapshot } from '../../src/core/resume'
import { applyStartWorld } from '../../src/core/startWorld'
import { applyRoomWorld } from '../../src/net/params'
import { planetCardById } from '../../src/world/planetFacts'
import { PLANETS, applyPlanet, encodeWorld } from '../../src/world/planets'

const gravityId = worldGravity.def.id
const noSave = { getItem: () => null }

function session(room: string, seed: number, gravity: number, wasHost = true): Pick<Storage, 'getItem'> {
  const snapshot: ResumeSnapshot = {
    version: 1, savedAt: Date.now(), room, seed, wasHost, world: { [gravityId]: gravity },
    kind: 'buggy', colors: { body: '#123456', accent: '#abcdef' }, p: [0, 10, 0], q: [0, 0, 0, 1],
    v: [0, 0, 0], w: [0, 0, 0], wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10,
  }
  return { getItem: () => JSON.stringify(snapshot) }
}

function join(room: Room, gravity?: number) {
  const messages: ServerMessage[] = []
  const peer: Peer = {
    send(data) { if (typeof data === 'string') messages.push(JSON.parse(data)) },
    close() {},
  }
  room.connect(peer)
  // Speak as the current client, which declares Alpine relief 4 (public Alpine refuses a hello without it).
  room.receive(peer, JSON.stringify({
    type: 'hello', v: PROTOCOL_VERSION, modes: 2, sparseWorld: true, largeWelcome: true, alpineRelief4: true,
    name: 'Explorer', params: gravity === undefined ? {} : { [gravityId]: gravity },
  }))
  const welcome = messages.find(message => message.type === 'welcome')
  if (welcome?.type !== 'welcome') throw new Error('Room did not welcome the test peer')
  return { peer, welcome, messages }
}

let original: ReturnType<typeof params.snapshot>
beforeEach(() => { original = params.snapshot('all') })
afterEach(() => { params.applySnapshot(original) })

describe('gravity at world entry', () => {
  it('agrees across every recipe card, offline world, Rapier step and public room', async () => {
    await initPhysics()
    for (const planet of PLANETS) {
      // A new selection must clear both custom settings from the last drive.
      params.set(gravityId, 1.62)
      params.set(worldAtmosphere.def.id, 0)
      applyStartWorld(new URLSearchParams({ planet: planet.id, seed: '131' }), noSave)
      expect(worldGravity.value, planet.id).toBe(9.81)
      expect(worldAtmosphere.value, planet.id).toBe(1)
      expect(planetCardById(planet.id)?.facts.find(fact => fact.key === 'gravity')?.value, planet.id)
        .toBe('9.81 m/s² · 1.00 g')

      const world = createWorld(worldGravity.value)
      try {
        const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 10, 0))
        world.createCollider(RAPIER.ColliderDesc.ball(0.25), body)
        world.step()
        expect(body.linvel().y, planet.id).toBeCloseTo(-worldGravity.def.default * world.timestep, 5)
      } finally { world.free() }

      const room = new Room('public-' + planet.id)
      const { welcome } = join(room)
      // Even a sparse welcome must replace the old Moon settings.
      params.set(gravityId, 3.72)
      params.set(worldAtmosphere.def.id, 0.32)
      applyRoomWorld(welcome.params)
      expect(worldGravity.value, planet.id).toBe(worldGravity.def.default)
      expect(worldAtmosphere.value, planet.id).toBe(worldAtmosphere.def.default)
    }
  })

  it('preserves a host value on the exact public resume and yields to a server welcome', () => {
    const address = 'public-ares#2'
    const seed = canonicalSeed('ares')
    const query = new URLSearchParams({ room: address })
    expect(applyStartWorld(query, session(address, seed, 3.72)).source).toBe('resume')
    expect(worldGravity.value).toBe(3.72)

    const room = new Room(address)
    join(room, 17.23)
    const { welcome } = join(room, 3.72)
    applyRoomWorld(welcome.params)
    expect(worldGravity.value).toBe(17.23)
  })

  it('keeps guest settings or another room, seed or incarnation out of the new world', () => {
    const address = 'public-alpine#2'
    const seed = canonicalSeed('alpine')
    const query = new URLSearchParams({ room: address })
    applyStartWorld(query, session(address, seed, 7.5, false))
    expect(worldGravity.value).toBe(9.81)
    applyStartWorld(query, session('public-alpine#3', seed, 7.5))
    expect(worldGravity.value).toBe(9.81)
    const host = session(address, seed + 1, 7.5)
    expect(applyStartWorld(query, host).source).toBe('resume')
    expect(worldGravity.value).toBe(7.5)
    const differentWorld = new URLSearchParams({ room: address, planet: 'alpine', seed: String(seed) })
    expect(applyStartWorld(differentWorld, host).saved).toBeNull()
    expect(worldGravity.value).toBe(9.81)

    const oldRoom = 'public-alpine#1025~d3a7594c-474f-42ef-a68a-136e4c73317d'
    const newRoom = 'public-alpine#1025~e3a7594c-474f-42ef-a68a-136e4c73317d'
    const created = { seed: 390, nameSeed: 621 }
    const createdQuery = new URLSearchParams({ room: newRoom })
    applyStartWorld(createdQuery, session(oldRoom, created.seed, 7.5), undefined, created)
    expect(worldGravity.value).toBe(9.81)
    applyStartWorld(createdQuery, session(newRoom, created.seed, 7.5), undefined, created)
    expect(worldGravity.value).toBe(7.5)
  })

  it('keeps explicit world links and ordinary offline resumes intact', () => {
    applyStartWorld(new URLSearchParams({ room: 'private-world' }), session('private-world', 131, 0.91))
    expect(worldGravity.value).toBe(0.91)
    const query = new URLSearchParams({ room: 'private-world', world: 'ice.131~world.gravity=12.34' })
    applyStartWorld(query, session('private-world', 131, 0.91))
    expect(worldGravity.value).toBe(12.34)
    query.set('world', 'moon.131')
    applyStartWorld(query, session('private-world', 131, 0.91))
    expect(worldGravity.value).toBe(worldGravity.def.default)
    expect(worldAtmosphere.value).toBe(worldAtmosphere.def.default)
  })

  it.each([[1.62, 0], [3.72, 0.32], [18.81, 2], [24.79, 3]])('round-trips a Moon link with gravity %s and density %s', (gravity, density) => {
    const world = `moon.131~world.gravity=${gravity},world.atmosphere=${density}`
    applyStartWorld(new URLSearchParams({ world }), noSave)
    expect(worldGravity.value).toBe(gravity)
    expect(worldAtmosphere.value).toBe(density)
    const shared = encodeWorld()
    applyPlanet('desert', 42)
    applyStartWorld(new URLSearchParams({ world: shared }), noSave)
    expect(worldGravity.value).toBe(gravity)
    expect(worldAtmosphere.value).toBe(density)
  })
})

describe('gravity on authoritative room restore and reset', () => {
  it('repairs a legacy Moon room without discarding a stored non-default override', () => {
    const room = new Room('public-moon')
    const snapshot = room.snapshot()
    const generic = { 'terrain.look': 0, 'world.seed': 1, 'world.nameSeed': 0 }
    room.restore({ ...snapshot, params: { ...generic, [gravityId]: 9.81 } })
    expect(room.snapshot().params[gravityId]).toBe(worldGravity.def.default)
    room.restore({ ...snapshot, params: { ...generic, [gravityId]: 17.23 } })
    expect(room.snapshot().params[gravityId]).toBe(17.23)
    room.restore({ ...snapshot, params: { ...snapshot.params, [gravityId]: 9.81 } })
    expect(room.snapshot().params[gravityId]).toBe(9.81)

    const { peer, messages } = join(room)
    room.receive(peer, JSON.stringify({ type: 'param', id: gravityId, value: 17.23 }))
    room.receive(peer, JSON.stringify({ type: 'reset' }))
    expect(messages.find(message => message.type === 'reset')).toMatchObject({ params: { [gravityId]: worldGravity.def.default } })
  })

  it('keeps a created room override on its first sparse welcome after restore', () => {
    const name = 'public-alpine#1025~d3a7594c-474f-42ef-a68a-136e4c73317d'
    const room = new Room(name, { createdWorld: {
      room: name, recipeId: 'alpine', seed: 390, nameSeed: 621, expiresAt: 100_000,
    } })
    room.restore({ ...room.snapshot(), params: { ...room.snapshot().params, [gravityId]: 17.23 } })
    expect(join(room, 3.72).welcome.params[gravityId]).toBe(17.23)
  })
})
