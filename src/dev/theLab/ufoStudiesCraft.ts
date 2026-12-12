/**
 * Gives the motion, behaviour and tractor beam studies real generated craft in place of their
 * stand-ins (#630). The studies name a craft by choice id; `CRAFT_CHOICES` in the motion
 * files says which class, form, size and style that is, so they move exactly what the
 * workbench builds. Loaded through `import.meta.glob`, so the page still builds without the
 * motion files.
 */
import { generateCraft, type Craft, type CraftClassId, type CraftStyleId } from '../../world/ufo/craft'

interface Choice { classId: CraftClassId; form: string; scale: number; style: CraftStyleId }
interface ChoicesModule {
  CRAFT_CHOICES?: Record<string, Choice>
  noseForward?: <T extends Craft>(craft: T) => unknown
  setCraftFactory?: (f: (id: string, seed: number) => unknown) => void
}

const CHOICES = import.meta.glob<ChoicesModule>('../../world/ufo/motion/craftChoices.ts')

/** Install the real craft for the studies. Resolves false when the motion files are absent. */
export async function useRealCraftInStudies(): Promise<boolean> {
  const load = Object.values(CHOICES)[0]
  if (!load) return false
  const mod = await load()
  const choices = mod.CRAFT_CHOICES
  const noseForward = mod.noseForward
  if (!mod.setCraftFactory || !choices || !noseForward) return false
  mod.setCraftFactory((id, seed) => {
    const r = choices[id] ?? choices.saucer
    const craft = generateCraft({ classId: r.classId, form: r.form, seed, scale: r.scale, style: r.style, lod: 0 })
    // Motion faces -Z at yaw 0; the generator builds noses on +X. The carrier turns it so a
    // cigar or triangle flies nose first. A study also reads the choice id.
    return Object.assign(noseForward(craft) as object, { id })
  })
  return true
}
