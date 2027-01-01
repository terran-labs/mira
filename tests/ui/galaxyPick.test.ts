import { describe, expect, it } from 'vitest'
import { Galaxy, pickLobbyTarget, pickWorld } from '../../src/ui/galaxy/Galaxy'
import { defaultForChannel, sunPortal } from '../../shared/params'

const world = (id: string, x: number, y: number, radius: number, depth: number) => ({ id, x, y, radius, visible: true, depth })

describe('galaxy tap', () => {
  it('keeps the foreground planet pressed while the view settles, unless the gesture is cancelled or dragged', () => {
    const taps: string[] = []
    const front = world('ice', 100, 100, 20, 5), behind = world('moon', 119, 100, 20, 20)
    const galaxy: Galaxy = Object.assign(Object.create(Galaxy.prototype), {
      canvas: { getBoundingClientRect: () => ({ left: 0, top: 0 }), setPointerCapture() {} },
      screen: [behind, front], sunScreen: { x: 0, y: 0, radius: 10, depth: 1 },
      pointers: new Map(), shown: {}, swingPitch: { view: 0 }, swingYaw: { view: 0 },
      reduced: { matches: true }, options: { onTap: (id: string) => { taps.push(id); return true } },
    })
    const press = { pointerId: 1, pointerType: 'touch', clientX: 119, clientY: 100, timeStamp: 0 } as PointerEvent
    for (const gesture of ['tap', 'cancel', 'drag']) {
      front.x = 100
      galaxy['down'](press)
      front.x = 40
      if (gesture === 'drag') galaxy['move']({ ...press, clientX: 140 })
      galaxy['up'](press, gesture !== 'cancel')
    }
    expect(taps).toEqual(['ice'])
  })

  it('takes the world in front when the tap is on two discs, even deeper inside the one behind', () => {
    // Far world B partly behind near world A. The tap is on A's visible disc but nearer B's centre.
    const a = world('a', 200, 300, 40, 8), b = world('b', 250, 300, 40, 20)
    expect(pickWorld([b, a], 232, 300)).toBe('a')
    expect(pickWorld([a, b], 232, 300)).toBe('a')
  })
  it('takes the disc under the tap over a nearer world just missed', () => {
    expect(pickWorld([world('near', 100, 100, 20, 5), world('far', 150, 100, 20, 30)], 135, 100)).toBe('far')
  })
  it('keeps the generous margin for a near miss outside every disc', () => {
    expect(pickWorld([world('a', 100, 100, 10, 9), world('b', 160, 100, 10, 4)], 125, 100)).toBe('a')
    expect(pickWorld([world('a', 100, 100, 10, 9)], 140, 100)).toBeUndefined()
  })
  it('ignores worlds that are not visible', () => {
    expect(pickWorld([{ ...world('a', 100, 100, 30, 1), visible: false }], 100, 100)).toBeUndefined()
  })
})

describe('caption tap', () => {
  const front = world('front', 100, 100, 15, 5), back = world('back', 130, 90, 15, 20)
  const sun = { x: 110, y: 100, radius: 10, depth: 12 }

  it('keeps the caption when a tap only hits another world’s padding', () => {
    expect(pickLobbyTarget([front, back], sun, 100, 118, 22, 'back')).toBe('back')
  })

  it('routes caption padding to a foreground globe and stops at the sun', () => {
    expect(pickLobbyTarget([front, back], sun, 110, 100, 22, 'back')).toBe('front')
    expect(pickLobbyTarget([front, back], sun, 117, 100, 22, 'back')).toBeUndefined()
    expect(pickLobbyTarget([front, back], sun, 117, 100, 22)).toBeUndefined()
  })

  it('opens the Sun only on an exposed part of its disc with the portal enabled', () => {
    const beta = defaultForChannel(sunPortal.def, 'beta'), production = defaultForChannel(sunPortal.def, 'production')
    expect(sunPortal.def.scope).toBe('client')
    expect(beta).toBe(true)
    expect(production).toBe(true)
    expect(pickLobbyTarget([front, back], sun, 117, 100, 22, undefined, true)).toBe('sun')
    expect(pickLobbyTarget([front, back], sun, 117, 100, 22, undefined, false)).toBeUndefined()
    expect(pickLobbyTarget([front, back], sun, 110, 100, 22, undefined, true)).toBe('front')
    expect(pickLobbyTarget([front, back], sun, 110, 100, 22, 'back', true)).toBe('front')
    expect(pickLobbyTarget([front, back], sun, 128, 100, 22, undefined, true)).toBe('back')
  })
})
