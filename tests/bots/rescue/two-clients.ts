/**
 * Two clients and the room between them, headless: the host's world runs the bot, its grapple and
 * the real HostBanter (chat, rescues, stop), and holds only a stand-in for the guest; the guest's
 * world runs the guest's own buggy, with every bit of its own self-righting left on, and holds a
 * stand-in for the bot. States, cords and chat cross the real Room, 50 ms each way.
 *
 * The scene is a shore: dry ground beside shallow water. A vehicle on its roof there never sets
 * itself upright (Vehicle.uprightRescue leaves anything beside liquid alone), so it is where a
 * bot's tow is all that can turn a person over.
 */
import * as THREE from 'three/webgpu'
import { Quaternion, Vector3 } from 'three/webgpu'
import { Room, type Peer } from '../../../server/room'
import { BOT_ID_BASE, decodeState, encodeState, MODE_EXPLORE, PROTOCOL_VERSION, type PlayerInfo, type ServerMessage, type WireState } from '../../../shared/protocol'
import type { Game } from '../../../src/core/Game'
import { emptyInput } from '../../../src/core/Input'
import { createWorld, FIXED_DT, type RAPIER } from '../../../src/core/physics'
import { BotGear } from '../../../src/gear/BotGear'
import { Bungee } from '../../../src/gear/bungee/Bungee'
import type { BotGearAction } from '../../../src/bots/gear'
import type { BotBrain } from '../../../src/bots/BotBrain'
import { HostBanter, type BanterNet } from '../../../src/bots/banter/HostBanter'
import { ChatChannel } from '../../../src/net/chat'
import { netExtrapolate, netInterpDelay, netMaxDelay, netProxyBlend, netProxyRadius } from '../../../src/net/params'
import { RemotePlayer } from '../../../src/net/RemotePlayer'
import { MiraBuggy } from '../../../src/vehicles/MiraBuggy'
import type { Vehicle } from '../../../src/vehicles/Vehicle'
import { terrainOf } from './scenarios'

const LATENCY = 0.05
const SEND_EVERY = 3 // fixed steps between states: about twenty a second
const BOT = BOT_ID_BASE

/** One client's link: what the room sends it arrives LATENCY later. */
class Link implements Peer {
  readonly inbox: { at: number; data: string | Uint8Array }[] = []
  id = 0
  constructor(private readonly now: () => number) {}
  send(data: string | Uint8Array): void { this.inbox.push({ at: this.now() + LATENCY, data: typeof data === 'string' ? data : data.slice() }) }
  close(): void {}
  take(): (string | Uint8Array)[] {
    const out: (string | Uint8Array)[] = []
    while (this.inbox.length && this.inbox[0].at <= this.now()) out.push(this.inbox.shift()!.data)
    return out
  }
}

const upY = (v: Vehicle) => { const q = v.body.rotation(); return 1 - 2 * (q.x * q.x + q.z * q.z) }

export interface TwoClients {
  /** Seconds since the scene settled. */
  readonly time: number
  /** The guest's buggy in the guest's own world. */
  readonly guest: Vehicle
  readonly upright: number
  /** Metres the guest's own buggy is from where it lay. */
  readonly moved: number
  /** A cord from the bot is on the guest, on the host. */
  readonly towed: boolean
  readonly banter: HostBanter
  /** Every chat line the room relayed, bots' included. */
  readonly lines: { from: number; text: string }[]
  readonly guestId: number
  run(seconds: number, until?: () => boolean): boolean
  say(text: string): void
  /** The guest breaks the bot's cord (a double tap of brake, or their own Grapple). */
  breakCord(): void
  dispose(): void
}

