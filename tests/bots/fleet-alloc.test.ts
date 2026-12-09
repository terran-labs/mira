/**
 * Per-step CPU and allocation of a nine-bot fleet, headless, for measuring only: FLEET_ALLOC=1
 * to run it. The real island, a player driving a loop and nine bots wired as BotManager wires
 * them (brain, mind, pilot, shared navigator), stepped at 50 Hz. After a warm-up for the JIT it
 * times 20 simulated seconds, then samples allocation by function over 20 more.
 *
 * It also prints a fingerprint of every body's final pose and velocity, bit for bit, so a change
 * meant to cut allocation can show it left the driving and the physics exactly as they were.
 */
import { appendFileSync } from 'node:fs'
import { setFlagsFromString } from 'node:v8'
import { Session } from 'node:inspector/promises'
import { beforeAll, expect, it } from 'vitest'
import { Scene, Vector3 } from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { Jet } from '../../src/vehicles/Jet'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { Mind } from '../../src/bots/mind/Mind'
import { createPilot } from '../../src/bots/pilot'
import { BotBrain, isSafeGround } from '../../src/bots/BotBrain'
import { createNavigator, pointsOfInterest } from '../../src/bots/nav'
import { island } from './island'
import '../../src/bots/params'

// FLEET_ALLOC_NOINLINE=1: each function's allocation as its own, not its inlined callees' too.
if (process.env.FLEET_ALLOC_NOINLINE === '1') setFlagsFromString('--no-turbo-inlining')
// FLEET_ALLOC_TRACE=1: V8's optimisation and deoptimisation log, to see which hot functions stay unoptimised.
if (process.env.FLEET_ALLOC_TRACE === '1') setFlagsFromString('--trace-opt --trace-deopt')
beforeAll(async () => { await initPhysics() })

const DT = 0.02
const LOG = process.env.FLEET_ALLOC_LOG ?? '/tmp/mira-fleet-alloc.log'
/** BotManager's mixed fleet for nine bots. */
const FLEET = ['buggy', 'hovercraft', 'buggy', 'jet', 'buggy', 'hovercraft', 'buggy', 'jet', 'buggy'] as const

function fleet() {
  const world = createWorld(9.81)
  const terrain = island(world, 1, { kind: 0 }, 0, true)
  const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
  const navigator = createNavigator(terrain), sights = pointsOfInterest(terrain)
  const centre = terrain.spawnPoint(0).position
  const player = new MiraBuggy(game, terrain, new Vector3(centre.x, terrain.heightAt(centre.x, centre.z) + 2, centre.z), 0)
  player.id = 'player'; player.isLocal = false
  const bots: Vehicle[] = [], brains: BotBrain[] = []
  // As BotManager.getAllVehicles: one list, kept, not a new one per call.
  const list: Vehicle[] = [player]
  const all = (): readonly Vehicle[] => list
  for (let i = 0; i < FLEET.length; i++) {
    let x = centre.x, z = centre.z
    for (let attempt = 0; attempt < 32; attempt++) {
      const angle = (i + attempt * 0.37) * 2.3999632297, radius = 24 + attempt % 4 * 4
      x = centre.x + Math.cos(angle) * radius; z = centre.z + Math.sin(angle) * radius
      if (isSafeGround(terrain, x, z) && !bots.some(v => Math.hypot(v.body.translation().x - x, v.body.translation().z - z) < 5)) break
    }
    const at = new Vector3(x, terrain.heightAt(x, z) + 2, z), kind = FLEET[i]
    const v = kind === 'jet' ? new Jet(game, terrain, at, 0) : kind === 'hovercraft' ? new Hovercraft(game, terrain, at, 0) : new MiraBuggy(game, terrain, at, 0)
    v.id = `bot-${i}`
    const brain = new BotBrain(game, terrain, v, player, i)
    const pilot = createPilot(v, terrain)
    if (pilot) brain.mind = new Mind(v, terrain, pilot, { seed: `alloc:${v.id}`, navigator, places: () => sights, others: all })
    brain.navigator = navigator
    brain.setTargets([player])
    bots.push(v); brains.push(brain); list.push(v)
  }
  for (const brain of brains) brain.setPeers(bots)
  let t = 0
  const step = () => {
    Object.assign(player.input, emptyInput(), { y: t % 20 < 14 ? 0.6 : 0, brakes: t % 20 >= 14, x: t % 20 < 14 ? 0.3 : 0 })
    for (const brain of brains) brain.fixedUpdate(DT)
    player.fixedUpdate(DT); for (const bot of bots) bot.fixedUpdate(DT)
    world.step()
    player.postPhysics(DT); for (const bot of bots) bot.postPhysics(DT)
    t += DT
  }
  const fingerprint = () => {
    const f = new Float64Array(13 * (bots.length + 1)); let n = 0
    for (const v of all()) {
      const p = v.body.translation(), q = v.body.rotation(), l = v.body.linvel(), a = v.body.angvel()
      for (const x of [p.x, p.y, p.z, q.x, q.y, q.z, q.w, l.x, l.y, l.z, a.x, a.y, a.z]) f[n++] = x
    }
    let h = 2166136261
    for (const b of new Uint8Array(f.buffer)) h = Math.imul(h ^ b, 16777619) >>> 0
    return h.toString(16)
  }
  return { step, fingerprint, free: () => world.free() }
}

