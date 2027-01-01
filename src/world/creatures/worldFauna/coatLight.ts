/**
 * What an animal's lighting has over three's own (#1065): what the day sky does to a coat of hair, and what the lit
 * ground gives back to every animal at night.
 *
 * BY DAY.
 * Skylight is strongly blue. A cream coat reflects little blue and much red, and what the two have in common is
 * green, so a mountain goat stood in the snow with sage flanks and a turquoise back. Real hair scatters light on
 * from hair to hair and evens that out. So a coat takes the sky's light with no more blue than this world's snow or sand
 * shows in the same shade (snowShade.ts), and with green just under the middle of its red and blue. It keeps its
 * brightness. Alpine's snow is nearly grey, and a desert's sand has no blue to give: a fennec's back is as neutral as
 * its flank. On Glacial shade is as blue as the sky, and so is a white bear in it.
 *
 * Only the sky's light is evened out, only by day and only in air. The sun, the moon, a lamp and a glowing plant light
 * a coat as they light anything, a brown coat stays brown, blue and green paint keep their colour, at night a white
 * bear turns green under a green aurora, and under water a coat is as blue as the bed below it.
 *
 * AT NIGHT. The night has one low light that casts no shadow, and a dim fill (starlightNight.ts). Level snow takes both.
 * A flank turned from that light had only the fill, a seventh of what the snow has, so a polar bear stood nearly black
 * on pale snow. Snow and earth throw their light back up at what stands on them, as they do for a tree's far side
 * (#1056, #1117), so an animal takes that light too, times its own colour, on the side away from the moon. The moonlit
 * side stays as it is, belly line and all. The light is strongest on what is turned half away and falls to less than
 * half over what is turned right away, where the ground lies in the animal's own shadow, so a body keeps its shape. A
 * dark coat stays dark, and where there is no moonlight, as deep in a cave, there is none of this either. Dark ground
 * gives back as much less as it is darker than snow (snowShade.ts): over black glass there is next to nothing.
 *
 * IN THE HEADLIGHTS (#1233). Up to High on a phone and Medium on a computer the player's lamps are no lights in the
 * scene, only a pool of light laid on the ground. The grass and the trees in it are lit by the shared function of
 * poolLight.ts, and so is every animal here: on the side turned to the lamps, in its own colours, so a pupil and a nose
 * stay as dark as they are painted. Where the lamps are real lights that function adds nothing.
 */
import * as THREE from 'three/webgpu'
import { defineParam } from '../../../../shared/params'
import { addPoolHeadlightDiffuse } from '../../../vehicles/effects/poolLight'
import { diffuseColor, luminance, max, mix, normalView, normalWorld, positionViewDirection, positionWorld, renderGroup, smoothstep, uniform, vec3 } from 'three/tsl'
import { NIGHT_SKY_DIR_Y, STARLIGHT_KEY_SHARE } from '../../sky/starlightNight'
import { keyIsSkyU, skyAccessLight } from '../../terrain/caves/skyAccessNodes'
import { groundBrightnessAt, shadeBlueNode } from '../../terrain/snowShade'
import { cameraInWaterNode } from '../../water/daylight'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type N = any // TSL node

/** The most green, as a share of the middle of red and blue, when neither paint nor light has more. Alpine snow in shade measured .98 to .99 (24 December 2026). */
const JUST_UNDER = .97
/** How green a colour is, against the larger of its red and blue: under .8 for any blue sky, over 1 only for what is really green. */
const green = (c: N): N => c.g.div(c.r.max(c.b).max(1e-6))

/**
 * The sky's light on a coat of this paint, evened out as above. `mostBlue` is the most blue it may have here, as a share
 * of its red. `asItIs` is 1 at night and under water, where the light stays what it is.
 */
export function evenSky(skyIn: N, paintIn: N, mostBlue: N, asItIs: N): N {
  // At an outline both are read a little outside the triangle and can fall just under zero, where the last ratio would make one white pixel.
  const sky: N = skyIn.max(0), paint: N = paintIn.max(0)
  const blue: N = sky.b.min(sky.r.mul(mostBlue))
  const most: N = max(JUST_UNDER, green(paint), green(sky.div(paint.max(1e-3)))).mul(sky.r.mul(sky.r.max(blue)).sqrt())
  const kept: N = vec3(sky.r, sky.g.min(most), blue).toVar()
  const even: N = kept.mul(luminance(sky).div(luminance(kept).max(1e-6)))
  // Blue and green paint is what it is.
  const painted: N = smoothstep(1.1, 1.4, paint.g.max(paint.b).div(paint.r.max(1e-3)))
  return mix(even, sky, painted.max(asItIs))
}

/** 0 by day, 1 from the end of dusk to the start of dawn. */
const nightU: N = uniform(0).setGroup(renderGroup).onRenderUpdate(() => skyAccessLight.night)

/** All the night light level ground has, the fill included, as a share of its one low light: less of it is fill the stronger the moonlight (#1844). */
const levelU: N = uniform(NIGHT_SKY_DIR_Y / STARLIGHT_KEY_SHARE).setGroup(renderGroup).onRenderUpdate(() =>
  skyAccessLight.key > 1e-6 ? Math.min(NIGHT_SKY_DIR_Y / STARLIGHT_KEY_SHARE, skyAccessLight.groundLight / skyAccessLight.key) : NIGHT_SKY_DIR_Y / STARLIGHT_KEY_SHARE)