export async function twoClients(): Promise<TwoClients> {
  let t = 100
  const now = () => t
  const room = new Room('rescue', { now: () => t * 1000 })
  const queue: { at: number; run: () => void }[] = []
  /** Client to room, LATENCY later. */
  const up = (link: Link, data: string | Uint8Array) => queue.push({ at: t + LATENCY, run: () => room.receive(link, data as never) })
  const join = (name: string) => {
    const link = new Link(now)
    room.connect(link)
    room.receive(link, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, name, params: { 'bungee.allowed': true, 'bungee.vehicles': true } }))
    const welcome = link.inbox.map((m) => (typeof m.data === 'string' ? JSON.parse(m.data) as ServerMessage : null)).find((m) => m?.type === 'welcome') as Extract<ServerMessage, { type: 'welcome' }>
    link.id = welcome.id
    link.inbox.length = 0
    return link
  }
  const hostLink = join('Hana'), guestLink = join('Gus')

  // Ground 0.6 m up from x = 2, sloping down into water 1.2 m deep towards -x.
  const height = (x: number) => Math.min(0.6, Math.max(-1.2, x * 0.3))
  const makeSide = () => {
    const world = createWorld(9.81)
    const terrain = terrainOf(world, height, () => 0)
    ;(terrain as unknown as { onRegenerate(): () => void }).onRegenerate = () => () => {}
    const game = { world, scene: new THREE.Scene(), tick: 0, time: 0, camera: new THREE.PerspectiveCamera(), canvas: {}, input: { state: emptyInput() } } as unknown as Game
    return { world: world as RAPIER.World, terrain, game }
  }
  const hostSide = makeSide(), guestSide = makeSide()
  const guestAt = new Vector3(2.4, 1.5, 0), botAt = new Vector3(26, 1.5, 8)

  // The guest's own world: its buggy on its roof, and the bot's stand-in.
  const guest = new MiraBuggy(guestSide.game, guestSide.terrain, guestAt, 0)
  guest.isLocal = true
  const roof = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI)
  guest.body.setRotation({ x: roof.x, y: roof.y, z: roof.z, w: roof.w }, true)
  const info = (id: number, name: string, bot = false) => ({ id, name, slot: 0, score: 0, kind: 'buggy', colors: ['#3a3f47', '#ffb000'], ...(bot ? { bot: true } : {}) }) as unknown as PlayerInfo
  const botCopy = new RemotePlayer(info(BOT, 'Bot 1', true), new MiraBuggy(guestSide.game, guestSide.terrain, botAt, 0))
  const guestVehicleOf = (id: number) => (id === guestLink.id ? guest : id === BOT ? botCopy.vehicle : undefined)
  const guestBungee = new Bungee(guestSide.game, {
    self: () => guestLink.id, vehicleOf: guestVehicleOf, owns: (id) => id === guestLink.id,
    idOfBody: (h) => (h === guest.body.handle ? guestLink.id : h === botCopy.vehicle.body.handle ? BOT : null),
    lagOf: () => botCopy.delay, wrapSize: () => 0, now, inHand: () => false, control: () => ({ fire: false, direction: [0, 0, -1] }),
  })

  // The host's world: the bot, and the guest's stand-in.
  const bot = new MiraBuggy(hostSide.game, hostSide.terrain, botAt, 0)
  bot.isLocal = false; bot.botDriven = true
  const guestCopy = new RemotePlayer(info(guestLink.id, 'Gus'), new MiraBuggy(hostSide.game, hostSide.terrain, guestAt, 0))
  guestCopy.vehicle.body.setRotation({ x: roof.x, y: roof.y, z: roof.z, w: roof.w }, true)
  const hostVehicleOf = (id: number) => (id === BOT ? bot : id === guestLink.id ? guestCopy.vehicle : undefined)
  const gear = new BotGear(hostSide.game, BOT, bot, {
    vehicleOf: hostVehicleOf, vehicleIds: () => [BOT, guestLink.id],
    idOfBody: (h) => (h === bot.body.handle ? BOT : h === guestCopy.vehicle.body.handle ? guestLink.id : null),
    owns: (id) => id === BOT, lagOf: (id) => (id === guestLink.id ? guestCopy.delay : 0), wrapSize: () => 0, now,
    heldElsewhere: () => false, responding: () => true,
    sendCord: (id, cord) => up(hostLink, JSON.stringify({ type: 'cord', bot: id, cord })),
    sendYoink: () => {}, fireRed: () => {}, launchPester: () => true,
  })
  const lines: { from: number; text: string }[] = []
  const chat = new ChatChannel({
    selfId: () => hostLink.id, nameOf: (id) => (id === guestLink.id ? 'Gus' : 'Temolin'), colorOf: () => '#fff', connected: () => true,
    send: (msg) => up(hostLink, JSON.stringify(msg)),
  }, () => t * 1000)
  const net = {
    id: hostLink.id, isHost: true, hostTerm: 1, connected: true, mode: MODE_EXPLORE, chat,
    players: new Map([[guestLink.id, info(guestLink.id, 'Gus')], [BOT, info(BOT, 'Temolin', true)]]),
    vehicleOf: hostVehicleOf, displayName: (id: number) => (id === guestLink.id ? 'Gus' : 'Temolin'), botRole: () => 'Dust Clerk',
    botGearHooks: { available: () => [], threats: () => [], act: (_v: Vehicle, a: BotGearAction) => gear.act(a) },
    botCord: () => { const c = gear.bungee.mine; return c ? { flying: !!c.hook, to: c.hook ? null : c.to } : null },
  } as unknown as BanterNet
  const brain = {
    vehicle: bot, trouble: { stuck: 0, flipped: 0, bog: 0 }, holdRecovery: false,
    directive: null as null | { kind: string; step?(dt: number, input: ReturnType<typeof emptyInput>): boolean },
    mind: { reset() {}, sightKind: null, caption: 'driving about', activity: { kind: 'rest', destination: null } }, mood: 'rest',
    raceGoal: null, rescues: 0, clock: 0, clearTrouble() {}, recover() {},
  }
  const banter = new HostBanter(hostSide.game, hostSide.terrain, net, {
    vehicles: [bot], brainList: [brain as unknown as BotBrain], setCreatureEncounterSpeaker() {},
  })

  const stateOf = (v: Vehicle, id = 0): WireState => {
    const p = v.body.translation(), q = v.body.rotation(), l = v.body.linvel(), w = v.body.angvel()
    return { id, t, p: [p.x, p.y, p.z], q: [q.x, q.y, q.z, q.w], v: [l.x, l.y, l.z], w: [w.x, w.y, w.z], input: { ...v.input }, ...(id ? { bot: true } : {}) } as WireState
  }
  const parked = (id = 0): WireState => ({ id, t, p: [40, 1, 30], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: { ...emptyInput() } }) as WireState
  const steer = (r: RemotePlayer, local: { x: number; y: number; z: number }) => {
    r.delay = r.buffer.delay(FIXED_DT, netInterpDelay.value, netMaxDelay.value)
    r.steer(t - r.delay, netExtrapolate.value, local, netProxyRadius.value, netProxyBlend.value)
  }
  let steps = 0, started = 0
  const from = new Vector3()

  const step = () => {
    t += FIXED_DT; steps++
    hostSide.game.time += FIXED_DT; guestSide.game.time += FIXED_DT; brain.clock += FIXED_DT
    while (queue.length && queue[0].at <= t) queue.shift()!.run()
    for (const data of hostLink.take()) {
      if (typeof data !== 'string') { const s = decodeState(data); if (s?.id === guestLink.id) guestCopy.push(s, t, 20); continue }
      const msg = JSON.parse(data) as ServerMessage
      if (msg.type === 'chat') lines.push({ from: msg.from, text: msg.text })
      if (chat.receive(msg)) continue
      // As NetClient does (src/net/index.ts).
      if (msg.type === 'unhook') { gear.bungee.letGo('unhooked'); net.onBotUnhooked?.(msg.by, msg.owner) }
    }
    for (const data of guestLink.take()) {
      if (typeof data !== 'string') { const s = decodeState(data); if (s?.id === BOT) botCopy.push(s, t, 20); continue }
      const msg = JSON.parse(data) as ServerMessage
      if (msg.type === 'cord') guestBungee.applyRemote(msg.from, msg.cord, t - msg.t)
    }
    // The host.
    steer(guestCopy, { x: 40, y: 1, z: 30 })
    if (brain.directive?.step) { if (!brain.directive.step(FIXED_DT, bot.input)) brain.directive = null }
    else Object.assign(bot.input, emptyInput(), { brakes: true })
    gear.fixedUpdate(FIXED_DT)
    bot.fixedUpdate(FIXED_DT); guestCopy.vehicle.fixedUpdate(FIXED_DT)
    hostSide.world.step()
    bot.postPhysics(FIXED_DT); guestCopy.vehicle.postPhysics(FIXED_DT)
    banter.update(FIXED_DT)
    // The guest, hands off the controls.
    steer(botCopy, guest.body.translation())
    Object.assign(guest.input, emptyInput())
    guestBungee.fixedUpdate(FIXED_DT)
    guest.fixedUpdate(FIXED_DT); botCopy.vehicle.fixedUpdate(FIXED_DT)
    guestSide.world.step()
    guest.postPhysics(FIXED_DT); botCopy.vehicle.postPhysics(FIXED_DT)
    if (steps % SEND_EVERY === 0) {
      up(guestLink, encodeState(stateOf(guest)))
      up(hostLink, encodeState(parked()))
      up(hostLink, encodeState(stateOf(bot, BOT)))
    }
  }

  const rig: TwoClients = {
    get time() { return t - started }, guest, get upright() { return upY(guest) },
    get moved() { const p = guest.body.translation(); return Math.hypot(p.x - from.x, p.z - from.z) },
    get towed() { const c = gear.bungee.mine; return !!c && !c.hook && c.to === guestLink.id },
    banter, lines, guestId: guestLink.id,
    run(seconds, until) {
      for (let i = 0; i < seconds / FIXED_DT; i++) { step(); if (until?.()) return true }
      return false
    },
    say: (text) => up(guestLink, JSON.stringify({ type: 'chat', text })),
    breakCord: () => up(guestLink, JSON.stringify({ type: 'unhook', from: BOT })),
    dispose() { banter.dispose(); gear.dispose(); guestBungee.dispose(); hostSide.world.free(); guestSide.world.free() },
  }
  // Settle, and let the bots' dialogue load (a real import, so real time).
  rig.run(1)
  for (let i = 0; i < 200 && !banter.director; i++) { await new Promise((r) => setTimeout(r, 10)); rig.run(0.2) }
  if (!banter.director) throw new Error('the bots\' dialogue did not load')
  rig.run(1)
  started = t
  const p = guest.body.translation()
  from.set(p.x, p.y, p.z)
  return rig
}
