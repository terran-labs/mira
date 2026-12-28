import { materialColor, mix, positionWorld, smoothstep, uniform } from 'three/tsl'
import { surfaceOffsetNode } from '../../water/sideOfSurface'
import { materials, type Coat } from '../worldFauna/sculpt'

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
  palette.fur.colorNode = materialColor.rgb.mul(mix(.52,1,dry))
  palette.fur.roughnessNode = mix(.31,.9,dry)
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
