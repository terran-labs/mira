/**
 * What this world's ground does to the look of an animal on it (#1065). Set with the ground whenever a world is entered,
 * and all of it values, so no shader is built for them.
 *
 * COLOUR IN SHADE. Alpine's granite country gives its shaded snow a nearly grey light; everywhere else shaded snow takes
 * the sky's own blue. The ground draws its snow with this light (material.ts), and a white coat beside that snow is held
 * to the same blue (coatLight.ts), so the two never part. A desert's sand is as pale as a cream coat and throws hardly
 * any blue back, so there a coat is held to the blue the sand has in that light. No other ground is both pale and warm,
 * and none has a limit.
 *
 * BRIGHTNESS. How much of the night's light the ground throws back at what stands on it: all that snow would, or as
 * much less as this world's ground is darker than snow. Over the snow line it is snow, and that line is where the
 * ground draws it at this moment: a player may move it, or take the snow away, in the middle of play.
 */
import * as THREE from 'three/webgpu'
import { mix, renderGroup, smoothstep, uniform } from 'three/tsl'
import { groundAlbedo } from '../lightRig'
import { zoneSnowLine, zoneSnowOn } from './elevationZonesShader'
import { paletteFor } from './palettes'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL node
type Light = readonly [number, number, number]
const GRANITE: Light = [0.027, 0.031, 0.036]
const SKY: Light = [0.055 * 0.45, 0.125 * 0.45, 0.25 * 0.45]

/** The faint light that shaded snow gives off, linear. */
export const snowShadeLight = (granitic: boolean): Light => granitic ? GRANITE : SKY

const tone = new THREE.Color(), luminance = (c: THREE.Color) => 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b
/** Glacial's ground, on which the night's light from below was set: what counts as snow. */
const SNOW = luminance(groundAlbedo(4, tone))
/** Ground brighter than this is snow or sand. Grass, soil and rock are all darker. */
const PALE = 0.4

/** How bright a world's bare ground is, as a share of snow. */
export const groundBrightness = (look: number): number => Math.min(1, luminance(groundAlbedo(look, tone)) / SNOW)

/** The most blue a pale coat has in shade here, as a share of its red. No limit where shade is as blue as the sky. */
export function shadeBlue(look: number, granitic: boolean): number {
  if (granitic) return GRANITE[2] / GRANITE[0]
  const pale = luminance(groundAlbedo(look, tone)) > PALE, { r, b } = tone.setHex(paletteFor(look).groundLight)
  return pale && b < r ? SKY[2] / SKY[0] * b / r : 1e3
}

/** Until a world is entered: snow, and no limit. */
const here = { blue: 1e3, bright: 1, top: 0, line: 1e6 }
/**
 * `top` is the height, in metres, that the snow line is a share of where a world's snow lies by zones (elevationZonesShader.ts),
 * or nothing. `line` is the height snow is drawn from without them, or a huge number where there is none.
 */
export function setGroundShade(look: number, granitic: boolean, top: number, line: number): void {
  here.blue = shadeBlue(look, granitic)
  here.bright = groundBrightness(look)
  here.top = top
  here.line = line
}
/** The height the ground draws its snow from now. */
export const snowFrom = (): number => here.top > 0 && zoneSnowOn.value > 0.5 ? here.top * zoneSnowLine.value : here.line
const live = (value: () => number): N => uniform(value()).setGroup(renderGroup).onRenderUpdate(value)
export const shadeBlueNode: N = live(() => here.blue)
const brightNode: N = live(() => here.bright), snowFromNode: N = live(snowFrom)

/** How bright the ground is at this height, as a share of snow: bare below the snow line, snow over it. */
export const brightnessAt = (height: N, bare: N, from: N): N => mix(bare, 1, smoothstep(-25, 10, height.sub(from)))
export const groundBrightnessAt = (height: N): N => brightnessAt(height, brightNode, snowFromNode)
