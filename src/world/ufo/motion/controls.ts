/** Small DOM helpers for the studies' benches. Every control writes its value back through `save`. */
import type { Param } from '../../../../shared/params'
import { params } from '../../../../shared/params'

export function fieldset(parent: HTMLElement, legend: string): HTMLFieldSetElement {
  const f = document.createElement('fieldset')
  const l = document.createElement('legend')
  l.textContent = legend
  f.append(l)
  parent.append(f)
  return f
}

/** A row of toggle buttons; returns a setter for the pressed one. */
export function choices<T extends string>(parent: HTMLElement, items: readonly T[], label: (id: T) => string, current: T, onPick: (id: T) => void, signal: AbortSignal): (id: T) => void {
  const box = document.createElement('div')
  box.className = 'ufo-choices'
  box.setAttribute('role', 'group')
  const buttons = new Map<T, HTMLButtonElement>()
  for (const id of items) {
    const b = document.createElement('button')
    b.type = 'button'
    b.textContent = label(id)
    b.setAttribute('aria-pressed', String(id === current))
    b.addEventListener('click', () => { set(id); onPick(id) }, { signal })
    buttons.set(id, b)
    box.append(b)
  }
  parent.append(box)
  const set = (id: T) => { for (const [k, b] of buttons) b.setAttribute('aria-pressed', String(k === id)) }
  return set
}

/** A slider bound to a registry parameter (so the owner can tune it live, as everywhere else). */
export function dial(parent: HTMLElement, p: Param<number>, signal: AbortSignal, onChange?: (v: number) => void): HTMLInputElement {
  const label = document.createElement('label')
  label.className = 'ufo-dial'
  const name = document.createElement('span')
  name.textContent = p.def.label
  const out = document.createElement('output')
  const input = document.createElement('input')
  input.type = 'range'
  input.min = String(p.def.min ?? 0); input.max = String(p.def.max ?? 1); input.step = String(p.def.step ?? 0.01)
  input.value = String(p.value)
  const show = () => { out.textContent = String(Math.round(p.value * 100) / 100) }
  show()
  input.addEventListener('input', () => {
    params.set(p.def.id, Number(input.value), 'local')
    show()
    onChange?.(p.value)
  }, { signal })
  label.append(name, out, input)
  parent.append(label)
  return input
}

export function check(parent: HTMLElement, text: string, value: boolean, onChange: (v: boolean) => void, signal: AbortSignal): HTMLInputElement {
  const label = document.createElement('label')
  label.className = 'ufo-check'
  const input = document.createElement('input')
  input.type = 'checkbox'
  input.checked = value
  input.addEventListener('change', () => onChange(input.checked), { signal })
  label.append(input, document.createTextNode(text))
  parent.append(label)
  return input
}

export function button(parent: HTMLElement, text: string, onClick: () => void, signal: AbortSignal): HTMLButtonElement {
  const b = document.createElement('button')
  b.type = 'button'
  b.textContent = text
  b.addEventListener('click', onClick, { signal })
  parent.append(b)
  return b
}

export function select<T extends string>(parent: HTMLElement, items: readonly T[], label: (id: T) => string, current: T, onPick: (id: T) => void, signal: AbortSignal): HTMLSelectElement {
  const s = document.createElement('select')
  for (const id of items) s.add(new Option(label(id), id))
  s.value = current
  s.addEventListener('change', () => onPick(s.value as T), { signal })
  parent.append(s)
  return s
}

/** A seed field with a button that rolls a new one. */
export function seedField(parent: HTMLElement, value: number, onChange: (v: number) => void, signal: AbortSignal): (v: number) => void {
  const row = document.createElement('div')
  row.className = 'ufo-choices'
  const input = document.createElement('input')
  input.type = 'number'; input.min = '1'; input.max = '999999'; input.value = String(value)
  input.style.flex = '1'
  input.setAttribute('aria-label', 'Seed')
  input.addEventListener('change', () => { const v = Math.max(1, Math.floor(Number(input.value) || 1)); input.value = String(v); onChange(v) }, { signal })
  const roll = document.createElement('button')
  roll.type = 'button'; roll.textContent = 'New seed'
  roll.addEventListener('click', () => { const v = 1 + Math.floor(Math.random() * 999998); input.value = String(v); onChange(v) }, { signal })
  row.append(input, roll)
  parent.append(row)
  return v => { input.value = String(v) }
}

export function readSeed(q: URLSearchParams, key: string, fallback: number): number {
  const v = Number(q.get(key))
  return Number.isInteger(v) && v >= 1 && v <= 999999 ? v : fallback
}

export function readChoice<T extends string>(q: URLSearchParams, key: string, items: readonly T[], fallback: T): T {
  const v = q.get(key) as T | null
  return v && items.includes(v) ? v : fallback
}
