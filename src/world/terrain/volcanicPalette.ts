/**
 * Fire and the older Obsidian worlds share the same pigments. Store sRGB here
 * so the canvas atlas and the meshes start with identical paint. Three converts
 * hex to linear light for vertices. Only the roots pick up local soil colour.
 */
export const volcanicInk = {
  coal: 0x211c19,
  basalt: 0x322a26,
  ironwood: 0x44332b,
  umber: 0x594137,
  bark: 0x695044,
  ash: 0x77655a,
  olive: 0x494536,
  sage: 0x736a50,
  bronze: 0x917055,
  patina: 0xa58161,
  oxblood: 0x612d27,
  rust: 0x923e30,
  russet: 0xa65337,
  copper: 0xb66542,
  brass: 0xc88350,
  ember: 0xdb9558,
  amber: 0xeab16b,
} as const

const p = volcanicInk
export const volcanicBlooms = [p.copper, p.rust, p.brass, p.russet, p.ember] as const

// Linear RGB multipliers for the two materials, including the baked tree views.
// Use one emission colour. Vary intensity with the area each species lights.
export const volcanicLight = {
  emission: [1, 0.34, 0.095],
  transmission: [1, 0.63, 0.34],
  rim: [0.095, 0.058, 0.033],
  frondShade: [0.86, 0.67, 0.54],
  blade: 0.2,
  bloom: 0.42,
  glass: 0.3,
  canopy: 0.56,
  /** How far a plant's side at night takes the warm light the ground throws back (#1317). One share for Fire's trees and its glass plants. */
  nightBounce: 0.55,
} as const
