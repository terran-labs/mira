/**
 * Gives the motion, behaviour and tractor beam studies real generated craft in place of their
 * stand-ins (#630). The studies ask for a craft by stand-in id and seed; this maps each id to
 * a class, form, size and style from the generator, so they move exactly what the workbench
 * builds. Loaded through `import.meta.glob`, so the page still builds without the motion files.
 */
import { generateCraft, type CraftClassId, type CraftStyleId } from '../../world/ufo/craft'

type StandInId = 'saucer' | 'orb' | 'pyramid' | 'monolith' | 'capsule' | 'formation'

/** The stand-in each study names, as a generated craft. Sizes match the stand-ins'. */
const REAL: Record<StandInId, { classId: CraftClassId; form: string; scale: number; style: CraftStyleId }> = {
  saucer: { classId: 'saucer', form: 'domed', scale: 18, style: 'pearl-liquid-metal' },
  orb: { classId: 'orb', form: 'single', scale: 3, style: 'pure-light' },
  pyramid: { classId: 'pyramid', form: 'square', scale: 60, style: 'weathered-stone' },
  monolith: { classId: 'monolith', form: 'seed', scale: 320, style: 'weathered-stone' },
  capsule: { classId: 'capsule', form: 'tic-tac', scale: 12, style: 'pearl-liquid-metal' },
  formation: { classId: 'orb', form: 'formation', scale: 40, style: 'pure-light' },
}

const STANDINS = import.meta.glob<{ setCraftFactory?: (f: (id: StandInId, seed: number) => unknown) => void }>('../../world/ufo/motion/standins.ts')

/** Install the real craft for the studies. Resolves false when the motion files are absent. */
export async function useRealCraftInStudies(): Promise<boolean> {
  const load = Object.values(STANDINS)[0]
  if (!load) return false
  const mod = await load()
  if (!mod.setCraftFactory) return false
  mod.setCraftFactory((id, seed) => {
    const r = REAL[id]
    const craft = generateCraft({ classId: r.classId, form: r.form, seed, scale: r.scale, style: r.style, lod: 0 })
    // A stand-in also carries its id; the real craft already has form and every hook.
    return Object.assign(craft, { id })
  })
  return true
}
