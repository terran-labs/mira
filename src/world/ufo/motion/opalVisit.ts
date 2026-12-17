/**
 * One local flyby for the UFO Studies' "See on a world" visit (#630). The owner, 16 December 2026:
 * "link into a world with some kind of script that triggers a UFO near the materialization site."
 *
 * Loaded only when startup took a valid `?ufo=` switch (opalVisitSwitch.ts), so ordinary entry
 * never requests this module or the craft code. It shows the chosen shape and finish to this
 * player alone: nothing is sent to the room, saved, or replayed. The visit waits until the player
 * has fully materialized and is in view, lets the craft's shaders build while it is still not
 * here (presence 0), then flies the encounter studies' own over-the-horizon arrival
 * (trajectories.ts, 'horizon'): low and slow into view near the arrival site, a pause with a gentle
 * bob, and the same path back out, nose first, until it sinks behind the horizon. The path is
 * planned around the player, as the studies plan it around their observer, and bent onto the
 * world's curve so the far craft sinks with the ground. It removes itself when the visit ends, and
 * at once on its cancel signal (leaving, a cancelled arrival, a world switch).
 */
import * as THREE from 'three/webgpu'
import type { Game, System } from '../../../core/Game'
import type { Terrain } from '../../Terrain'
import { generateCraft, type Craft } from '../craft'
import { yawToward } from '../encounter/behaviours'
import { noseForward } from './forward'
import { bendPoint, defaultPlanetRadius } from './planet'
import { arrivalPlan, emptySample, type MotionPlan } from './trajectories'
import type { OpalVisitChoice } from './opalVisitSwitch'

/** Seconds the player has been in view and materialized before the craft is placed. */
export const VISIT_SETTLE_S = 1.5
/** Seconds the craft is in the scene, not yet here, so its shaders build before anyone sees it. */
export const VISIT_PREPARE_S = 2
/** Metres from the player, along the view, to the point the craft pauses at. */
export const VISIT_HOVER_DISTANCE = 58
/** Seconds of the approach into view. */
export const VISIT_APPROACH_S = 14
/** Seconds the craft pauses. */
export const VISIT_PAUSE_S = 7
/** The departure retraces the approach this much more slowly: a glide away, not a dash. */
export const VISIT_DEPART_SLOWER = 1.3
/** The observer's eye above the player's position, as the encounter studies stage it. */
const EYE = 2

export interface OpalVisitOptions {
  game: Pick<Game, 'scene' | 'camera'>
  terrain: Pick<Terrain, 'heightAt'>
  /** The player's vehicle object, when there is one. */
  player: () => THREE.Object3D | undefined
  /** True once the player has finished materializing and is shown in a world being played. */
  ready: () => boolean
  choice: OpalVisitChoice
  signal: AbortSignal
  /**
   * Hold automatic idle cruising (Daydream) while the craft is here, so a visitor who touches
   * nothing still watches it. Called with true when the craft is placed and false when it is gone,
   * however the visit ends; never called on a visit that never places one.
   */
  hold?: (on: boolean) => void
  /** Called once when the visit is over, however it ended. */
  onEnd?: () => void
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

export interface OpalVisitPlan {
  /** The approach, in a frame centred on the observer's feet (eye at EYE). */
  readonly arrival: MotionPlan
  readonly approach: number
  readonly pause: number
  readonly depart: number
  /** Seconds from the start of the approach to the end of the departure. */
  readonly total: number
}

/**
 * The flight, around an observer at the origin: `hover` is relative to the player's feet. The
 * approach speed is set so it takes VISIT_APPROACH_S whatever the planet's horizon distance.
 */
export function planOpalVisit(choice: OpalVisitChoice, hover: { x: number; y: number; z: number; yaw: number }): OpalVisitPlan {
  const halfSize = choice.shape.visitScale / 2
  const base = { seed: choice.shape.seed, hover, R: defaultPlanetRadius(), eye: EYE, halfSize }
  const probe = arrivalPlan('horizon', { ...base, timing: { cruiseSpeed: 14 } })
  const arrival = arrivalPlan('horizon', { ...base, timing: { cruiseSpeed: Math.max(6, 14 * probe.duration / VISIT_APPROACH_S) } })
  const depart = arrival.duration * VISIT_DEPART_SLOWER
  return { arrival, approach: arrival.duration, pause: VISIT_PAUSE_S, depart, total: arrival.duration + VISIT_PAUSE_S + depart }
}

/** The craft's pose at `t` seconds into the flight, in the observer's frame (unbent). */
export function sampleOpalVisit(plan: OpalVisitPlan, t: number, out = emptySample()) {
  if (t <= plan.approach) return plan.arrival.sample(t, out)
  if (t <= plan.approach + plan.pause) {
    plan.arrival.sample(plan.approach, out)
    // A gentle bob, windowed so its height and its speed are zero at both ends of the pause: the
    // craft settles into it from the approach and leaves it for the departure without a step.
    const k = (t - plan.approach) / plan.pause
    const window = Math.sin(Math.PI * k) ** 2
    out.y += Math.sin((t - plan.approach) * 1.1) * 0.45 * window
    return out
  }
  // Back out along the approach, turning nose first over the first moments.
  const u = Math.min(1, (t - plan.approach - plan.pause) / plan.depart)
  plan.arrival.sample(plan.approach * (1 - u), out)
  const turn = Math.min(1, u / 0.15)
  out.yaw += Math.PI * turn * turn * (3 - 2 * turn)
  out.vx = -out.vx; out.vz = -out.vz
  return out
}

export function createOpalVisit(o: OpalVisitOptions): System {
  let stage: Stage = 'waiting'
  let settled = 0, prepared = 0, t = 0
  let craft: Craft | null = null
  let plan: OpalVisitPlan | null = null
  const sample = emptySample()
  const origin = new THREE.Vector3()
  const bent = { x: 0, y: 0, z: 0 }
  const R = defaultPlanetRadius()
  const view = new THREE.Vector3()
  const show = () => {
    // The observer frame is bent onto the world's curve about the arrival site, then placed there.
    bendPoint(R, sample.x, sample.y, sample.z, bent)
    craft!.object.position.set(origin.x + bent.x, origin.y + bent.y, origin.z + bent.z)
  }

  let ended = false
  const remove = () => {
    if (craft) {
      craft.object.removeFromParent()
      craft.dispose()
      craft = null
      o.hold?.(false)
    }
    stage = 'done'
    if (!ended) { ended = true; o.onEnd?.() }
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
      // The flight is planned around the player's feet, as the studies plan around their observer.
      origin.set(p.x, p.y - EYE, p.z)
      plan = planOpalVisit(o.choice, { x: hover.x - origin.x, y: hover.y - origin.y, z: hover.z - origin.z, yaw: hover.yaw })
      craft = built
      craft.object.name = 'ufo-studies-visit'
      // Not here yet: the shaders build behind a discarded hull, far out on the approach.
      sampleOpalVisit(plan, 0, sample)
      show()
      craft.setPresence(0, 1, 0)
      o.game.scene.add(craft.object)
      o.hold?.(true)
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
      sampleOpalVisit(plan, t, sample)
      show()
      craft.object.rotation.set(sample.pitch, sample.yaw, sample.roll, 'YXZ')
      craft.object.scale.setScalar(sample.scale)
      craft.setPresence(sample.presence, sample.dissolve, sample.glow)
      craft.update(dt)
      if (t >= plan.total) remove()
    },
    dispose: remove,
  }
}

/** For tests: the stage a visit is in, read through its system's behaviour. */
export type { Stage as OpalVisitStage }
