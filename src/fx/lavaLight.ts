/**
 * The lava's own light as its shader takes it, worked out once a frame: the melt by heat, the cooled crust, the crust at
 * the bank and the distant sea. The lava itself (material.ts) and the ring's picture of a lava world (world/arch/FarView.ts)
 * both ask here. Plain numbers, no renderer.
 */
type Three = [number, number, number]

/** The lava's settings that its light depends on (params.ts). */
export interface LavaValues { red: number; green: number; blue: number; glow: number; crust: number; crustGlow: number }

export interface LavaLight { hot: Three; white: Three; amber: Three; crustFloor: Three; bankCrust: Three; far: Three }
export const emptyLavaLight = (): LavaLight => ({ hot: [0, 0, 0], white: [0, 0, 0], amber: [0, 0, 0], crustFloor: [0, 0, 0], bankCrust: [0, 0, 0], far: [0, 0, 0] })

/**
 * How far the lava is turned down under this exposure, against the world's own by day, as [melt, crust]: it stays orange at
 * night instead of burning out to white, and the crust goes much darker.
 */
export function lavaDims(exposure: number, day: number, out: [number, number] = [1, 1]): [number, number] {
  const over = exposure / Math.max(1e-3, day)
  out[0] = over > 1 ? 1 / (over * 1.15 - 0.15) : 1
  out[1] = over > 1 ? 1 / (over * 2.8 - 1.8) : 1
  return out
}

/** `bank`: the bank crust's colour and the light on it, `sheen` what its glaze adds. `surface`: the look's `far` and `skin` (params.ts). */
export function lavaLight(v: LavaValues, dim: number, crustDim: number, bank: { colour: readonly number[]; light: { x: number; y: number; z: number }; sheen: number }, surface: { far: number; skin: number }, out: LavaLight): LavaLight {
  const melt = v.glow * dim, { hot, white, amber, crustFloor, bankCrust, far } = out
  hot[0] = v.red * melt; hot[1] = v.green * melt; hot[2] = v.blue * melt
  white[0] = melt * 1.2; white[1] = 0.64 * melt * 1.2; white[2] = 0.24 * melt * 1.2
  amber[0] = melt; amber[1] = 0.36 * melt; amber[2] = 0.05 * melt
  const base = crustDim * (0.35 + 0.65 * v.crustGlow), under = v.glow * crustDim
  crustFloor[0] = 0.032 * base + v.red * under * 0.03
  crustFloor[1] = 0.02 * base + v.green * under * 0.03
  crustFloor[2] = 0.022 * base + v.blue * under * 0.03
  bankCrust[0] = bank.colour[0] * bank.light.x * bank.sheen; bankCrust[1] = bank.colour[1] * bank.light.y * bank.sheen; bankCrust[2] = bank.colour[2] * bank.light.z * bank.sheen
  const share = surface.far * (1 - 0.45 * v.crust * surface.skin)
  for (let i = 0; i < 3; i++) far[i] = hot[i] * share
  return out
}
