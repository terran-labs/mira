/**
 * Two and three players on one ice slab that tips (issue #1019), each on their own screen, through the
 * real room, the real slabs and the real remote vehicles, with a real way between them.
 *
 * The bugs this catches: on the screen of the player whose game works out the slab, everybody else on it
 * sank 20 cm into the ice as it tipped and hung most of a metre over it as it sprang back, because they
 * are shown late and the slab is not; and that slab losing the weight of a vehicle that only seemed to
 * have left it, so that it leaned otherwise than it should and was struck again as the vehicle "landed".
 */
import RAPIER from '@dimforge/rapier3d-compat'
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { type Peer, Room } from '../../server/room'
import { BIN_FLOE_STATE, PROTOCOL_VERSION, type ServerMessage, type WireState } from '../../shared/protocol'
import { seaFloeDamping, seaFloeGiant, seaFloeMassShare, seaFloePeriod, seaFloeRefMass, seaFloeTipAtRim, seaFloeTipSmall } from '../../shared/seaFloeParams'
import { FIXED_DT } from '../../src/core/physics'
import { FLOE_FOLLOW_FOR, FloeSync, floeAuthority } from '../../src/net/floeSync'
import { RemotePlayer } from '../../src/net/RemotePlayer'
import { netExtrapolate, netMaxDelay, netProxyBlend, netSendRate } from '../../src/net/params'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { Floes } from '../../src/world/terrain/floes/Floes'
import { type FloePlan, floePoseAt } from '../../src/world/terrain/floes/plan'
import { insideFloe } from '../../src/world/terrain/floes/tilt'
import { emptyInputLike } from './helpers'

beforeAll(async () => { await RAPIER.init() })

/** From each player to the room, or back, seconds, and up to how much longer it may take. */
interface Ways { [name: string]: number; jitter: number }
const EVEN: Ways = { A: 0.03, B: 0.03, C: 0.03, jitter: 0 }
/** Players far from each other, on links that waver. */
const FAR: Ways = { A: 0.06, B: 0.05, C: 0.05, jitter: 0.02 }
/** How high the vehicle stands: its wheels' lowest points under its middle. */
const REST = 0.7
const UP = new THREE.Vector3(0, 1, 0)
/** The widest slab, lying still but for the swell and whoever is on it. */
const plan: FloePlan = (() => {
  const f = (v: number) => Float32Array.of(v)
  return { count: 1, size: 2048, sea: 0, homeX: Float64Array.of(0), homeZ: Float64Array.of(0), radius: f(seaFloeGiant.def.default / 2), shape: Uint8Array.of(0),
    amp: f(0), rate: f(0), phaseA: f(0), phaseB: f(0), yaw: f(0), swing: f(0), swingRate: f(0), swingPhase: f(0) }
})()
/** Where over the ice, and how far off it. */
type Spot = { x: number; z: number; up?: number } | null
const pose = { x: 0, z: 0, yaw: 0 }

function vehicle(world: RAPIER.World) {
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setGravityScale(0))
  const wheels = [[-0.8, -1.2], [0.8, -1.2], [-0.8, 1.2], [0.8, 1.2]].map(([x, z]) => ({ x, y: 0.5 - REST, z, radius: 0.5, grounded: true }))
  return { body, mass: 30, input: emptyInputLike(), isLocal: true, id: '', name: '', kind: 'buggy', zorb: { followsRemotePose: false }, movingGround: { on: false, v: { x: 0, y: 0, z: 0 }, w: { x: 0, y: 0, z: 0 } },
    shiftBy() {}, restHeight: () => REST, hullPlanRadius: () => 1.5, liquidAir: () => null, getWaterWheels: () => wheels, teleport() {}, interpolation: { reset() {} } }
}

