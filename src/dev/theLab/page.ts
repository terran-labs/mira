import { params } from '../../../shared/params'
import { BIOME_CHOICE_NAMES, RECIPE_IDS } from '../../../shared/recipes'
import { exhibits } from './catalog'
import { FORMER_ITEMS } from './routes'
import { Stage } from './stage'
import { waitForLabRelease } from './lifetime'
import type { Category, Choice, Model } from './types'
import { lookOn, looksOn } from './worlds'

export function mountCollection(category: Category, signal: AbortSignal) {
  if (signal.aborted) return
  const item = document.querySelector<HTMLSelectElement>('#item')!
  const biome = document.querySelector<HTMLSelectElement>('#biome')!
  const lineup = document.querySelector<HTMLInputElement>('#lineup')!
  const state = document.querySelector<HTMLElement>('#state')!
  const controls = document.querySelector<HTMLElement>('#parameters')!

  const choices = document.querySelector<HTMLElement>('#choices')!
  const moves = document.querySelector<HTMLElement>('#moves')!

  const query = new URLSearchParams(location.search)
  const stage = new Stage(document.querySelector('#grid')!, signal)
  for (const [index, name] of BIOME_CHOICE_NAMES.entries()) biome.add(new Option(name, String(index)))
  biome.value = String(
    Math.max(
      0,
      RECIPE_IDS.findIndex((name) => name === query.get('biome')),
    ),
  )
  const offered = looksOn(category)
  biome.value = String(lookOn(category, Number(biome.value)))
  for (const option of [...biome.options]) if (!offered.includes(Number(option.value))) option.remove()
  // An animal is worth seeing up close, so that page opens on one and not on ten small ones.
  lineup.checked = query.has('lineup') ? query.get('lineup') !== '0' : !query.has('item') && category !== 'NPCs'
  let request = 0

  function showParameters(ids: string[]) {
    controls.replaceChildren()
    for (const id of ids) {
      const param = params.get(id)
      if (!param) continue
      const { def } = param
      const key = 'p.' + id
      const saved = new URLSearchParams(location.search).get(key)
      if (saved !== null) {
        if (typeof def.default === 'boolean') params.set(id, saved === '1')
        else if (saved.trim() && Number.isFinite(Number(saved))) params.set(id, Number(saved))
      }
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
        if (input.type !== 'checkbox' && !Number.isFinite(input.valueAsNumber)) return
        params.set(id, input.type === 'checkbox' ? input.checked : input.valueAsNumber)
        output.value = String(param.value)
        const url = new URL(location.href)
        url.searchParams.set(key, typeof param.value === 'boolean' ? String(Number(param.value)) : String(param.value))
        history.replaceState(null, '', url)
      }, { signal })
      label.append(input, output)
      controls.append(label)
    }
    controls.closest('details')!.hidden = !controls.childElementCount
  }

  /** Everybody on the NPCs page can be seen by their bones. */
  const bones: Choice = {
    id: 'show', label: 'Show', options: [{ value: 'coat', label: 'Coat' }, { value: 'skeleton', label: 'Skeleton' }],
    get value() { return stage.skeleton ? 'skeleton' : 'coat' },
    set(value) { stage.skeleton = value === 'skeleton' },
  }

  /** The lists a model offers, each kept in the address under its own id and carried to the next animal. */
  async function showChoices(model: Model | undefined) {
    const version = request
    choices.replaceChildren()
    const all = () => [...model?.choices?.() ?? [], ...model && category === 'NPCs' ? [bones] : []]
    const now = (id: string) => all().find(choice => choice.id === id)
    for (const { id } of all()) {
      const asked = new URLSearchParams(location.search).get(id), choice = now(id)!
      if (asked !== null && asked !== choice.value && choice.options.some(option => option.value === asked)) await choice.set(asked)
      if (version !== request) return
    }
    const lists = new Map<string, HTMLSelectElement>()
    /** One choice may bring another with it, so every list says how things stand. */
    const read = () => {
      for (const [id, list] of lists) list.value = now(id)!.value
      moves.textContent = model ? stage.says : ''
    }
    for (const { id, label: name, options } of all()) {
      const label = document.createElement('label'), select = document.createElement('select')
      for (const { value, label } of options) select.add(new Option(label, value))
      lists.set(id, select)
      select.addEventListener('change', async () => {
        let fault = ''
        try { await now(id)!.set(select.value) } catch (error) {
          fault = String(error)
          console.error(error)
        }
        if (version !== request) return
        state.textContent = fault
        read()
        const url = new URL(location.href)
        for (const [each, list] of lists) {
          if (list.selectedIndex > 0 || each === 'light' && url.searchParams.has('pose')) url.searchParams.set(each, list.value)
          else url.searchParams.delete(each)
        }
        history.replaceState(null, '', url)
        // Another animal does other things.
        if (all().some(({ id, options }) => options.map(each => each.value).join() !== [...lists.get(id)!.options].map(each => each.value).join())) await showChoices(model)
      }, { signal })
      label.append(name, select)
      choices.append(label)
    }
    read()
  }

  async function show() {
    if (item.value === 'water-splashes') {
      const next = new URL(location.href)
      next.searchParams.set('section', 'effects')
      next.searchParams.set('item', 'water-splashes')
      location.assign(next.href)
      return
    }
    const exhibit = exhibits.find((e) => e.id === item.value)!
    const look = Number(biome.value)
    const version = ++request
    const url = new URL(location.href)
    if (category === 'NPCs') {
      // A link from when this page was called Creatures, copied on, carries the name the page has now.
      url.searchParams.set('section', 'npcs')
      url.searchParams.delete('tab')
    }
    if (url.searchParams.get('item') !== exhibit.id) for (const whose of ['planet', 'who']) url.searchParams.delete(whose)
    url.searchParams.set('item', exhibit.id)
    url.searchParams.set('biome', RECIPE_IDS[look])
    url.searchParams.set('lineup', lineup.checked ? '1' : '0')
    history.replaceState(null, '', url)
    showParameters(exhibit.parameters ?? [])
    void showChoices(undefined)
    for (const input of [biome, lineup]) input.closest('label')!.hidden = Boolean(exhibit.single)
    state.textContent = 'Loading ' + exhibit.label.toLowerCase() + '…'
    const looks = exhibit.single ? [{ look, label: exhibit.label }] : lineup.checked
      ? BIOME_CHOICE_NAMES.map((label, index) => ({ look: index, label }))
      : [{ look, label: BIOME_CHOICE_NAMES[look] }]
    try {
      const models = await stage.show(exhibit, looks.filter(({ look }) => offered.includes(look)))
      if (version !== request) return
      await showChoices(models?.[0])
      if (version === request) state.textContent = ''
    } catch (error) {
      if (version === request) state.textContent = 'Could not open ' + exhibit.label + '. ' + String(error)
      if (version === request) console.error(error)
    }
  }

  signal.addEventListener('abort', () => { ++request; waitForLabRelease(signal, stage.dispose()) }, { once: true })
  for (const exhibit of exhibits.filter((e) => e.category === category))
    item.add(new Option(exhibit.label, exhibit.id))
  const asked = query.get('item') ?? '', selected = FORMER_ITEMS[asked] ?? asked
  if (exhibits.some((e) => e.id === selected && e.category === category)) item.value = selected
  item.addEventListener('change', () => void show(), { signal })
  biome.addEventListener('change', () => {
    lineup.checked = false
    void show()
  }, { signal })
  lineup.addEventListener('change', () => void show(), { signal })
  void show()
}
