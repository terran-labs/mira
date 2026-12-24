/**
 * The craft the motion, behaviour and tractor studies can show, by the generator's own class
 * names (src/world/ufo/craft/types.ts). Each names a class, a form, a size and a style. The UFO
 * Studies page builds the real craft from this table and installs it with `setCraftFactory`
 * (src/dev/theLab/ufoStudiesCraft.ts); the studies ask `makeCraft` for one by choice id.
 */
import type { CraftClassId, CraftLike, CraftStyleId } from './contract'

export const CRAFT_CHOICES = {
  orb: { classId: 'orb', form: 'single', scale: 3, style: 'pure-light', label: 'Orb of light (3 m)' },
  formation: { classId: 'orb', form: 'formation', scale: 40, style: 'pure-light', label: 'Lights in formation (40 m)' },
  saucer: { classId: 'saucer', form: 'domed', scale: 18, style: 'pearl-liquid-metal', label: 'Saucer, domed (18 m)' },
  lens: { classId: 'lens', form: 'gimbal', scale: 20, style: 'pearl-liquid-metal', label: 'Lens with halo, the Gimbal shape (20 m)' },
  capsule: { classId: 'capsule', form: 'tic-tac', scale: 12, style: 'pearl-liquid-metal', label: 'Capsule, the Tic Tac (12 m)' },
  jellyfish: { classId: 'jellyfish', form: 'bell', scale: 14, style: 'veiled-glass', label: 'Jellyfish (14 m)' },
  // The three shapes the studies offer now (#630), in their opalescent whites.
  triangle: { classId: 'triangle', form: 'black-triangle', scale: 60, style: 'opal-pearl-shell', label: 'Triangle (60 m)' },
  pyramid: { classId: 'pyramid', form: 'square', scale: 60, style: 'opal-facets', label: 'Pyramid (60 m)' },
  boomerang: { classId: 'triangle', form: 'boomerang', scale: 60, style: 'opal-satin-sweep', label: 'Boomerang (60 m)' },
  cigar: { classId: 'cigar', form: 'cigar', scale: 80, style: 'pearl-liquid-metal', label: 'Cigar (80 m)' },
  corona: { classId: 'corona', form: 'ring', scale: 300, style: 'obsidian-mirror', label: 'Corona ring (300 m)' },
  monolith: { classId: 'monolith', form: 'lantern', scale: 320, style: 'weathered-stone', label: 'Monolith shell (320 m)' },
  cloudship: { classId: 'cloudship', form: 'cloudship', scale: 900, style: 'obsidian-mirror', label: 'Cloud ship (900 m)' },
} as const satisfies Record<string, { classId: CraftClassId; form: string; scale: number; style: CraftStyleId; label: string }>

export type CraftChoiceId = keyof typeof CRAFT_CHOICES
export const CRAFT_CHOICE_IDS = Object.keys(CRAFT_CHOICES) as CraftChoiceId[]
/**
 * The craft the studies offer (#630). The owner, 16 December 2026: "The black triangle, the pyramid
 * and the boomerang are all super fun shapes. Throw out the rest for now." The rest stay in the
 * table so earlier links and tests still resolve; a link naming one opens on the triangle.
 */
export const ACTIVE_CRAFT_CHOICE_IDS: readonly CraftChoiceId[] = ['triangle', 'pyramid', 'boomerang']
export const CRAFT_CHOICE_LABELS = Object.fromEntries(CRAFT_CHOICE_IDS.map(id => [id, CRAFT_CHOICES[id].label])) as Record<CraftChoiceId, string>

/** A craft as a study holds it: the published Craft's motion side, and the choice it was made for. */
export interface StudyCraft extends CraftLike {
  readonly id: CraftChoiceId
  readonly form: string
}

export { noseForward } from './forward'

export type CraftFactory = (id: CraftChoiceId, seed: number) => StudyCraft
let factory: CraftFactory | undefined
/** The page installs the generator here before any study mounts. */
export function setCraftFactory(f: CraftFactory): void { factory = f }
export function makeCraft(id: CraftChoiceId, seed: number): StudyCraft {
  if (!factory) throw new Error('UFO studies: no craft factory installed (src/dev/theLab/ufoStudiesCraft.ts installs generateCraft)')
  return factory(id, seed)
}

/** Half the craft's greatest extent, metres. */
export function halfSizeOf(c: CraftLike): number {
  return Math.max(0.5, c.scale / 2)
}
