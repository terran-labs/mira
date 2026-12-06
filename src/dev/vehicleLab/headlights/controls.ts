import { button, el, replaceViewUrl } from '../ui'
import type { LabDesignInfo } from '../types'

export const angles = {
  front: 'Front three-quarter',
  nose: 'Nose close-up',
  side: 'Side silhouette',
  chase: 'Chase',
  pilot: 'Pilot cockpit',
}
export type Angle = keyof typeof angles
export function lampAngle(): Angle {
  const key = new URLSearchParams(location.search).get('angle')
  return key && Object.hasOwn(angles, key) ? (key as Angle) : 'front'
}
export function saveLampOption(key: string, value: string) {
  const url = new URL(location.href)
  url.searchParams.set(key, value)
  replaceViewUrl(url)
}

export function lampControls(
  designs: LabDesignInfo[],
  scheme: string,
  night: boolean,
  lit: boolean,
  paired: boolean,
  choose: (id: string) => void,
  view: (angle: Angle) => void,
  lighting: (night: boolean) => void,
  power: (on: boolean) => void,
  pair: () => void,
) {
  const panel = el('div', 'lamp-study')
  const select = (label: string, options: Record<string, string>, active: string, change: (id: string) => void) => {
    const field = el('label'),
      menu = el('select')
    menu.setAttribute('aria-label', label)
    field.append(el('span', '', label), menu)
    for (const [id, title] of Object.entries(options)) menu.add(new Option(title, id, false, id === active))
    menu.onchange = () => change(menu.value)
    panel.append(field)
    return menu
  }
  select('Scheme', Object.fromEntries(designs.map((d) => [d.id, d.name])), scheme, choose)
  const camera = select('Camera', angles, lampAngle(), (id) => view(id as Angle))
  camera.disabled = paired
  const day = button(night ? 'Night' : 'Day', () => lighting(!night))
  day.setAttribute('aria-label', 'Night lighting')
  day.setAttribute('aria-pressed', String(night))
  const lamps = button(lit ? 'Lamps on' : 'Lamps off', () => power(!lit))
  lamps.setAttribute('aria-label', 'Headlamps')
  lamps.setAttribute('aria-pressed', String(lit))
  const compare = button('Compare stock', pair)
  compare.disabled = scheme === 'stock'
  compare.setAttribute('aria-pressed', String(paired))
  panel.append(day, lamps, compare)
  return panel
}
