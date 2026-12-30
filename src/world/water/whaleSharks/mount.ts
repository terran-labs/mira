/**
 * Whale sharks in the game (issue #717): the plan for the world in play, the system that draws
 * it, and the grapple's view of it.
 *
 * The plan is rebuilt when the world or its settled sea changes, or a world-scoped shark
 * setting does. Every input to it is the room's (seed, terrain, settings), so every client
 * plans the same families. A brush stroke is the same world with other ground: the sharks swim
 * on by the plan they have while a new one is made between frames, and only if a shore or the
 * sea bed moved (#542). Made in one go it held the picture for a quarter of a second a stroke.
 */
import * as THREE from 'three/webgpu'
import { tropicWhaleLength } from '../../../../shared/faunaParams'
import { whaleSharkFar } from '../../../../shared/whaleSharkParams'
import { FarGroup } from '../../../core/farGroup'
import { drain, runSliced, type SliceStep } from '../../../core/sliced'
import { worldLavaAltitude } from '../../../../shared/params'
import { isBotId } from '../../../../shared/protocol'
import type { Game, System } from '../../../core/Game'
import { nearArrival } from '../../creatures/residentBuild'
import type { TerrainData } from '../../terrain/generate'
import { sameValue } from '../../terrain/groundTiles'
import { seaFrozen } from '../../terrain/seaIce'
import { worldSeaKind } from '../../terrain/settings'
import { waterTime } from '../seaWaves'
import { worldVehicles, type WorldPerson } from '../../people'
import { emptyPlan, type WhaleSharkPlan } from './plan'
import { setActiveWhaleSharks } from './active'
import { planWorldWhaleSharkSteps, replanWhaleSharksSteps, whaleSharkOptions, whaleSharksLive } from './world'
import { warmSharkPoses } from './pose'
import { WhaleSharks } from './WhaleSharks'

export interface WhaleSharkGameHooks {
  /** The generated world in play, or null before one exists. */
  data(): TerrainData | null
  /** True while the settings are already the next world's and `data` is still the last one's. */
  awaitsGround?(): boolean
  /** This player's vehicle position. */
  vehicle(out: THREE.Vector3): THREE.Vector3
  /** This player's room id (0 offline). */
  selfId(): number
  /** Other people in the room (not bots) with their vehicle positions. */
  others(): Iterable<{ id: number; x: number; y: number; z: number }>
  /** True while this player's own cord is tied to a shark. */
  towed(): boolean
  /** True while a `?meet=` link's first-look camera hold is active so sharks stay on their planned route until control is taken (#1259). */
  quiet?(): boolean
}

