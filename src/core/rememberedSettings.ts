/**
 * Personal settings that survive a reload (#975). The owner, 23 December 2026, asked which Mira
 * should remember: "Mute music and all volumes, Camera settings, Touch control settings, Bots may
 * play with me".
 *
 * The module that defines a setting names it here straight after, so the stored value is in place
 * before anything reads it: no blip of music on a muted visit, no jump in the camera.
 *
 * Only a value the player moved off its default is stored, and it is dropped when it equals the
 * default again, so a later change of a default reaches everyone who never touched the setting.
 * Only 'local' changes count: a preset or the room is not the player choosing. Storage may be
 * blocked or full; then the setting works for this visit only.
 */
import { params, type Param, type ParamValue } from '../../shared/params'
import { localStore } from './safeStorage'

export const rememberedKey = (id: string): string => `mira.setting.${id}`

const remembered = new Set<string>()

function read(id: string): unknown {
  try { return JSON.parse(localStore()?.getItem(rememberedKey(id)) ?? 'null') } catch { return null }
}
function write(id: string, value: ParamValue, isDefault: boolean): void {
  try {
    if (isDefault) localStore()?.removeItem(rememberedKey(id))
    else localStore()?.setItem(rememberedKey(id), JSON.stringify(value))
  } catch { /* Kept for this visit only. */ }
}

params.onChange((id, value, source) => {
  if (source === 'local' && remembered.has(id)) write(id, value, value === params.get(id)?.def.default)
})

/** Restore each setting's stored value, then keep it stored. A stored value of the wrong type is ignored. */
export function rememberSettings(settings: readonly Param<any>[]): void {
  for (const setting of settings) {
    const { id, default: fallback } = setting.def
    const saved = read(id)
    if (typeof saved === typeof fallback) {
      params.set(id, saved, 'preset')
      // Clamped onto the default, or the default has since moved to this value: nothing to keep.
      if (setting.value === fallback) write(id, fallback, true)
    }
    remembered.add(id)
  }
}