/** One player's game: `gone` from the room, their place `held` in it, or standing `still` as a paused one does. */
interface Game {
  id: number; name: string; floes: Floes; sync: FloeSync; remotes: Map<number, RemotePlayer>
  here: Spot; gone: boolean; held: boolean; still: boolean
  hear(s: WireState): void
  /** The slab as it lies on this screen over (x, z): the height of its top and the way it faces. */
  top(x: number, z: number): { y: number; n: THREE.Vector3 }
  step(): void
  leave(): void
  /** The connection drops: the room holds the place, and the vehicle stays on every other screen. */
  drop(): void
  /** Metres vehicle `who` stands over the ice on this screen, above or below where it should: null when it is on none. */
  over(who: number): number | null
}

/** A room, its clock, and its players' games: each with its own slab, its own vehicle, and everybody else's as it was told of them. */
function sea(ways = EVEN) {
  let clock = 100
  const post: { at: number; read: () => void }[] = []
  let seed = 7
  const wavers = (): number => (seed = (seed * 16807) % 2147483647) / 2147483647 * ways.jitter, latest = new Map<string, number>()
  /** Along one player's link, one way: nothing on it overtakes anything. */
  const send = (who: string, way: 'up' | 'down', read: () => void): void => {
    const at = Math.max(latest.get(who + way) ?? 0, clock + (ways[who] ?? 0) + wavers())
    latest.set(who + way, at); post.push({ at, read })
  }
  const room = new Room('company', { now: () => clock * 1000 })
  const games: Game[] = []

  function game(name: string, spot: (t: number) => Spot): Game {
    const heard: { onFloe: (b: Uint8Array) => void; json: ServerMessage[] } = { onFloe: () => {}, json: [] }
    const peer: Peer = { send: data => { if (typeof data === 'string') heard.json.push(JSON.parse(data)); else if (data[0] === BIN_FLOE_STATE) { const b = data.slice(); send(name, 'down', () => heard.onFloe(b)) } }, close() {} }
    room.connect(peer)
    room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, name }))
    const id = (heard.json.find(m => m.type === 'welcome') as Extract<ServerMessage, { type: 'welcome' }>).id
    const world = new RAPIER.World({ x: 0, y: 0, z: 0 }), own = vehicle(world), remotes = new Map<number, RemotePlayer>()
    world.timestep = FIXED_DT
    const floes = new Floes(new THREE.Scene(), {
      plan: () => plan, revision: () => 1, roomTime: () => clock, view: out => out.set(0, 30, 0),
      tuning: () => ({ tipGiant: seaFloeTipAtRim.value, tipSmall: seaFloeTipSmall.value, refMass: seaFloeRefMass.value, period: seaFloePeriod.value, damping: seaFloeDamping.value, giantRadius: seaFloeGiant.value / 2, gravity: 9.81, massShare: seaFloeMassShare.value }),
      riders: () => [{ vehicle: own as unknown as Vehicle, simulated: true }, ...[...remotes.values()].map(r => ({ vehicle: r.vehicle, simulated: false }))],
    }, world)
    const sync = new FloeSync({ now: () => clock, me: () => id, relayed: () => true, send: bytes => { const b = bytes.slice(); send(name, 'up', () => room.receive(peer, b)) }, delayOf: who => remotes.get(who)?.delay ?? 0.1, ageOf: who => remotes.get(who)?.buffer.ping ?? 0.05 })
    heard.onFloe = b => sync.receive(b)
    floes.authority = floeAuthority(() => sync)
    const me: Game & { was: { p: THREE.Vector3; q: THREE.Quaternion } | null; lastSent: number; arrived: boolean } = {
      id, name, floes, sync, remotes, here: null, was: null, lastSent: -1, gone: false, held: false, still: false, arrived: false,
      hear(s: WireState): void {
        if (me.gone) return
        let r = remotes.get(s.id)
        if (!r) {
          remotes.set(s.id, r = new RemotePlayer({ id: s.id, name: '', slot: 1, score: 0, kind: 'buggy', colors: ['#ffffff', '#000000'] }, vehicle(world) as never))
          r.wrapSize = plan.size
          r.iceSeat = (who, pose, rest, t, last) => floes.seatOf?.(who, pose, rest, t, last) ?? null
          r.iceShown = (seat, pose, carried) => floes.poseShown(seat, pose, carried)
        }
        r.push(s, clock, netSendRate.value)
      },
      top(x: number, z: number): { y: number; n: THREE.Vector3 } {
        // Toward the middle, so that a spot at the rim has ice on the other side of the step too.
        const y = floes.topAt(x, z), a = x > 0 ? -1 : 1, b = z > 0 ? -1 : 1
        return { y, n: new THREE.Vector3((y - floes.topAt(x + a, z)) * a, 1, (y - floes.topAt(x, z + b)) * b).normalize() }
      },
      step(): void {
        for (const [who, r] of remotes) {
          r.delay = r.buffer.delay(FIXED_DT, 0, netMaxDelay.value)
          if (games.some(g => g.id === who && g.gone && !g.held)) { remotes.delete(who); world.removeRigidBody(r.vehicle.body); continue }
          r.steer(clock - r.delay, netExtrapolate.value, own.body.translation(), 1e6, netProxyBlend.value)
        }
        floes.fixedUpdate(FIXED_DT)
        world.step()
        // Our own vehicle stands on the slab as we have it, at the spot it has driven to; or it is in the sea past the rim.
        const off = !me.here
        me.here = spot(clock)
        if (off && me.here) me.arrived = true
        if (me.here && floes.topAt(me.here.x, me.here.z) === -Infinity) me.here = null
        const at: NonNullable<Spot> = me.here ?? { x: -46, z: 0 }, { y, n } = me.here ? me.top(at.x, at.z) : { y: -1.5, n: UP }
        const q = new THREE.Quaternion().setFromUnitVectors(UP, n), p = new THREE.Vector3(at.x, y, at.z).addScaledVector(n, REST + (at.up ?? 0))
        const v = me.was && !off ? p.clone().sub(me.was.p).divideScalar(FIXED_DT) : new THREE.Vector3()
        own.body.setTranslation(p, true); own.body.setRotation(q, true); own.body.setLinvel(v, true)
        me.was = { p, q }
        if (clock - me.lastSent < 1 / netSendRate.value - 1e-6) return
        me.lastSent = clock
        const s: WireState = { id, t: clock, p: p.toArray() as [number, number, number], q: q.toArray() as [number, number, number, number], v: v.toArray() as [number, number, number], w: [0, 0, 0], input: emptyInputLike(), ...(me.arrived ? { teleported: true } : {}) }
        me.arrived = false
        for (const g of games) if (g !== me && !g.gone) send(name, 'up', () => send(g.name, 'down', () => g.hear(structuredClone(s))))
      },
      leave(): void { me.gone = true; room.receive(peer, JSON.stringify({ type: 'leave' })) },
      drop(): void { me.gone = me.held = true; room.disconnect(peer) },
      over(who: number): number | null {
        const r = remotes.get(who)
        if (!r) return null
        const p = r.vehicle.body.translation(), { y, n } = me.top(p.x, p.z)
        // Off it, or with a wheel over the rim.
        if (insideFloe(plan, 0, floePoseAt(plan, 0, clock, pose), p.x, p.z) < 1.5) return null
        return (p.y - y) * n.y - REST
      },
    }
    games.push(me)
    return me
  }
  const run = (seconds: number, each?: () => void): void => {
    for (let k = 0; k < Math.round(seconds / FIXED_DT); k++) {
      clock += FIXED_DT
      for (let i = 0; i < post.length;) { if (post[i].at <= clock + 1e-9) post.splice(i, 1)[0].read(); else i++ }
      for (const g of games) if (!g.gone && !g.still) g.step()
      each?.()
    }
  }
  return { game, games, run, now: () => clock - 100 }
}

