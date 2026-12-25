/**
 * Who has the portal gun on their rack (#1075). It is not open to every player yet.
 *
 * A player who is offered it has it in their gear without a setting to find, and can put it away
 * with `gear.portalGun`. For everyone else that setting is hidden and does nothing: no rack place,
 * key, touch button or help line reaches the tool. This is only about the tool. Portals that
 * stand are drawn for every player and carry every player who drives into one (the owner,
 * 23 December 2026). The same on beta and production (#680).
 */
import { defineParam, params } from '../../../shared/params'
import { VEHICLE_ACCESS_EVENT, hasCreatorAccess } from '../../vehicles/available'
import { portalAllowed, showPortalSettings } from './params'

// Whoever has the tool can see why a room refuses it, and a host among them can change that.
showPortalSettings(hasCreatorAccess)

/** The player's own choice to carry the tool. It counts only for a player who is offered it. */
export const portalGunInGear = defineParam<boolean>({
  id: 'gear.portalGun',
  label: 'Portals in my gear',
  group: 'Input',
  scope: 'client',
  default: true,
  get hidden() { return !hasCreatorAccess() },
})

/** Whether the portal gun is on this player's rack right now. */
export function portalGunOffered(): boolean {
  return portalAllowed.value && portalGunInGear.value && hasCreatorAccess()
}

/** Call `changed` whenever `portalGunOffered` may have a new answer. Returns the unsubscribe. */
export function onPortalGunOffered(changed: () => void): () => void {
  const unparam = params.onChange((id) => { if (id === portalAllowed.def.id || id === portalGunInGear.def.id) changed() })
  const target = globalThis as { addEventListener?: (type: string, fn: () => void) => void; removeEventListener?: (type: string, fn: () => void) => void }
  target.addEventListener?.(VEHICLE_ACCESS_EVENT, changed)
  return () => { unparam(); target.removeEventListener?.(VEHICLE_ACCESS_EVENT, changed) }
}
