/**
 * Keeps the player's choice to carry the portal gun (`gear.portalGun`, ./access.ts) on this
 * device, the way the saved hand (ui/TouchPreferences.ts) is kept.
 */
import { params } from '../../../shared/params'
import { localStore } from '../../core/safeStorage'
import { portalGunInGear } from './access'

const KEY = 'mira.gear.portalGun'

/** Restore the saved choice, then save it whenever it changes. Returns the unsubscribe. */
export function persistPortalGun(): () => void {
  try { const saved = localStore()?.getItem(KEY); if (saved != null) params.set(portalGunInGear.def.id, saved === '1') } catch { /* Storage is optional. */ }
  return params.onChange((id) => {
    if (id !== portalGunInGear.def.id) return
    try { localStore()?.setItem(KEY, portalGunInGear.value ? '1' : '0') } catch { /* Storage is optional. */ }
  })
}