export function mountWhaleSharks(game: Game, hooks: WhaleSharkGameHooks): System & { sharks: WhaleSharks } {
  let plan: WhaleSharkPlan = emptyPlan({ seed: 0, size: 2048, sea: 0 })
  let key = ''
  let lastData: TerrainData | null = null
  /** The replanning under way, or null: another key or world entered sets it aside. */
  let replanning: object | null = null
  const people: { id: number; x: number; y: number; z: number }[] = []
  const at = new THREE.Vector3()
  // The settled sea (the target of its glide), so a rising sea replans once, not every frame.
  const seaNow = () => ({ sea: worldLavaAltitude.value, seaKind: worldSeaKind.value, frozen: seaFrozen() })
  const prepare = function* (): Generator<SliceStep, WhaleSharkPlan> {
    const data = hooks.data()
    const o = whaleSharkOptions()
    const sea = seaNow()
    const k = `${sea.sea}|${sea.seaKind}|${sea.frozen}|${tropicWhaleLength.value}|${JSON.stringify(o)}`
    if (!data || hooks.awaitsGround?.() || (data === lastData && k === key)) return plan
    // A stroke, or the last one taken back: the same world, with somebody's work on it before or after.
    // Another planet under the same seed is another world, and the old one's routes are not swum on it.
    if (lastData && k === key && (data.shaped || lastData.shaped) && data.seed === lastData.seed && data.size === lastData.size && sameValue(data.settings, lastData.settings)) {
      // One at a time: strokes made meanwhile are taken together when it is done.
      if (replanning) return plan
      const mine = replanning = {}, from = lastData
      const job = function* () {
        const next = yield* replanWhaleSharksSteps(plan, from, data, sea, o)
        // Their first pose works out where the pods pass each other: not in the frame that takes the plan up.
        if (next !== plan && next.families.length) yield* warmSharkPoses(next, waterTime())
        if (replanning !== mine) return
        plan = next
        lastData = data
      }
      void runSliced(job(), 3)
        .catch(error => { console.warn('Whale sharks keep their old route', error); if (replanning === mine) lastData = data })
        .finally(() => { if (replanning === mine) replanning = null })
      return plan
    }
    replanning = null
    plan = yield* planWorldWhaleSharkSteps(data, sea, o)
    lastData = data
    key = k
    return plan
  }
  const current = () => drain(prepare())
  // Read the bodies once per step for the whole school. worldVehicles
  // itself reuses its array. Keep our order independent of who is local.
  let traffic: readonly WorldPerson[] = []
  const sharks = new WhaleSharks(game.scene, {
    plan: current,
    vehicles: () => traffic,
    selfId: hooks.selfId,
    roomTime: () => waterTime(),
    eye: out => hooks.vehicle(out),
    view: out => out.copy(game.camera.position),
    people: () => {
      people.length = 0
      if (!hooks.quiet?.()) {
        const me = hooks.vehicle(at)
        people.push({ id: hooks.selfId(), x: me.x, y: me.y, z: me.z })
      }
      for (const p of hooks.others()) if (!isBotId(p.id)) people.push(p)
      return people
    },
    towed: () => hooks.towed(),
    quiet: () => hooks.quiet?.() === true,
    look: () => Math.round(hooks.data()?.settings.look ?? 3),
    game,
  }, game.world, true)
  setActiveWhaleSharks(sharks)
  // Where the plan can put none (a frozen sea, a lake, lava, the Moon) nobody asks for their shaders (#1477). Its own rule is
  // asked, not the plan: at an entry that may still be the last world's.
  const swim = () => { const data = hooks.data(); return !data || whaleSharksLive(data, seaNow()) }
  const sight = () => whaleSharkFar.value
  const away = (p: { x: number; z: number }): number => {
    if (!swim()) return Infinity
    if (hooks.quiet?.()) return 0
    const data = hooks.data()
    if (!data || data !== lastData) return 0
    return sharks.distanceToNearest(p, plan, waterTime())
  }
  const nearShark = () => swim() && (hooks.quiet?.() === true || nearArrival(game, away, sight()))
  const late = new FarGroup('Whale sharks', () => sharks.meshes, away, eye => away(eye) <= sight(), 'there', undefined,
    { inSight: nearShark, sight })
  return {
    sharks,
    farGroups: () => [late],
    // Plan the world's families under the covered entry, not in the first frame of play: it
    // reads the seabed, reef and cave layouts and searches routes (measured 0.5 to 1.4 s on a
    // loaded shared desktop, 15 December 2026, alpine and archipelago seed 7). Only sculpt
    // bodies under cover when a shark is within sight of the arrival (#1512, #1663).
    warmCpuDuringBatch: async (yieldFrame: (label: string) => Promise<void>) => {
      await yieldFrame('whale sharks')
      await runSliced(prepare())
      if (plan.families.length) await runSliced(warmSharkPoses(plan, waterTime()))
      if (!sharks.shapeJob.done && nearShark()) await sharks.shapeJob.covered(yieldFrame, 'whale shark bodies', 2)
    },
    prepareWorldCapture: () => {
      if (!sharks.shapeJob.done && nearShark()) sharks.shapeJob.now()
    },
    fixedUpdate: (dt: number) => {
      if (game.isPaused) return
      traffic = worldVehicles()
      sharks.fixedUpdate(dt)
    },
    renderUpdate: (dt: number) => {
      // Their batches stand in the scene even when empty, and an empty one asks for its shader too.
      const open = late.mayDraw(game.camera.position)
      for (const mesh of sharks.meshes) mesh.visible = open
      if (game.isPaused) return
      traffic = worldVehicles()
      sharks.update(dt)
    },
    dispose: () => {
      setActiveWhaleSharks(null)
      late.dispose()
      sharks.dispose()
    },
  }
}
