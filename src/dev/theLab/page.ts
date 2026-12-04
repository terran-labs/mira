import { params } from '../../../shared/params'
import { LOOK_NAMES } from '../../world/terrain/palettes'
import { exhibits } from './catalog'
import { Stage } from './stage'
import type { Category } from './types'

const item = document.querySelector<HTMLSelectElement>('#item')!
const biome = document.querySelector<HTMLSelectElement>('#biome')!
const lineup = document.querySelector<HTMLInputElement>('#lineup')!
const state = document.querySelector<HTMLElement>('#state')!
const controls = document.querySelector<HTMLElement>('#parameters')!
const nav = document.querySelector('nav')!
const query = new URLSearchParams(location.search)
const stage = new Stage(document.querySelector('#grid')!)
const categories: Category[] = ['Structures', 'Vegetation', 'Vehicles', 'Creatures', 'FX']
const names = ['Volcanic', 'Desert', 'Alpine', 'Archipelago', 'Ice', 'Obsidian', 'Badlands', 'Moon', 'Mire']
for (const [index, name] of names.entries()) biome.add(new Option(name, String(index)))
biome.value = String(Math.max(0, LOOK_NAMES.findIndex(name => name === query.get('biome'))))
lineup.checked = query.get('lineup') !== '0'
let request = 0

function showParameters(ids: string[]) {
  controls.replaceChildren()
  for (const id of ids) {
    const param = params.get(id)
    if (!param) continue
    const { def } = param
    const label = document.createElement('label')
    label.textContent = def.label
    const input = document.createElement('input')
    const output = document.createElement('output')
    if (typeof param.value === 'boolean') {
      input.type = 'checkbox'
      input.checked = param.value
    } else {
      input.type = def.min !== undefined && def.max !== undefined ? 'range' : 'number'
      if (def.min !== undefined) input.min = String(def.min)
      if (def.max !== undefined) input.max = String(def.max)
      input.step = String(def.step ?? 'any')
      input.value = String(param.value)
      output.value = input.value
    }
    input.addEventListener(def.deferred ? 'change' : 'input', () => {
      params.set(id, input.type === 'checkbox' ? input.checked : input.valueAsNumber)
      output.value = String(param.value)
    })
    label.append(input, output)
    controls.append(label)
  }
  controls.closest('details')!.hidden = !controls.childElementCount
}

async function show() {
  const exhibit = exhibits.find(e => e.id === item.value)!
  const look = Number(biome.value)
  const version = ++request
  const url = new URL(location.href)
  url.searchParams.set('item', exhibit.id)
  url.searchParams.set('biome', LOOK_NAMES[look])
  url.searchParams.set('lineup', lineup.checked ? '1' : '0')
  history.replaceState(null, '', url)
  showParameters(exhibit.parameters ?? [])
  state.textContent = 'Loading ' + exhibit.label.toLowerCase() + '…'
  const looks = lineup.checked ? names.map((label, index) => ({ look: index, label })) : [{ look, label: names[look] }]
  try {
    await stage.show(exhibit, looks)
    if (version === request) state.textContent = ''
  } catch (error) {
    if (version === request) state.textContent = 'Could not open ' + exhibit.label + '. ' + String(error)
    console.error(error)
  }
}

function selectCategory(category: Category, selected?: string) {
  for (const button of nav.querySelectorAll('button')) button.setAttribute('aria-pressed', String(button.textContent === category))
  item.replaceChildren()
  for (const exhibit of exhibits.filter(e => e.category === category)) item.add(new Option(exhibit.label, exhibit.id))
  if (selected && exhibits.some(e => e.id === selected && e.category === category)) item.value = selected
  void show()
}
for (const category of categories.filter(c => exhibits.some(e => e.category === c))) {
  const button = document.createElement('button')
  button.textContent = category
  button.addEventListener('click', () => selectCategory(category))
  nav.append(button)
}
item.addEventListener('change', () => void show())
biome.addEventListener('change', () => { lineup.checked = false; void show() })
lineup.addEventListener('change', () => void show())
const initial = exhibits.find(e => e.id === query.get('item')) ?? exhibits[0]
selectCategory(initial.category, initial.id)
