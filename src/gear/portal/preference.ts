/**
 * Keeps the player's gateway gun choice (`gear.gatewayGun`, #1038) on this device, the way the
 * saved hand (ui/TouchPreferences.ts) is kept.
 */
import { params } from '../../../shared/params'
import { localStore } from '../../core/safeStorage'
import { gatewayGunOffered } from './params'

const KEY = 'mira.gear.gatewayGun'

/** Restore the saved choice, then save it whenever it changes. Returns the unsubscribe. */
export function persistGatewayGun(): () => void {
  try { const saved = localStore()?.getItem(KEY); if (saved != null) params.set(gatewayGunOffered.def.id, saved === '1') } catch { /* Storage is optional. */ }
  return params.onChange((id) => {
    if (id !== gatewayGunOffered.def.id) return
    try { localStore()?.setItem(KEY, gatewayGunOffered.value ? '1' : '0') } catch { /* Storage is optional. */ }
  })
}
