import { Group } from 'three/webgpu'
import { expect, it, vi } from 'vitest'
import { Input } from '../../src/core/Input'
import { interact, interactionAt, registerInteraction } from '../../src/core/interaction'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { helpEntries, type HelpState } from '../../src/ui/ContextHelp'

const ground: HelpState = { kind: 'rey', touch: false, locked: true, zorbed: false, flight: false,
  canFlip: false, sunk: null, liftOff: false, jetIntro: false, movement: 'ground' }
const fleet = ['buggy', 'cyber', 'omega', 'hovercraft', 'jet', 'rey']

it.each(fleet)('keeps %s quiet on flat Desert ground and compact under overlapping prompts', kind => {
  for (const touch of [false, true]) {
    const state = { ...ground, kind, touch, locked: !touch }
    const rows = helpEntries(state)
    expect(rows.length).toBeLessThanOrEqual(4)
    expect(rows.map(r => r.text).join(' ')).not.toMatch(/yeti|fox|glid|slingshot|tow fast|door|hearth/i)
    const busy = helpEntries({ ...state, nearPad: true, canFlip: true, sunk: 'zorb', interaction: 'Greet fox' })
    expect(busy.length).toBeLessThanOrEqual(4)
    expect(busy.filter(r => r.id === 'interact')).toHaveLength(1)
    expect(busy.some(r => r.id === 'flip')).toBe(true)
  }
})

it('only teaches the current movement or tether', () => {
  const caps = (state: Partial<HelpState>) => helpEntries({ ...ground, ...state }).flatMap(row => row.caps)
  expect(caps({})).toContain('Z')
  expect(caps({ touch: true, locked: false })).toEqual(['BOARD', 'JUMP'])
  expect(caps({ touch: true, locked: false, movement: 'falling' })).toEqual(['Hold JUMP'])
  const ids = (state: Partial<HelpState>) => helpEntries({ ...ground, ...state }).map(r => r.id)
  expect(ids({ movement: 'air', flight: true })).toEqual(['rey.grab', 'unlock'])
  expect(ids({ movement: 'falling' })).toEqual(['rey.glide', 'unlock'])
  expect(ids({ movement: 'gliding' })).toEqual(['rey.wing', 'unlock'])
  expect(ids({ grappleAttached: true })).toEqual(['rey.reel', 'rey.release', 'unlock'])
  expect(helpEntries({ ...ground, interaction: 'High-five Yeti' }).find(r => r.id === 'interact')?.caps).toEqual(['T'])
})

it.each(fleet)('dispatches T and touch to a live target first and restores the %s default', kind => {
  const scene = new Group(), object = new Group(), root = new Group()
  scene.add(object, root)
  const driver = { kind, object } as Vehicle
  const use = vi.fn(), horn = vi.fn()
  const off = registerInteraction(scene, { root, range: 2, prompt: () => 'Open door', use })
  const keys = new EventTarget() as Window
  const input = new Input(keys)
  input.jumpOnSpace = kind === 'rey'
  input.onInteract = () => interact(driver, interactionAt(scene, driver), () => input.requestWave())
  input.onHorn = horn
  const press = (code = 'KeyT') => {
    for (const event of ['keydown', 'keyup']) keys.dispatchEvent(Object.assign(new Event(event), { code }))
  }
  try {
    root.position.x = 1
    press()
    input.pressHorn('touch')
    input.releaseHorn('touch')
    expect(use).toHaveBeenCalledTimes(2)
    expect(input.takeWave()).toBe(false)
    expect(horn).not.toHaveBeenCalled()
    expect(input.gentleHonk).toBe(false)
    root.position.y = 3
    expect(interactionAt(scene, driver)).toBeUndefined()
    press()
    input.pressHorn('touch')
    input.releaseHorn('touch')
    expect(input.takeWave()).toBe(kind === 'rey')
    expect(horn.mock.calls).toEqual(kind === 'rey' ? [] : [[true], [false], [true], [false]])
    press('KeyN')
    expect(input.takeWave()).toBe(kind === 'rey')
    root.position.y = 0
    root.visible = false
    expect(interactionAt(scene, driver)).toBeUndefined()
    root.visible = true
    off()
    expect(interactionAt(scene, driver)).toBeUndefined()
  } finally { input.dispose() }
})