it.runIf(process.env.FLEET_ALLOC === '1')('nine bots: CPU per step and allocation by function', async () => {
  const f = fleet()
  // FLEET_ALLOC_WARM: simulated seconds before measuring (default 10), for steady state JIT tiers.
  const warm = Number(process.env.FLEET_ALLOC_WARM ?? 10)
  for (let i = 0; i < warm / DT; i++) f.step()
  const session = new Session(); session.connect()
  // FLEET_ALLOC_CPU=1: a CPU profile of the timed window too, self time by function.
  const cpu = process.env.FLEET_ALLOC_CPU === '1'
  if (cpu) { await session.post('Profiler.enable'); await session.post('Profiler.setSamplingInterval', { interval: 100 }); await session.post('Profiler.start') }
  const t0 = performance.now()
  for (let i = 0; i < 20 / DT; i++) f.step()
  const ms = performance.now() - t0
  let cpuTop: string[] = []
  if (cpu) {
    type P = { nodes: { id: number; callFrame: { functionName: string; url: string; lineNumber: number } }[]; samples: number[]; timeDeltas: number[] }
    const { profile: p } = await session.post('Profiler.stop') as { profile: P }
    const byId = new Map(p.nodes.map(n => [n.id, n])), self = new Map<string, number>()
    for (let i = 0; i < p.samples.length; i++) {
      const c = byId.get(p.samples[i])!.callFrame
      const k = `${c.functionName || '(anon)'} ${c.url.replace(/^.*?\/(src|node_modules)\//, '$1/')}`
      self.set(k, (self.get(k) ?? 0) + (p.timeDeltas[i] ?? 0) / 1000)
    }
    cpuTop = [...self].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, v]) => `${v.toFixed(1).padStart(8)} ms  ${k}`)
  }
  await session.post('HeapProfiler.enable')
  await session.post('HeapProfiler.startSampling', { samplingInterval: 1024, includeObjectsCollectedByMajorGC: true, includeObjectsCollectedByMinorGC: true })
  for (let i = 0; i < 20 / DT; i++) f.step()
  const { profile } = await session.post('HeapProfiler.stopSampling') as { profile: { head: Node } }
  session.disconnect()
  const print = f.fingerprint()
  f.free()
  type Node = { callFrame: { functionName: string; url: string; lineNumber: number }; selfSize: number; children: Node[] }
  const by = new Map<string, number>()
  let total = 0
  const key = (n: Node) => `${n.callFrame.functionName || '(anon)'} ${n.callFrame.url.replace(/^.*?\/(src|node_modules)\//, '$1/')}:${n.callFrame.lineNumber + 1}`
  const walk = (n: Node, src: string) => {
    const k = key(n), s = k.includes(' src/') ? k : src
    if (n.selfSize) { total += n.selfSize; const kk = k === s ? k : `${k} <= ${s || '-'}`; by.set(kk, (by.get(kk) ?? 0) + n.selfSize) }
    for (const c of n.children) walk(c, s)
  }
  walk(profile.head, '')
  // Where allocation without a src frame comes from: the stack above the biggest of them.
  const chains = new Map<string, number>()
  const walk3 = (n: Node, path: string[]) => {
    const here = [...path, key(n)]
    if (n.selfSize && !here.some(k => k.includes(' src/'))) { const c = here.slice(-6).join(' < '); chains.set(c, (chains.get(c) ?? 0) + n.selfSize) }
    for (const c of n.children) walk3(c, here)
  }
  if (process.env.FLEET_ALLOC_CHAINS === '1') walk3(profile.head, [])
  const top = [...by].sort((a, b) => b[1] - a[1]).slice(0, 40).map(([k, v]) => `${(v / 1024).toFixed(0).padStart(7)} KB  ${k}`)
  const summary = `msPerStep ${(ms / (20 / DT)).toFixed(3)} allocMBper20s ${(total / 1048576).toFixed(2)} fingerprint ${print}`
  const chainTop = [...chains].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, v]) => `${(v / 1024).toFixed(0).padStart(7)} KB  ${k}`)
  appendFileSync(LOG, `${new Date().toISOString()} ${process.env.FLEET_ALLOC_TAG ?? ''} ${summary}\n${top.join('\n')}\n${chainTop.join('\n')}\n${cpuTop.length ? 'CPU self time over the timed 20 s:\n' + cpuTop.join('\n') + '\n' : ''}\n`)
  console.log(summary)
  expect(total).toBeGreaterThan(0)
}, 600000)
