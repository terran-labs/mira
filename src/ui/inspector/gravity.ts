import { params, worldGravity, type ParamValue } from '../../../shared/params'
import { EARTH_GRAVITY, planetGravity } from '../../world/planetFacts'
import { planetById } from '../../world/planetRecipes'
import { canEditWorld } from '../worldPermissions'

// The former Ares recipe used this before its default returned to Earth gravity.
const marsGravity = 3.72
const moonGravity = planetGravity(planetById('moon')!)
const PRESETS = {
  earth: { label: 'Earth (1 g)', value: worldGravity.def.default },
  mars: { label: `Mars (${(marsGravity / EARTH_GRAVITY).toFixed(2)} g)`, value: marsGravity },
  moon: { label: `Moon (${(moonGravity / EARTH_GRAVITY).toFixed(2)} g)`, value: moonGravity },
} as const
type GravityPreset = keyof typeof PRESETS
const presetIds = Object.keys(PRESETS) as GravityPreset[]

export function selectedGravityPreset(value: ParamValue): GravityPreset | undefined {
  return presetIds.find(id => PRESETS[id].value === value)
}

export function applyGravityPreset(preset: GravityPreset): void {
  if (canEditWorld()) params.set(worldGravity.def.id, PRESETS[preset].value, 'local')
}

/** World presets follow the slider, including custom and remotely applied gravity. */
export function gravityPresets() {
  const element = document.createElement('div')
  element.className = 'wi-seg wi-gravity-presets'
  element.setAttribute('role', 'group')
  element.setAttribute('aria-label', 'World gravity presets')
  const buttons = presetIds.map(id => {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = PRESETS[id].label
    button.addEventListener('click', () => applyGravityPreset(id))
    // Keep native keyboard activation without sending Space to the vehicle.
    button.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
    })
    element.append(button)
    return { id, button }
  })
  const sync = (value: ParamValue) => {
    const selected = selectedGravityPreset(value)
    const editable = canEditWorld()
    for (const { id, button } of buttons) {
      button.disabled = !editable
      button.classList.toggle('is-on', id === selected)
      button.setAttribute('aria-pressed', String(id === selected))
    }
  }
  sync(worldGravity.value)
  return { element, sync }
}