/** The most of it that comes back to an upright surface, how much more to one that leans over the ground, and the share lost where it is turned right away. */
const MOST = .84, BENEATH = .1, SHADOWED = .6
/** And the share lost on a back, which faces the sky and not the ground. */
const BACK = .3
/** The level part of the direction that light comes from. */
const LEVELWARD = Math.sqrt(1 - NIGHT_SKY_DIR_Y ** 2)

/**
 * The light an animal takes from lit snow at night, as a share of the night's one low light. `nl` is the cosine between
 * its surface and that light, `up` the height of its normal: 1 on its back, -1 under its belly.
 */
export function groundLightAtNight(nl: N, up: N): N {
  // How far it is turned from the moon on the level: 1 right away, 0 side on, on top or underneath, -1 towards it.
  const away: N = up.mul(NIGHT_SKY_DIR_Y).sub(nl).div(LEVELWARD)
  return up.mul(-BENEATH).sub(up.max(0).mul(BACK)).add(MOST).mul(levelU).mul(smoothstep(-.05, .4, away)).mul(smoothstep(.3, 1, away).mul(-SHADOWED).add(1))
}

/** Read when an animal's materials are made. A change makes the animals again behind the settings veil (ProceduralTerrain.ts). */
export const headlightAnimals = defineParam({
  id: 'light.headlightAnimals', label: 'Headlights light animals where the lamps are a pool on the ground', group: 'Light', scope: 'client',
  default: true,
})

/** Three's own lighting, and with `lamps` the light of the player's headlights where a pool on the ground stands in for them. */
class LampLitLighting extends THREE.PhysicalLightingModel {
  constructor(private readonly lamps: boolean) { super() }
  override indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder)
    // As painted on every animal, whether or not its material is marked for the real lamps: an animal is no ground.
    if (this.lamps) addPoolHeadlightDiffuse(builder, { asPainted: true })
  }
}

class AnimalLighting extends LampLitLighting {
  override direct(input: N, builder: THREE.NodeBuilder): void {
    super.direct(input, builder)
    // The night's own light alone: a lamp or a glowing plant does not reach round an animal.
    if (!input.lightNode?.light?.isDirectionalLight) return
    // It comes from all over the ground, so it is summed with the sky's light and takes the shade in the creases.
    input.reflectedLight.indirectDiffuse.addAssign(
      groundLightAtNight(normalView.dot(input.lightDirection), normalWorld.y).mul(groundBrightnessAt(positionWorld.y)).mul(keyIsSkyU).mul(input.lightColor).mul(diffuseColor.rgb).mul(1 / Math.PI),
    )
  }
}

class CoatLighting extends AnimalLighting {
  override indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder)
    // The sky's light, with the shade in the creases already in it. The light from the ground is in it at night alone.
    const { indirectDiffuse } = (builder as unknown as { context: { reflectedLight: Record<string, N> } }).context.reflectedLight
    indirectDiffuse.assign(evenSky(indirectDiffuse.toVar(), diffuseColor.rgb, shadeBlueNode, max(nightU, cameraInWaterNode)))
  }
}

/** Alpine's dark walnut fur. The pale ends of the guard hairs scatter
 * skylight even where the low sun leaves the dense coat nearly red. */
class WalnutCoatLighting extends CoatLighting {
  override indirect(builder: THREE.NodeBuilder): void {
    super.indirect(builder)
    const { indirectDiffuse } = (builder as unknown as { context: { reflectedLight: Record<string, N> } }).context.reflectedLight
    const sky = indirectDiffuse.max(0).toVar()
    // The sky reflected by the coat pays for both effects. In deep shade
    // the tips fade with the body. No change to the sun or headlamps.
    const dusk = smoothstep(0, .7, nightU)
    const warm = sky.r.sub(sky.b).max(0).mul(dusk)
    const edge = normalView.dot(positionViewDirection).abs().oneMinus().clamp()
    const tips = edge.mul(edge).mul(smoothstep(-.45, .4, normalWorld.y))
    indirectDiffuse.addAssign(vec3(.1, .5, .35).mul(warm))
    indirectDiffuse.addAssign(vec3(.64, 1, 1.28).mul(sky.r.mul(tips).mul(dusk.mul(1.3).add(.12))))
  }
}

type Setup = THREE.MeshStandardNodeMaterial['setupLightingModel']

// Below, each setting has a function of its own and none reads a flag: three takes the function's text into the program's
// key, so an animal made with the setting off can never be handed the shader of one made with it on.

/** Light this material as part of an animal, and as a coat of hair for as long as it has the hair's texture. */
export function useAnimalLight(material: THREE.MeshStandardNodeMaterial): void {
  material.setupLightingModel = (headlightAnimals.value
    ? function (this: THREE.MeshStandardNodeMaterial) { return this.map ? new CoatLighting(true) : new AnimalLighting(true) }
    : function (this: THREE.MeshStandardNodeMaterial) { return this.map ? new CoatLighting(false) : new AnimalLighting(false) }) as Setup
}

/** Light this coat as Bigfoot's. */
export function useWalnutLight(material: THREE.MeshStandardNodeMaterial): void {
  material.setupLightingModel = headlightAnimals.value ? () => new WalnutCoatLighting(true) : () => new WalnutCoatLighting(false)
}

/** For the older animals: three's own lighting as before, and the headlights. */
export function useHeadlightsOnly(material: THREE.MeshStandardNodeMaterial): void {
  if (!headlightAnimals.value) return
  // It adds nothing to a face turned from the sun, so no shadow is looked up there, as under three's own (terminatorNodes.ts).
  material.setupLightingModel = Object.assign(() => new LampLitLighting(true), { frontFacesOnly: true })
}
