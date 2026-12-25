// Issue #971. Bug caught: tapping a number readout and tapping away without typing moved the value to
// the nearest slider step, and sent it to everyone in the room when the setting was shared.
import { afterEach, expect, it, vi } from 'vitest'
import { defineParam, params } from '../../shared/params'
import { Inspector } from '../../src/ui/inspector/Inspector'

const travel = defineParam<number>({ id: 'test.offGrid971', label: 'Off the grid', group: 'Test', scope: 'world', default: 0.4, min: 0.25, max: 0.75, step: 0.02 })
afterEach(() => { vi.unstubAllGlobals(); params.set(travel.def.id, travel.def.default) })

function open() {
  const element = () => {
    const on = new Map<string, () => void>()
    return { on, style: {}, dataset: {}, hidden: false, disabled: false, value: '', classList: { add() {}, remove() {} }, offsetWidth: 0,
      setAttribute() {}, after() {}, focus() {}, select() {}, remove() {}, addEventListener: (type: string, fn: () => void) => { on.set(type, fn) } }
  }
  const field = element()
  vi.stubGlobal('document', { createElement: () => field })
  const inspector = Object.assign(Object.create(Inspector.prototype), { editing: null, activeTimers: new Set() }) as { edit(def: unknown, number: unknown): void }
  inspector.edit(travel.def, element())
  return { field, leave: () => field.on.get('blur')!() }
}

it('leaving a readout without typing changes nothing, even off the step grid', () => {
  const { leave } = open()
  leave()
  expect(travel.value).toBe(0.4)
})

it('a typed value still lands, clamped to the limits', () => {
  const { field, leave } = open()
  field.value = '99'
  leave()
  expect(travel.value).toBe(0.75)
})
