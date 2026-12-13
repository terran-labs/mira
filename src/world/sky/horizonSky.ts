/**
 * The sky's horizon colours this frame (#644), as the fog sees them (Environment.ts): toward the
 * sun, away from it and to the side, and the sun's direction on the ground. A cavern's rock takes
 * its sky light from the horizon its mouth looks at, not from the zenith (rockMaterial.ts).
 * Plain numbers; `valid` is false until a world's sky has run.
 */
export const horizonSky = {
  valid: false,
  toward: [0, 0, 0] as [number, number, number],
  away: [0, 0, 0] as [number, number, number],
  side: [0, 0, 0] as [number, number, number],
  sunX: 1, sunZ: 0,
}

/** The horizon colour seen looking along the ground direction (x, z), into `out`. */
export function horizonToward(x: number, z: number, out: [number, number, number]): [number, number, number] {
  const len = Math.hypot(x, z) || 1
  const c = (x * horizonSky.sunX + z * horizonSky.sunZ) / len
  const t = c > 0 ? c : 0, a = c < 0 ? -c : 0
  for (let i = 0; i < 3; i++) out[i] = horizonSky.side[i] + (horizonSky.toward[i] - horizonSky.side[i]) * t + (horizonSky.away[i] - horizonSky.side[i]) * a
  return out
}
