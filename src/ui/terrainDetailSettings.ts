import { params, terrainLodBias, terrainLodMaxStep, terrainLodRadius } from '../../shared/params'
import { clipmapSpacing } from '../../shared/previewParams'
import { TERRAIN_LOD_CAPS, TERRAIN_LOD_RADII, terrainDetailDistance } from '../../shared/terrainLod'
import { formatNumber } from './formatNumber'
import { bindStepRange } from './inspector/stepRange'

export const terrainAdvancedRows = [
  { param: clipmapSpacing, label: 'Finest cell spacing', stops: [0.5, 1, 2, 4], formatStop: metres },
  { param: terrainLodRadius, label: 'Ring radius (cells)' },
  { param: terrainLodBias, label: 'Cutover blend width' },
  { param: terrainLodMaxStep, label: 'Coarsest distant cell', stops: TERRAIN_LOD_CAPS, formatStop: (value: number) => value === 0 ? 'No cap' : metres(value) },
] as const

function metres(value: number): string { return `${formatNumber(value, 0, 2)} m` }

/** The ordinary slider and the advanced radius adjust the same rings. A spacing edit can
 * change the distance readout without changing the radius, so both settings refresh it. */
export function highResDistanceRow() {
  const row = document.createElement('label')
  row.className = 'wi-row terrain-distance'
  row.dataset.search = 'high-res distance terrain detail range'
  const label = document.createElement('span')
  label.className = 'wi-label'
  label.textContent = 'High-res distance'
  const input = document.createElement('input')
  input.setAttribute('aria-label', label.textContent)
  input.setAttribute('aria-description', 'Target terrain detail distance from the camera.')
  const output = document.createElement('output')
  const range = bindStepRange(input, output, TERRAIN_LOD_RADII,
    radius => metres(terrainDetailDistance(radius, clipmapSpacing.value)),
    radius => params.set(terrainLodRadius.def.id, radius, 'local'))
  row.append(label, input, output)
  const sync = () => range.sync(terrainLodRadius.value)
  sync()
  return { row, sync }
}