const lean = (g: Game): number => Math.atan(Math.hypot(g.floes.state[1], g.floes.state[2])) * 180 / Math.PI
/** How a slab moved on one screen: the largest change of its slope in a step, and the longest it stood still, seconds. */
function moves(g: Game) {
  let x = Number.NaN, z = Number.NaN, still = 0
  const m = { most: 0, stood: 0, look(): void {
    const by = Math.hypot(g.floes.state[1] - x, g.floes.state[2] - z) * 180 / Math.PI
    x = g.floes.state[1]; z = g.floes.state[2]
    if (Number.isNaN(by)) return
    m.most = Math.max(m.most, by); still = by < 0.002 ? still + FIXED_DT : 0; m.stood = Math.max(m.stood, still)
  } }
  return m
}
/** The lowest and highest every other vehicle was over the ice, on each screen, centimetres. */
function watch(games: Game[]) {
  const seen = new Map<string, [number, number]>()
  return {
    look(): void {
      for (const g of games) if (!g.gone) for (const who of games) {
        const up = who === g || (who.gone && !who.held) ? null : g.over(who.id)
        if (up === null) continue
        const key = `${g.name} sees ${who.name}`, w = seen.get(key) ?? [0, 0]
        seen.set(key, [Math.min(w[0], up * 100), Math.max(w[1], up * 100)])
      }
    },
    worst: (): number => Math.max(...[...seen.values()].flatMap(([a, b]) => [-a, b])),
    told: (): string => [...seen].map(([k, [a, b]]) => `${k}: sinks ${(-a).toFixed(1)} cm, floats ${b.toFixed(1)} cm`).join('; '),
  }
}
/** Stands off the middle, then drives out over the rim: the slab tips under it, and springs back once it is gone. */
const out = (t: number): Spot => { const x = -5.5 - Math.max(0, t - 106) * 5; return x > -38 ? { x, z: 0 } : null }
/** Everybody else drives on a second after the first, who works the slab out. */
const at = (x: number, z: number, from = 101) => (t: number): Spot => t > from ? { x, z } : null
const stays = at(-8, -8), highRim = at(24, 0)
/**
 * Centimetres another player's vehicle may be off the ice for a moment. The high rim comes down at several
 * metres a second, so on a poor link, where nobody can say to a few hundredths how late anybody is, it
 * takes more. The bug was 44 cm down and 138 to 188 up.
 */
