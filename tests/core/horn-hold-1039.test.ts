/** The horn sounds from key down to key up (#1039), and nothing that can happen in between leaves it on. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Input } from '../../src/core/Input'

describe('holding the horn', () => {
  let target: Window, input: Input, said: string[]
  const key = (type: 'keydown' | 'keyup', code: string, more: object = {}) => target.dispatchEvent(Object.assign(new Event(type), { code, repeat: false, ...more }))
  beforeEach(() => {
    vi.stubGlobal('navigator', {})
    target = new EventTarget() as unknown as Window; input = new Input(target); said = []
    input.onHorn = down => said.push(down ? 'on' : 'off')
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('ignores the scope key O, including while T is held', () => {
    key('keydown', 'KeyH'); key('keyup', 'KeyH')
    key('keydown', 'KeyT', { ctrlKey: true }); key('keyup', 'KeyT')
    key('keydown', 'KeyT', { altKey: true }); key('keyup', 'KeyT')
    key('keydown', 'KeyO'); key('keyup', 'KeyO')
    expect(said).toEqual([])
    key('keydown', 'KeyT'); key('keydown', 'KeyO'); key('keyup', 'KeyO')
    expect(said).toEqual(['on'])
    key('keyup', 'KeyT')
    expect(said).toEqual(['on', 'off'])
  })
  it('lasts from the press to the release, however often the key repeats', () => {
    key('keydown', 'KeyT'); key('keydown', 'KeyT', { repeat: true }); key('keydown', 'KeyW'); key('keyup', 'KeyW')
    expect(said).toEqual(['on'])
    key('keyup', 'KeyT')
    expect(said).toEqual(['on', 'off'])
  })
  // Bug caught: a horn left on because the key came up where the game could not see it.
  it('ends with a pause, typing, another window, or a Command shortcut', () => {
    const ends: (() => void)[] = [
      () => { input.suspended = true; input.suspended = false },
      () => { input.typing = true; input.typing = false },
      () => { target.dispatchEvent(new Event('blur')) },
      () => { key('keydown', 'MetaLeft', { metaKey: true }) },
      () => { input.releaseAll() },
    ]
    for (const end of ends) {
      said.length = 0
      key('keydown', 'KeyT'); end()
      expect(said).toEqual(['on', 'off'])
      key('keyup', 'KeyT')
      expect(said).toHaveLength(2)
    }
    input.suspended = true; said.length = 0; key('keydown', 'KeyT')
    expect(said).toEqual([])
  })
  it('starts again on a press whose last release was lost', () => {
    key('keydown', 'KeyT'); key('keydown', 'KeyT')
    expect(said).toEqual(['on', 'off', 'on'])
  })
  // Bug caught: one of two hands letting go cutting the other's horn.
  it('goes on while anything still holds it', () => {
    key('keydown', 'KeyT'); input.pressHorn('touch'); key('keyup', 'KeyT')
    expect(said).toEqual(['on'])
    input.releaseHorn('touch')
    expect(said).toEqual(['on', 'off'])
  })
})
