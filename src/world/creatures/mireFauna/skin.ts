import { materialColor, mix, positionWorld, smoothstep, uniform } from 'three/tsl'
import { materials, type Coat } from '../worldFauna/sculpt'

/** One palette for the family and the waders. Shade the actual crossing
 * of the water plane, even when just the tips of the feet are wet. */
export function wetCoat({palette}: Coat, water: number) {
  const level = uniform(water)
  const dry = smoothstep(-.014,.024,positionWorld.y.sub(level))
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
