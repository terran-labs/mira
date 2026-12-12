/**
 * The two published contracts the motion, behaviour, tractor beam and sound studies read
 * (issue #630): the Craft and its anchors, and the lab page's study mount.
 */
import type { Craft } from '../craft/types'

export type { Vec3, CraftClassId, CraftStyleId, CraftLight, HullEnvelope, CraftAnchors, Craft } from '../craft/types'
export type { UfoLabContext, UfoLabMount, UfoLabSlot, UfoLabStudy, UfoLabViews } from '../../../dev/theLab/ufoStudiesMounts'

/** What motion, behaviour and sound read from a craft: the published Craft, less its styling. */
export type CraftLike = Pick<Craft, 'classId' | 'seed' | 'scale' | 'object' | 'anchors' | 'update' | 'dispose' | 'setPresence' | 'setLightLevels' | 'setFormation'>
