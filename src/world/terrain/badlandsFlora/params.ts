/** What the Badlands' plants may cost (#864). Each graphics level sets both (PRESET_TABLE, src/core/quality.ts). */
import { defineParam } from '../../../../shared/params'

export const badlandsFloraTriangles = defineParam<number>({
  id: 'flora.badlandsTriangles', label: 'Badlands plants: most triangles drawn', group: 'Terrain', scope: 'client',
  default: 90000, min: 0, max: 240000, step: 1000,
})
export const badlandsFloraReach = defineParam<number>({
  id: 'flora.badlandsReach', label: 'Badlands plants: distance drawn (scale)', group: 'Terrain', scope: 'client',
  default: 1, min: 0.3, max: 1.5, step: 0.05,
})
