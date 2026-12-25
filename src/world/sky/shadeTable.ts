/**
 * When the sky reads the shade table (sky.shadeTable, issue 954).
 *
 * At High and above every sky pixel's own march asks, step by step, whether a mountain or a cloud stands
 * between that air and the sun (sky.limbShafts, atmoNodes.ts). The levels below leave that out, so a step
 * across the line lit up the whole side of the sky the mountains had been shading. The table keeps the shade
 * there: one 192x108 march over the sky's directions, read once a pixel by a sky that marches its own light,
 * and at no cost a pixel by a sky already drawn from the sky-view table, which takes the shade in its own march
 * (SkyViewLut.ts has both). On a drive either is redrawn a quarter a frame.
 *
 * It belongs to the painted deck's sky: with sky.paintedDeck or sky.shadeTable at 0 nothing here is above 0,
 * so no table is made, no land shadow is swept for it and the shader is the shipped one.
 */
import { paintedDeckLook } from './paintedDeck'
import { skyShadeTable } from './skyParams'
import { volcanicSky } from '../weather/volcanicSky'

/**
 * Whether graphs built now hold the table. Read as a graph is built, and changed only behind the settings veil
 * (core/quality.ts). Never under a volcanic sky, which has a deck of its own in the painted one's place.
 */
export function shadeTableBuilt(): boolean { return paintedDeckLook() > 0 && skyShadeTable.value > 0 && !volcanicSky() }

/**
 * The table's strength this frame. 0 where the sky's own steps take the shade (`ownSteps`), so no air is ever
 * shaded twice: a level step hands the shade from one to the other whole, on one frame. `sunUp` is the ramp
 * sky.limbShafts has, 0 with the sun down or no air.
 */
export function shadeTableStrength(ownSteps: boolean, sunUp: number): number {
  return shadeTableBuilt() && !ownSteps ? Math.min(1, skyShadeTable.value) * sunUp : 0
}

/**
 * Whether the land's shadow in the sky (weather/skyShade.ts) is brought up to date this frame: for the sky's own
 * steps or for the table, and once ahead of the first need of the table. The first sweep is the whole of it in one
 * call, so it is made as soon as the sky is, under the entry's cover, and not at the first dawn in play.
 */
export function skyShadeWanted(ownSteps: number, table: number, sweeps: number, air: boolean): boolean {
  return ownSteps > 0 || table > 0 || (air && sweeps === 0 && shadeTableBuilt())
}
