/** Keep star radiance steady at the eye when ground exposure changes in vacuum. */
export function starRadiance(stars: number, night: number, air: number, exposure: number) {
  return stars * (night * air + (1 - air) / exposure)
}

/** Hemisphere illumination from unresolved stars and reflected sunlight. */
export function nightAmbient(starlight: number, moon: number, intensity: number, visibleBody: number) {
  return starlight + moon * intensity * 0.04 * (0.08 + 0.92 * visibleBody)
}
