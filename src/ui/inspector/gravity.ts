import { params, worldGravity, type ParamValue } from '../../../shared/params'
import { EARTH_GRAVITY, planetGravity } from '../../world/planetFacts'
import { planetById } from '../../world/planetRecipes'
import { setLiveText } from '../liveText'
import { canEditWorld } from '../worldPermissions'
import { show } from './model'

const moonGravity = planetGravity(planetById('moon')!)
const PRESETS = {
  earth: { label: 'Earth (1 g)', value: worldGravity.def.default },
  moon: { label: `Moon (${(moonGravity / EARTH_GRAVITY).toFixed(2)} g)`, value: moonGravity },
} as const
type GravityPreset = keyof typeof PRESETS

export function selectedGravityPreset(value: ParamValue): GravityPreset | undefined {
  if (value === PRESETS.earth.value) return 'earth'
  if (value === PRESETS.moon.value) return 'moon'
  return undefined
}

export function applyGravityPreset(preset: GravityPreset): void {
  if (canEditWorld()) params.set(worldGravity.def.id, PRESETS[preset].value, 'local')
}

/** Both surfaces read the same registry value, including custom and remotely applied gravity. */
export function gravityPresets(showValue = false) {
  const element = document.createElement('div')
  element.className = showValue ? 'wi-gravity-quick' : 'wi-gravity-presets'
  const group = document.createElement('div')
  group.className = 'wi-seg'
  group.setAttribute('role', 'group')
  group.setAttribute('aria-label', 'World gravity presets')
  const valueText = showValue ? document.createElement('output') : undefined
  if (valueText) {
    const label = document.createElement('span')
    label.textContent = 'World gravity'
    label.append(valueText)
    element.dataset.search = 'world gravity earth moon'
    element.append(label)
  }
  element.append(group)
  const buttons = (Object.keys(PRESETS) as GravityPreset[]).map(id => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = PRESETS[id].label
    button.addEventListener('click', () => applyGravityPreset(id))
    group.append(button)
    return { id, button }
  })
  const sync = (value: ParamValue) => {
    const selected = selectedGravityPreset(value)
    const editable = canEditWorld()
    for (const { id, button } of buttons) {
      button.disabled = !editable
      button.setAttribute('aria-pressed', String(id === selected))
    }
    if (valueText) setLiveText(valueText, `${selected ? '' : 'Custom · '}${show(value, worldGravity.def)} m/s²`)
  }
  sync(worldGravity.value)
  return { element, sync }
}
