import { materials } from '../worldFauna/sculpt'

// The frog's skin is coloured by the mesh. Keep the coat texture on the
// capybaras and herons and let the palette own its normal cleanup.
export function frogSkin(mobile: boolean) {
  const palette = materials(mobile)
  palette.fur.name = 'Mire frog skin'
  palette.fur.map = null
  palette.fur.bumpMap = null
  palette.fur.roughness = .58
  return palette
}
