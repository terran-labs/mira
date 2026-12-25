/**
 * Whale sharks in the game (issue #717): the plan for the world in play, the system that draws
 * it, and the grapple's view of it.
 *
 * The plan is rebuilt when the world or its settled sea changes, or a world-scoped shark
 * setting does: once after a drag of a slider, and at once for a new world or another kind of sea.
 * Until then a shark the falling sea has left dry is not there (`WhaleSharks.dry`).
 * Every input to it is the room's (seed, terrain, settings), so every client
 * plans the same families.
 */
import * as THREE from 'three/webgpu'
import { worldLavaAltitude } from '../../../../shared/params'
import { isBotId } from '../../../../shared/protocol'
import { DragWait } from '../../../core/dragWait'
import type { Game, System } from '../../../core/Game'
import type { TerrainData } from '../../terrain/generate'
import { seaLevel } from '../../seaLevel'
import { seaFrozen } from '../../terrain/seaIce'
import { worldSeaKind } from '../../terrain/settings'
import { waterTime } from '../seaWaves'
import { emptyPlan, type WhaleSharkPlan } from './plan'
import { setActiveWhaleSharks } from './active'
import { planWorldWhaleSharks, whaleSharkOptions } from './world'
import { WhaleSharks } from './WhaleSharks'

export interface WhaleSharkGameHooks {
  /** The generated world in play, or null before one exists. */
  data(): TerrainData | null
  /** This player's vehicle position. */
  vehicle(out: THREE.Vector3): THREE.Vector3
  /** This player's room id (0 offline). */
  selfId(): number
  /** Other people in the room (not bots) with their vehicle positions. */
  others(): Iterable<{ id: number; x: number; y: number; z: number }>
  /** True while this player's own cord is tied to a shark. */
  towed(): boolean
}

export function mountWhaleSharks(game: Game, hooks: WhaleSharkGameHooks): System & { sharks: WhaleSharks } {
  let plan: WhaleSharkPlan = emptyPlan({ seed: 0, size: 2048, sea: 0 })
  let key = '', seaWas = ''
  const drag = new DragWait()
  let lastData: TerrainData | null = null
  const people: { id: number; x: number; y: number; z: number }[] = []
  const at = new THREE.Vector3()
  const current = (covered = false): WhaleSharkPlan => {
    const data = hooks.data()
    const o = whaleSharkOptions()
    // The settled sea (the target of its glide), so a rising sea replans once, not every frame.
    const sea = { sea: worldLavaAltitude.value, seaKind: worldSeaKind.value, frozen: seaFrozen() }
    const seaNow = `${sea.seaKind}|${sea.frozen}`, dials = `${sea.sea}|${JSON.stringify(o)}`, k = `${seaNow}|${dials}`
    const moving = drag.moving(dials)
    if (data && (data !== lastData || (k !== key && (!moving || covered || seaNow !== seaWas)))) {
      lastData = data
      key = k
      seaWas = seaNow
      plan = planWorldWhaleSharks(data, sea, o)
    }
    return plan
  }
  const sharks = new WhaleSharks(game.scene, {
    plan: () => current(),
    roomTime: () => waterTime(),
    eye: out => hooks.vehicle(out),
    view: out => out.copy(game.camera.position),
    people: () => {
      people.length = 0
      const me = hooks.vehicle(at)
      people.push({ id: hooks.selfId(), x: me.x, y: me.y, z: me.z })
      for (const p of hooks.others()) if (!isBotId(p.id)) people.push(p)
      return people
    },
    towed: () => hooks.towed(),
    sea: seaLevel,
    look: () => Math.round(hooks.data()?.settings.look ?? 3),
    game,
  }, game.world)
  setActiveWhaleSharks(sharks)
  return {
    sharks,
    // Plan the world's families under the covered entry, not in the first frame of play: it
    // reads the seabed, reef and cave layouts and searches routes (measured 0.5 to 1.4 s on a
    // loaded shared desktop, 15 December 2026, alpine and archipelago seed 7).
    warmCpuDuringBatch: async (yieldFrame: (label: string) => Promise<void>) => {
      await yieldFrame('whale sharks')
      current(true)
    },
    fixedUpdate: (dt: number) => { if (!game.isPaused) sharks.fixedUpdate(dt) },
    renderUpdate: (dt: number) => { if (!game.isPaused) sharks.update(dt) },
    dispose: () => {
      setActiveWhaleSharks(null)
      sharks.dispose()
    },
  }
}
