import { newTrucks } from '../../shared/previewParams'
import { creatorKey } from '../core/creatorKey'
import type { VehicleKind } from './index'

/**
 * The one switch for vehicles that are built but not offered. The owner hid the tank on
 * 16 November 2026: "It's just not good enough to be playable." Set TANK_AVAILABLE to true
 * and it returns everywhere: the vehicle picker, the warm-up queue, the Vehicles card's Tank
 * group, About, and remote tanks drawn as tanks. Its source stays in src/vehicles/Tank.ts.
 *
 * While it is hidden, every route to a tank lands in the buggy instead: a saved choice, a
 * rejoin snapshot, ?vehicle=tank, and a tank announced by an older client in the same room
 * (drawn as a buggy in that player's colours).
 */
export const TANK_AVAILABLE = false

/** Fired on window when session role changes vehicle picker eligibility. */
export const VEHICLE_ACCESS_EVENT = 'mira:vehicle-access'

/**
 * Room-verified admin role for the current multiplayer session:
 *   true  = room confirmed role === 'creator'
 *   false = connected to a room without creator role
 *   null  = offline / not yet welcomed in a room (falls back to local key presence)
 */
let roomCreatorRole: boolean | null = null

export function setCreatorSession(isCreator: boolean | null): void {
  if (roomCreatorRole === isCreator) return
  roomCreatorRole = isCreator
  try { globalThis.dispatchEvent?.(new Event(VEHICLE_ACCESS_EVENT)) } catch { /* no window */ }
}

/** Whether the local player currently holds an authenticated admin/creator session. */
export function hasCreatorAccess(): boolean {
  if (roomCreatorRole !== null) return roomCreatorRole
  return creatorKey() !== null
}

/** The same eligibility applies to tuning controls in every settings surface. */
export function canShowProjectSetting(id: string): boolean {
  return !id.startsWith('rey.') || hasCreatorAccess()
}

/** Whether the local player currently has admin access to early-access trucks in the switcher. */
export function hasCreatorTruckAccess(): boolean {
  return hasCreatorAccess()
}

/**
 * Whether a vehicle kind may be built or rendered in this build (including remote players in a
 * shared room). Read live from the vehicles.newTrucks truck setting.
 */
export function isVehicleAvailable(kind: string): boolean {
  // Rey is a character, independent of the public truck preference. Peers still render him.
  if (kind === 'cyber' || kind === 'omega') return newTrucks.value > 0
  return kind !== 'tank' || TANK_AVAILABLE
}

/**
 * Whether the local player may pick this vehicle from the Vehicle Switcher or Game card.
 * Omega (#451, #482) and Cyber (#450) are open to all players together whenever the
 * vehicles.newTrucks truck setting is enabled. The owner opened Cyber on 16 December 2026: "Add it in
 * right next to the Omega for all players." Rey (#459) remains restricted to authenticated admins
 * while regular players still render an admin's remote Rey in shared rooms. Tracks stays lab-only
 * through `labOnly` in ./configs, not here.
 */
export function isVehicleSelectable(kind: string): boolean {
  if (kind === 'rey') return isVehicleAvailable(kind) && hasCreatorTruckAccess()
  return isVehicleAvailable(kind)
}

/**
 * Resolve the initial local vehicle from `?vehicle=...` and saved choice while enforcing
 * `isVehicleSelectable` so non-admin players cannot spawn admin-only vehicles (e.g. `?vehicle=rey`).
 */
export function resolveInitialVehicleKind(requested: string | null | undefined, savedKind: string | null | undefined): VehicleKind {
  if (requested && isVehicleSelectable(requested)) return requested as VehicleKind
  if (savedKind && isVehicleSelectable(savedKind)) return savedKind as VehicleKind
  return 'buggy'
}
