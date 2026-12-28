import { DataTexture, LinearFilter, LinearMipmapLinearFilter, SRGBColorSpace } from 'three/webgpu'
import { materialColor, mix, positionWorld, smoothstep, step, texture, uniform, uv, vec2, vec3 } from 'three/tsl'
import { deferTextureDispose } from '../../../core/textureLifecycle'
import { surfaceOffsetNode } from '../../water/sideOfSurface'
import { materials, type Coat } from '../worldFauna/sculpt'
import { frogIris } from './iris'

/** The water level each coat was wetted to: one kept for the family's next making (keepsakes.ts) is wetted to another, and draws with the shader it has. */
const levels = new WeakMap<object,{ value: number }>()

/** The waders and swimmers share a coat, but the water can be at a
 * different height under each of them. Dry ground gives a positive offset.
 * Reading the swell under every pixel at the waterline is not measured on a
 * phone, so a phone keeps to the still water. */
export function wetCoat({palette,mobile}: Coat, water: number) {
  const known = levels.get(palette.fur)
  if (known) { known.value = water; return }
  const level = uniform(water)
  levels.set(palette.fur,level)
  const offset: typeof positionWorld.y = mobile ? positionWorld.y.sub(level) : surfaceOffsetNode(positionWorld,level).y
  const dry = smoothstep(-.014,.024,offset)
  // The capybara's bare nose uses the coat's diffuse sky light. Keep a
  // little satin sheen even at the waterline, where wet fur turns glossy.
  const nose = step(4,uv().x.negate())
  palette.fur.colorNode = mix(materialColor.rgb.mul(mix(.52,1,dry)),vec3(1),nose)
  palette.fur.roughnessNode = mix(mix(.31,.9,dry),.66,nose)
}

// The frog's skin is coloured by the mesh. Keep the coat texture on the
// capybaras and herons and let the palette own its normal cleanup.
export function frogSkin(mobile: boolean) {
  const palette = materials(mobile, true)
  palette.fur.name = 'Mire frog skin'
  palette.fur.map = null
  palette.fur.bumpMap = null
  palette.fur.roughness = .38
  return palette
}

// Manatees use the plain skin above. Only frogs need the eye tile.
export function treeFrogSkin(mobile: boolean) {
  const palette = frogSkin(mobile)
  const lens = new DataTexture(frogIris(96),96,96)
  lens.colorSpace = SRGBColorSpace
  lens.magFilter = LinearFilter
  lens.minFilter = LinearMipmapLinearFilter
  lens.generateMipmaps = true
  lens.needsUpdate = true
  const eye = uv().x.lessThan(-4)
  const night = uniform(0).onObjectUpdate(({object}) => object?.userData.frog?.night ?? 0)
  const voice = uniform(0).onObjectUpdate(({object}) => object?.userData.frog?.voice ?? 0)
  const coord = uv().add(vec2(8,0))
  const tile = texture(lens,coord)
  const radius = coord.sub(.5).mul(2.4).div(vec2(.69,mix(.395,.642,night))).length()
  const soft = radius.fwidth().mul(.5).clamp(.08,.55)
  const gold = smoothstep(soft.oneMinus(),soft.add(1),radius)
  const iris = mix(mix(vec3(.004,.009,.01),tile.rgb,gold),vec3(1,1,.87),tile.a)
  const {fur} = palette
  fur.colorNode = eye.select(iris,materialColor.rgb)
  // Even at full pressure this stays below the bud's 1.55 red peak.
  const amber = vec3(1,.35,.06).mul(voice).mul(uv().y)
  const pouch = uv().x.greaterThan(15).select(amber,vec3(0))
  fur.emissiveNode = eye.select(iris.mul(.14).add(vec3(tile.a).mul(.44)),pouch)
  return {...palette,dispose() { deferTextureDispose(lens); palette.dispose() }}
}
