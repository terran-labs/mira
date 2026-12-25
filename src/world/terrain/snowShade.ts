/**
 * What colour snow is in the shade of this world. Alpine's granite country gives its shaded snow a nearly grey light;
 * everywhere else shaded snow takes the sky's own blue. The ground draws its snow with this light (material.ts), and a
 * white coat beside that snow is held to the same blue (coatLight.ts, #1065), so the two never part.
 */
import { renderGroup, uniform } from 'three/tsl'

type Light = readonly [number, number, number]
const GRANITE: Light = [0.027, 0.031, 0.036]
const SKY: Light = [0.055 * 0.45, 0.125 * 0.45, 0.25 * 0.45]

/** The faint light that shaded snow gives off, linear. */
export const snowShadeLight = (granitic: boolean): Light => granitic ? GRANITE : SKY

/** The most blue shaded snow has, as a share of its red. No limit where it takes the sky's own blue. */
export const snowShadeBlue = (granitic: boolean): number => granitic ? GRANITE[2] / GRANITE[0] : 1e3

const here = { blue: snowShadeBlue(false) }
/** Set with the ground whenever a world is entered. A value, so no shader is built for it. */
export function setSnowShade(granitic: boolean): void { here.blue = snowShadeBlue(granitic) }
export const snowShadeBlueNode = uniform(here.blue).setGroup(renderGroup).onRenderUpdate(() => here.blue)
