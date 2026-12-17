/**
 * One local flyby for the UFO Studies' "See on a world" visit (#630). The owner, 16 December 2026:
 * "link into a world with some kind of script that triggers a UFO near the materialization site."
 *
 * Loaded only when startup took a valid `?ufo=` switch (opalVisitSwitch.ts), so ordinary entry
 * never requests this module or the craft code. It shows the chosen shape and finish to this
 * player alone: nothing is sent to the room, saved, or replayed. The visit waits until the player
 * has fully materialized and is in view, lets the craft's shaders build while it is still not
 * here (presence 0), then plays one planned encounter (encounter/machine.ts): a gentle approach
 * into view near the arrival site, a pause, and a slow glide away. It removes itself when the
 * visit ends, and at once on its cancel signal (leaving, a cancelled arrival, a world switch).
 */
import * as THREE from 'three/webgpu'
import type { Game, System } from '../../../core/Game'
import type { Terrain } from '../../Terrain'
import { generateCraft, type Craft } from '../craft'
import { encounterAt, planEncounter, sampleEncounter, type EncounterPlan } from '../encounter/machine'
import { yawToward } from '../encounter/behaviours'
import { noseForward } from './forward'
import { defaultPlanetRadius } from './planet'
import { emptySample } from './trajectories'
import type { OpalVisitChoice } from './opalVisitSwitch'

/** Seconds the player has been in view and materialized before the craft is placed. */
export const VISIT_SETTLE_S = 1.5
/** Seconds the craft is in the scene, not yet here, so its shaders build before anyone sees it. */
export const VISIT_PREPARE_S = 2
/** Metres from the player, along the view, to the point the craft pauses at. */
export const VISIT_HOVER_DISTANCE = 58
/** Seconds of the approach into view. */
export const VISIT_APPROACH_S = 11
/** Seconds the craft pauses. */
export const VISIT_PAUSE_S = 7

export interface OpalVisitOptions {
  game: Pick<Game, 'scene' | 'camera'>
  terrain: Pick<Terrain, 'heightAt'>
  /** The player's vehicle object, when there is one. */
  player: () => THREE.Object3D | undefined
  /** True once the player has finished materializing and is shown in a world being played. */
  ready: () => boolean
  choice: OpalVisitChoice
  signal: AbortSignal
  /** For tests: build the craft. */
  build?: (choice: OpalVisitChoice) => Craft
}

type Stage = 'waiting' | 'preparing' | 'flying' | 'done'

/** Where the craft pauses and which way it faces, from the player's position and view. */
export function visitHover(player: THREE.Vector3, view: THREE.Vector3, terrainHeight: (x: number, z: number) => number, halfSize: number) {
  let fx = view.x, fz = view.z
  const len = Math.hypot(fx, fz)
  if (len < 1e-4) { fx = 0; fz = -1 } else { fx /= len; fz /= len }
  const x = player.x + fx * VISIT_HOVER_DISTANCE
  const z = player.z + fz * VISIT_HOVER_DISTANCE
  const ground = terrainHeight(x, z)
  const y = Math.max(Number.isFinite(ground) ? ground : player.y, player.y) + halfSize + 14
  return { x, y, z, yaw: yawToward({ x, z }, { x: player.x, z: player.z }) }
}

export function planOpalVisit(choice: OpalVisitChoice, hover: { x: number; y: number; z: number; yaw: number }): EncounterPlan {
  const halfSize = choice.shape.visitScale / 2
  // The horizon arrival flies in low and slow along the bearing through the pause point; its speed
  // is set so the approach takes VISIT_APPROACH_S whatever the planet's horizon distance.
  const probe = planEncounter({ seed: choice.shape.seed, start: 0, hover, R: defaultPlanetRadius(), eye: 2, halfSize, arrival: 'horizon', departure: 'fade', idle: 'bob', act: 'none', idleSeconds: VISIT_PAUSE_S })
  const speed = Math.max(8, 14 * probe.arrival.duration / VISIT_APPROACH_S)
  return planEncounter({
    seed: choice.shape.seed, start: 0, hover, R: defaultPlanetRadius(), eye: 2, halfSize,
    arrival: 'horizon', departure: 'fade', idle: 'bob', act: 'none', idleSeconds: VISIT_PAUSE_S,
    timing: { cruiseSpeed: speed, depart: 6 },
  })
}

export function createOpalVisit(o: OpalVisitOptions): System {
  let stage: Stage = 'waiting'
  let settled = 0, prepared = 0, t = 0
  let craft: Craft | null = null
  let plan: EncounterPlan | null = null
  const sample = emptySample()
  const observer = { x: 0, y: 0, z: 0 }
  const view = new THREE.Vector3()

  const remove = () => {
    if (craft) {
      craft.object.removeFromParent()
      craft.dispose()
      craft = null
    }
    stage = 'done'
  }
  o.signal.addEventListener('abort', remove, { once: true })

  const place = () => {
    const player = o.player()
    if (!player) return
    try {
      const built = o.build ? o.build(o.choice) : noseForward(generateCraft({
        classId: o.choice.shape.classId, form: o.choice.shape.form, seed: o.choice.shape.seed,
        scale: o.choice.shape.visitScale, style: o.choice.finish, lod: 0,
      })) as unknown as Craft
      if (o.signal.aborted) { built.dispose(); return }
      const p = player.getWorldPosition(new THREE.Vector3())
      o.game.camera.getWorldDirection(view)
      const hover = visitHover(p, view, (x, z) => o.terrain.heightAt(x, z), o.choice.shape.visitScale / 2)
      plan = planOpalVisit(o.choice, hover)
      craft = built
      craft.object.name = 'ufo-studies-visit'
      // Not here yet: the shaders build behind a discarded hull, far out on the approach.
      plan.arrival.sample(0, sample)
      craft.object.position.set(sample.x, sample.y, sample.z)
      craft.setPresence(0, 1, 0)
      o.game.scene.add(craft.object)
      stage = 'preparing'
    } catch {
      // A craft that cannot be built leaves play exactly as it was.
      remove()
    }
  }

  return {
    update(dt: number) {
      if (stage === 'done' || o.signal.aborted) return
      if (stage === 'waiting') {
        settled = o.ready() && o.player() ? settled + dt : 0
        if (settled >= VISIT_SETTLE_S) place()
        return
      }
      if (!craft || !plan) return
      if (stage === 'preparing') {
        prepared += dt
        if (prepared >= VISIT_PREPARE_S) stage = 'flying'
        return
      }
      t += dt
      const player = o.player()
      if (player) { const p = player.getWorldPosition(view); observer.x = p.x; observer.y = p.y; observer.z = p.z }
      sampleEncounter(plan, t, { observer }, sample)
      craft.object.position.set(sample.x, sample.y, sample.z)
      craft.object.rotation.set(sample.pitch, sample.yaw, sample.roll, 'YXZ')
      craft.object.scale.setScalar(sample.scale)
      craft.setPresence(sample.presence, sample.dissolve, sample.glow)
      craft.update(dt)
      if (encounterAt(plan, t).phase === 'gone') remove()
    },
    dispose: remove,
  }
}

/** For tests: the stage a visit is in, read through its system's behaviour. */
export type { Stage as OpalVisitStage }
