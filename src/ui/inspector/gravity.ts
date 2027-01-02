import { MARS_ATMOSPHERE, MARS_GRAVITY, params, worldAtmosphere, worldGravity, type Param, type ParamValue } from '../../../shared/params'
import { EARTH_GRAVITY } from '../../world/planetFacts'
import { canEditWorld } from '../worldPermissions'

function gravityStop(label: string, value: number) {
  const g = Number((value / EARTH_GRAVITY).toFixed(2))
  return { label, value, caption: ` (${g} g)` }
}

const gravity = {
  jupiter: gravityStop('Jupiter', worldGravity.def.max!),
  earth: gravityStop('Earth', worldGravity.def.default),
  mars: gravityStop('Mars', MARS_GRAVITY),
  moon: gravityStop('Moon', 1.62),
}
const density = {
  venus: { label: 'Venus', value: worldAtmosphere.def.max! },
  earth: { label: 'Earth', value: worldAtmosphere.def.default },
  mars: { label: 'Mars', value: MARS_ATMOSPHERE },
  moon: { label: 'Moon', value: 0 },
}

export function formatAtmosphere(value: number) {
  return `${value.toFixed(2)} atm`
}

function presets<T extends string>(param: Param<number>, choices: Record<T, { label: string; value: number; caption?: string }>) {
  const ids = Object.keys(choices) as T[]
  return {
    param, choices, ids,
    selected: (value: ParamValue) => ids.find(id => choices[id].value === value),
    apply: (id: T) => { if (canEditWorld()) params.set(param.def.id, choices[id].value, 'local') },
  }
}

export const gravityPresets = presets(worldGravity, gravity)
export const densityPresets = presets(worldAtmosphere, density)

/** Keep preset highlights in sync with custom slider values, resets and room updates. */
export function worldPresets(id: string) {
  return id === worldGravity.def.id
    ? presetButtons(gravityPresets, 'World gravity presets')
    : presetButtons(densityPresets, 'Atmospheric density presets')
}

function presetButtons<T extends string>(set: ReturnType<typeof presets<T>>, label: string) {
  const element = document.createElement('div')
  element.className = 'wi-seg wi-gravity-presets'
  element.setAttribute('role', 'group')
  element.setAttribute('aria-label', label)
  const buttons = set.ids.map(id => {
    const button = document.createElement('button')
    button.type = 'button'
    const { label, caption } = set.choices[id]
    button.textContent = label
    if (caption) {
      const detail = document.createElement('span')
      detail.textContent = caption
      button.append(detail)
      button.setAttribute('aria-label', label + caption)
    }
    button.addEventListener('click', () => set.apply(id))
    // Keep native keyboard activation without sending Space to the vehicle.
    button.addEventListener('keydown', event => {
      if (event.key === 'Enter' || event.key === ' ') event.stopPropagation()
    })
    element.append(button)
    return { id, button }
  })
  const sync = (value: ParamValue) => {
    const selected = set.selected(value)
    const editable = canEditWorld()
    for (const { id, button } of buttons) {
      button.disabled = !editable
      button.classList.toggle('is-on', id === selected)
      button.setAttribute('aria-pressed', String(id === selected))
    }
  }
  sync(set.param.value)
  return { element, sync }
}