const LIMIT = 10, FAR_LIMIT = 15

describe('players together on a tipping slab', () => {
  const LINKS = [['near each other', EVEN, LIMIT], ['far apart on wavering links', FAR, FAR_LIMIT]] as const
  const SPOTS = [['by the middle', stays], ['by the high rim', highRim]] as const
  for (const [link, ways, limit] of LINKS) for (const [where, spot] of SPOTS) it(`nobody sinks into the ice or hangs over it on anybody's screen, as it tips and as it springs back: ${link}, ${where}`, () => {
    const s = sea(ways), b = s.game('B', out), a = s.game('A', spot), w = watch([a, b])
    let most = 0, last = 0, spring = 0
    s.run(5)
    expect([a, b].filter(g => g.sync.following(0)), 'one of them works the slab out').toEqual([a])
    s.run(11, () => { w.look(); most = Math.max(most, lean(b)); spring = Math.max(spring, (last - lean(b)) / FIXED_DT); last = lean(b) })
    expect(most, 'the slab tipped').toBeGreaterThan(6)
    expect(spring, 'and sprang back fast, degrees a second').toBeGreaterThan(4)
    if (process.env.FLOE_TELL) console.log(`COMPANY two players, ${link}, ${where}. ${w.told()}`)
    expect(w.worst(), w.told()).toBeLessThan(limit)
  })

  it('the slab leans as it would with both of them on it here, with no weight lost and no blow as one is put right', () => {
    const s = sea(), b = s.game('B', out); s.game('A', stays)
    // The same drive in one game, where nobody is late: both vehicles are its own.
    const alone = sea(), one = alone.game('One', out), second = vehicle(new RAPIER.World({ x: 0, y: 0, z: 0 }))
    one.remotes.set(99, { vehicle: second, delay: 0, buffer: { delay: () => 0 }, steer() {
      const at = stays(alone.now() + 100)
      if (!at) { second.body.setTranslation({ x: -46, y: -0.8, z: 0 }, true); return }
      const { x, z } = at, { y, n } = one.top(x, z), p = new THREE.Vector3(x, y, z).addScaledVector(n, REST), q = new THREE.Quaternion().setFromUnitVectors(UP, n)
      second.body.setTranslation(p, true); second.body.setRotation(q, true)
    } } as never)
    let apart = 0, kick = 0, before = 0
    s.run(5); alone.run(5)
    s.run(11, () => {
      alone.run(FIXED_DT)
      apart = Math.max(apart, Math.abs(lean(b) - lean(one)))
      // The rate the slab tips at may change only as fast as it does when nobody is late.
      const [mine, true_] = [b, one].map(g => Math.hypot(g.floes.state[4], g.floes.state[5]) * 180 / Math.PI)
      kick = Math.max(kick, Math.abs((mine - true_) - before)); before = mine - true_
    })
    if (process.env.FLOE_TELL) console.log(`COMPANY lean apart ${apart.toFixed(2)} degrees, largest blow ${kick.toFixed(3)} degrees a second in one step`)
    expect(apart, 'degrees between the two').toBeLessThan(0.35)
    expect(kick, 'degrees a second in one step').toBeLessThan(0.35)
  })

  it('and in the second after the player working it out drops off with the slab leaning', () => {
    const s = sea(), b = s.game('B', t => ({ x: Math.max(-26, out(t)?.x ?? -26), z: 0 })), a = s.game('A', stays), c = s.game('C', t => t > 101 ? { x: 12, z: -10 } : null)
    const all = watch([a, b, c]), after = watch([a, c])
    s.run(5)
    s.run(5, all.look)
    expect(lean(b), 'the slab leans').toBeGreaterThan(4)
    expect(b.sync.following(0)).toBe(false)
    b.leave()
    s.run(1.5, after.look)
    expect([a, c].filter(g => !g.sync.following(0)), 'one of the two has it now').toHaveLength(1)
    s.run(4, all.look)
    if (process.env.FLOE_TELL) console.log(`COMPANY three players. ${all.told()}. In the second and a half after the first has gone: ${after.told()}`)
    expect(after.worst(), after.told()).toBeLessThan(LIMIT)
    expect(all.worst(), all.told()).toBeLessThan(LIMIT)
  })

  it('and a player whose connection drops stays on the ice they stood on, while others go on tipping it', () => {
    const s = sea(), b = s.game('B', at(-14, 0, 100)), a = s.game('A', t => t > 107 ? { x: 10 + 6 * Math.sin((t - 107) * 1.2), z: -8 } : t > 101 ? { x: 10, z: -8 } : null)
    s.run(6)
    b.drop()
    const w = watch([a, b])
    let from = Infinity, to = 0
    s.run(12, () => { w.look(); from = Math.min(from, lean(a)); to = Math.max(to, lean(a)) })
    if (process.env.FLOE_TELL) console.log(`COMPANY dropped, the slab leaning ${from.toFixed(1)} to ${to.toFixed(1)} degrees. ${w.told()}`)
    expect(to - from, 'the slab went on moving').toBeGreaterThan(1.5)
    expect(w.worst(), w.told()).toBeLessThan(LIMIT)
  })

  // B drives off at about 111.6 and works the slab's swing out for A, for four seconds. What can happen meanwhile:
  const SWING = 11.9
  /** How the slab moves on A's screen over the two seconds in which something happens to B, or nothing does. */
  const swing = (happens: (b: Game) => void) => {
    const s = sea(), b = s.game('B', out), a = s.game('A', stays), w = watch([a, b])
    s.run(SWING)
    expect([b.here, a.sync.following(0)], 'B is off it, and still works it out for A').toEqual([null, true])
    happens(b)
    const m = moves(a)
    s.run(2, () => { m.look(); w.look() })
    return { a, b, m, w }
  }
  it('a player who has driven off and then pauses, or whose connection drops, gives the slab up without a stop or a jump', () => {
    const calm = swing(() => {}).m
    for (const [what, happens] of [['pauses', (b: Game) => { b.still = true }], ['drops', (b: Game) => b.drop()], ['leaves', (b: Game) => b.leave()]] as const) {
      const { a, m } = swing(happens)
      if (process.env.FLOE_TELL) console.log(`COMPANY off it and ${what}: stood still ${m.stood.toFixed(2)} s (${calm.stood.toFixed(2)} undisturbed), largest step ${m.most.toFixed(3)} degrees (${calm.most.toFixed(3)})`)
      expect(a.sync.following(0), `${what}: A has it`).toBe(false)
      expect(m.stood, `${what}: seconds it stood still`).toBeLessThan(FLOE_FOLLOW_FOR)
      expect(m.most, `${what}: degrees in a step`).toBeLessThan(calm.most * 1.5)
    }
  })

  it('and goes on working it out though it tosses the only other player on it into the air', () => {
    const hop = (t: number): Spot => { const u = (t - 111.7) / 0.7; return t > 101 ? { x: 24, z: 0, up: u > 0 && u < 1 ? 6 * u * (1 - u) : 0 } : null }
    const s = sea(), b = s.game('B', out), a = s.game('A', hop), m = moves(a)
    s.run(SWING)
    expect([b.here, a.sync.following(0)]).toEqual([null, true])
    let had = true
    s.run(1.5, () => { m.look(); had &&= !b.sync.following(0) && a.sync.following(0) })
    if (process.env.FLOE_TELL) console.log(`COMPANY tossed into the air: B worked it out all along: ${had}, largest step on A's screen ${m.most.toFixed(3)} degrees`)
    expect(had, 'B worked it out all along').toBe(true)
  })

  it('whoever drives onto it while a player who has left sees its swing out can take it over at once', () => {
    const s = sea(), b = s.game('B', out), a = s.game('A', stays), c = s.game('C', at(12, -10, 100 + SWING)), w = watch([a, b, c])
    s.run(SWING)
    expect(a.sync.following(0)).toBe(true)
    const slab = [moves(a), moves(c)]
    let had = 0
    s.run(2, () => { w.look(); for (const m of slab) m.look(); if (!b.sync.following(0)) had += FIXED_DT })
    expect(had, 'seconds until B has let it go: once it has seen them').toBeLessThan(0.6)
    expect([b, a, c].filter(g => !g.sync.following(0)), 'B has let it go, and one of the two on it has it').toHaveLength(1)
    expect(b.sync.following(0)).toBe(true)
    s.run(2, () => { w.look(); for (const m of slab) m.look() })
    if (process.env.FLOE_TELL) console.log(`COMPANY a third drives on, and one of the two has it after ${had.toFixed(2)} s. ${w.told()}. Largest step ${slab.map(m => m.most.toFixed(3)).join(' and ')} degrees`)
    expect(w.worst(), w.told()).toBeLessThan(LIMIT)
  })

  it('a player who comes back onto it within that time goes on as if they had never left', () => {
    const s = sea(), b = s.game('B', t => out(t) ?? (t > 113.5 ? { x: -20, z: 6 } : null)), a = s.game('A', stays), w = watch([a, b]), m = moves(a)
    s.run(SWING)
    expect(b.here).toBe(null)
    let kept = true
    s.run(4, () => { w.look(); m.look(); kept &&= !b.sync.following(0) && a.sync.following(0) })
    expect(b.here).not.toBe(null)
    if (process.env.FLOE_TELL) console.log(`COMPANY B comes back. ${w.told()}. Largest step on A's screen ${m.most.toFixed(3)} degrees`)
    expect(kept, 'B worked it out all along').toBe(true)
    expect(w.worst(), w.told()).toBeLessThan(LIMIT)
  })
})
