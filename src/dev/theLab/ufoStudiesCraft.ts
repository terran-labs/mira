/**
 * Gives the motion, behaviour and tractor beam studies real generated craft in place of their
 * stand-ins (#630). The studies name a craft by choice id; `CRAFT_CHOICES` in the motion
 * files says which class, form, size and style that is, so they move exactly what the
 * workbench builds. Loaded through `import.meta.glob`, so the page still builds without the
 * motion files.
 */
import { generateCraft, type CraftClassId, type CraftStyleId } from '../../world/ufo/craft'

interface Choice { classId: CraftClassId; form: string; scale: number; style: CraftStyleId }
interface StandinsModule {
  CRAFT_CHOICES?: Record<string, Choice>
  setCraftFactory?: (f: (id: string, seed: number) => unknown) => void
}

const STANDINS = import.meta.glob<StandinsModule>('../../world/ufo/motion/standins.ts')

/** Install the real craft for the studies. Resolves false when the motion files are absent. */
export async function useRealCraftInStudies(): Promise<boolean> {
  const load = Object.values(STANDINS)[0]
  if (!load) return false
  const mod = await load()
  const choices = mod.CRAFT_CHOICES
  if (!mod.setCraftFactory || !choices) return false
  mod.setCraftFactory((id, seed) => {
    const r = choices[id] ?? choices.saucer
    const craft = generateCraft({ classId: r.classId, form: r.form, seed, scale: r.scale, style: r.style, lod: 0 })
    // A study also reads the choice id; the real craft already has its form and every hook.
    return Object.assign(craft, { id })
  })
  return true
}
