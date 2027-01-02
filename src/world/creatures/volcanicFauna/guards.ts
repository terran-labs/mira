import type * as THREE from 'three/webgpu'
import { faunaRange, faunaShield, faunaShieldBounce } from '../../../../shared/faunaParams'
import type { Game } from '../../../core/Game'
import { DISTURBANCE_LASER, forEachActiveShot, onDisturbance } from '../../disturbance'
import { deflectVehicle, type WorldPerson } from '../../people'
import { registerWildlifeSource } from '../../wildlifeRegistry'
import { absorbCreatureShieldLaser, absorbCreatureShieldShot, createCreatureShieldState,
  createShieldBounce, stepCreatureShield, type ShieldActor } from '../shield'
import { CreatureShieldVisual } from '../shieldVisual'
import type { ShieldEllipsoid } from '../worldFauna/batch'

export interface Resident {
  root: THREE.Group
  bounds: ShieldEllipsoid
  moth: boolean
  /** Tiny creatures yield and scatter out of vehicles' way instead of bouncing them. */
  yields?: boolean
}

export function guardResidents(game: Game, residents: Resident[], size: number, mobile: boolean, looks: () => number) {
  const guards = guardBodies(game, residents, size, mobile)
  const unregister = registerWildlifeSource(visit => {
    if (!faunaRange.value) return
    for (let i = 0; i < residents.length; i++) {
      const actor = guards.actors[i], moth = residents[i].moth
      visit(actor.x, actor.y, actor.z, actor.radius, moth ? 1 : 3, moth ? 'cinder-moth' : 'basalt-tortoise',
        moth ? 'Cinder moths' : 'Basalt tortoises', true, moth ? 0 : looks())
    }
  })
  return { ...guards, dispose() { unregister(); guards.dispose() } }
}

/** The same contact field protects the singer. It maintains its own
 * wildlife entry so Search can find its home before the first frame. */
export function guardBodies(game: Game, residents: (Pick<Resident, 'bounds' | 'root'> & { yields?: boolean })[], size: number, mobile: boolean) {
  const shields = residents.map(({ root, bounds, yields }) => {
    const actor: ShieldActor = { x: 0, y: 0, z: 0, radius: bounds.radius, naturalEscape: Boolean(yields) }
    return { root, bounds, actor, yields: Boolean(yields), state: createCreatureShieldState(), pulse: 0,
      visual: undefined as CreatureShieldVisual | undefined }
  })
  const bounce = createShieldBounce(), cooldown = new Map<number, number>()
  const pool = [new CreatureShieldVisual(game.scene)]
  pool[0].resetForPool()
  let now = 0, step = 0, warmed: CreatureShieldVisual | undefined
  const unhear = onDisturbance((x, y, z, radius, _source, kind) => {
    if (!faunaShield.value || game.isPaused || kind !== DISTURBANCE_LASER) return
    for (const { root, state, actor, yields } of shields) {
      if (root.visible && !yields) absorbCreatureShieldLaser(state, actor, x, y, z, radius, now, size)
    }
  })
  const shot = (x: number, y: number, z: number, vx: number, vy: number, vz: number) => {
    for (const { root, state, actor, yields } of shields) {
      if (root.visible && !yields) absorbCreatureShieldShot(state, actor, x, y, z, vx, vy, vz, step, now, size)
    }
  }
  function update(dt: number, seconds: number, vehicles: readonly WorldPerson[], tile: THREE.Vector3) {
    now = seconds
    step = dt
    for (const { root, actor, bounds, yields } of shields) {
      actor.x = root.position.x + bounds.offsetX * Math.cos(root.rotation.y)
      actor.z = root.position.z - bounds.offsetX * Math.sin(root.rotation.y)
      actor.y = root.position.y + bounds.offsetY
      if (yields) actor.naturalEscape = true
    }
    if (faunaShield.value && dt > 0) forEachActiveShot(shot)
    for (const field of shields) {
      const { root, actor, bounds, state, yields } = field
      if (!yields && root.visible && !actor.naturalEscape && faunaShield.value && dt > 0) {
        if (stepCreatureShield(state, actor, vehicles, now, faunaShieldBounce.value, bounce, undefined, cooldown, size)) {
          deflectVehicle(bounce.vehicleId, bounce.vx, bounce.vy, bounce.vz, bounce.wx, bounce.wy, bounce.wz)
        }
        if (state.pulseSeq > field.pulse && !field.visual) {
          field.visual = pool.pop() ?? new CreatureShieldVisual(game.scene)
          field.visual.activateFromPool()
        }
        field.pulse = state.pulseSeq
        if (!field.visual) continue
        field.visual.update(dt, now, state, actor.x + tile.x, actor.y, actor.z + tile.z,
          bounds.rx, bounds.ry, bounds.rz, root.rotation.y, mobile)
        if (field.visual.mesh.visible) continue
      }
      field.pulse = state.pulseSeq
      if (field.visual) {
        field.visual.resetForPool()
        pool.push(field.visual)
        field.visual = undefined
      }
    }
    if (cooldown.size > 32) for (const [id, at] of cooldown) if (now - at > 10) cooldown.delete(id)
  }
  return {
    actors: shields.map(s => s.actor),
    update,
    *warm() {
      warmed = pool[0]
      if (warmed) {
        warmed.prepareForWarm(game.camera)
        yield warmed.mesh
      }
    },
    finishWarm() {
      warmed?.resetForPool()
      warmed = undefined
    },
    dispose() {
      unhear()
      for (const field of shields) field.visual?.dispose()
      for (const visual of pool) visual.dispose()
      pool.length = shields.length = 0
      cooldown.clear()
    },
  }
}
