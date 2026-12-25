// Search's shortcuts and the driving guard under them (#747). Bugs caught: Ctrl or Command K, or a
// typed slash, opening nothing or opening Search from a text field or a composing input method;
// ? no longer opening Help; a character made with AltGr taken as the slash; Ctrl or Command with a
// letter driving the car (W, S) or sticking held when its release never arrives; a key held as
// Search opens driving on after it closes.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Input } from '../../src/core/Input'
import { isSearchShortcut } from '../../src/ui/searchShortcut'

const key = (over: Partial<KeyboardEvent>) => ({ code: '', key: '', metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, repeat: false, isComposing: false, keyCode: 0, ...over })

describe('Search shortcuts', () => {
  it('takes Command K on a Mac and Ctrl K elsewhere, and nothing else with K', () => {
    expect(isSearchShortcut(key({ code: 'KeyK', key: 'k', metaKey: true }), true)).toBe(true)
    expect(isSearchShortcut(key({ code: 'KeyK', key: 'k', ctrlKey: true }), true)).toBe(false)
    expect(isSearchShortcut(key({ code: 'KeyK', key: 'k', ctrlKey: true }), false)).toBe(true)
    expect(isSearchShortcut(key({ code: 'KeyK', key: 'k', metaKey: true }), false)).toBe(false)
    expect(isSearchShortcut(key({ code: 'KeyK', key: 'k' }), true)).toBe(false)
    expect(isSearchShortcut(key({ code: 'KeyK', key: 'K', metaKey: true, shiftKey: true }), true)).toBe(false)
    expect(isSearchShortcut(key({ code: 'KeyK', key: 'k', metaKey: true, repeat: true }), true)).toBe(false)
  })

  it('takes a typed slash by its character, leaving ?, AltGr characters and composition alone', () => {
    expect(isSearchShortcut(key({ code: 'Slash', key: '/' }))).toBe(true)
    expect(isSearchShortcut(key({ code: 'Digit7', key: '/', shiftKey: true }))).toBe(true)   // German layout
    expect(isSearchShortcut(key({ code: 'Slash', key: '?', shiftKey: true }))).toBe(false)   // Help stays
    expect(isSearchShortcut(key({ code: 'Digit7', key: '/', ctrlKey: true, altKey: true }))).toBe(false)
    expect(isSearchShortcut(key({ code: 'Slash', key: '/', isComposing: true }))).toBe(false)
    expect(isSearchShortcut(key({ code: 'Slash', key: 'Process', keyCode: 229 }))).toBe(false)
  })
})

describe('driving under Ctrl or Command', () => {
  afterEach(() => vi.unstubAllGlobals())
  const make = () => {
    const target = new EventTarget() as unknown as Window
    vi.stubGlobal('navigator', {})
    return { target, input: new Input(target), down: (over: object) => target.dispatchEvent(Object.assign(new Event('keydown'), { repeat: false, ...over })), up: (code: string) => target.dispatchEvent(Object.assign(new Event('keyup'), { code })) }
  }

  it('never drives on a key pressed with Ctrl or Command, and still clears on release', () => {
    const { input, down, up } = make()
    down({ code: 'KeyW', metaKey: true })
    down({ code: 'KeyS', ctrlKey: true })
    expect(input.poll().y).toBe(0)
    down({ code: 'KeyW' })
    expect(input.poll().y).toBe(1)
    up('KeyW')
    expect(input.poll().y).toBe(0)
  })

  it('lets go of a key held as Search opens, so it does not drive on after it closes', () => {
    const { input, down } = make()
    down({ code: 'KeyW' })
    expect(input.poll().y).toBe(1)
    input.releaseHeld(); input.suspended = true
    expect(input.poll().y).toBe(0)
    input.suspended = false
    expect(input.poll().y).toBe(0)        // still down physically: drives again only on a fresh press
    down({ code: 'KeyW' })
    expect(input.poll().y).toBe(1)
  })

  // #952. A Mac sends no keyup for a key lifted while Command is down (a system screenshot with W
  // held), so the vehicle drove on by itself. Letting go of Command lets go of every held key, and
  // tells the camera, which holds its own keys and the F scope, to do the same.
  it('lets go of a drive key whose release Command swallowed, when Command is released', () => {
    const { input, down, up } = make()
    let cleared = 0
    input.onClear(() => { cleared++ })
    down({ code: 'KeyW' }); down({ code: 'KeyD' })
    down({ code: 'MetaLeft', key: 'Meta', metaKey: true })
    expect(input.poll().y).toBe(1)        // Command alone changes nothing while it is held
    // macOS sends no keyup for W or D here.
    up('MetaLeft')
    expect(input.poll().y).toBe(0)
    expect(input.poll().x).toBe(0)
    expect(cleared).toBe(1)
    down({ code: 'KeyW' })                // a fresh press drives again
    expect(input.poll().y).toBe(1)
  })
})
