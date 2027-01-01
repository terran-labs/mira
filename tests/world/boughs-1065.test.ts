import { expect, it } from 'vitest'
import { meetReply, meetThrough, type MeetGround, type Whereabouts } from '../../src/world/creatures/meet'
import { behindBoughs, boughsOf, type Stood } from '../../src/world/terrain/conifers/boughs'
import { CONIFER_VARIANTS } from '../../src/world/terrain/conifers/coniferVariants'
import { coniferVariants } from '../../src/world/terrain/conifers/coniferForest'

// The black bears' link opened with a fir's boughs across the whole picture, because every tree was taken for one round crown:
// a lens behind a fir passed for free, and one in the open beside a bare pine did not (27 December 2026, #1065).
it('says a fir hides what stands behind it, and a bare pine or an open meadow does not', () => {
  const near = (d: number) => d
  const hidden = (form: string, from: [number, number], to: [number, number]) => {
    const { base, detail } = coniferVariants()[CONIFER_VARIANTS.findIndex(one => one.form === form)], boughs = boughsOf(base, detail)
    let sum = 0
    for (let turn = 0; turn < 12; turn++) {
      const tree: Stood = { x: 0, y: -.4, z: 0, yaw: turn * Math.PI / 6, girth: 1, height: 1, boughs }
      sum += behindBoughs([tree], { x: from[0], y: 1.2, z: from[1] }, { x: to[0], y: .7, z: to[1] }, near) / 12
    }
    return sum
  }
  // Past the trunk on one side of it, 1.5 m off: right through the crown.
  expect(hidden('fir', [-7, 1.5], [7, 1.5])).toBeGreaterThan(.6)
  expect(hidden('hemlock', [-7, 1.5], [7, 1.5])).toBeGreaterThan(.6)
  expect(hidden('sierraPine', [-7, 1.5], [7, 1.5])).toBeLessThan(.1)
  expect(hidden('fir', [-7, 6.5], [7, 6.5])).toBe(0)
  // No tree lets anybody look through its trunk.
  expect(hidden('sierraPine', [-7, 0], [7, 0])).toBe(1)
})

// The link's lens stood behind the mother's own tree while two cubs played in the open 11 m from it, and a visitor saw needles.
it('meets a cub in the open while boughs hide the mother, and the mother while nothing does', () => {
  const bears = [{ x: 0, z: 0, tall: 1.14, long: 1.95 }, { x: 11, z: 0, tall: .56, long: .95 }]
  const ask = (_t: number, name = 'black-bear'): Whereabouts => {
    const i = name === 'black-bear' ? 0 : 1, all = bears.map(one => ({ ...one, y: 0, hx: 0, hz: 1 }))
    return { ...all[i], herd: [all[1 - i]], keep: 8, openly: true, about: () => ({ home: 0, way: [] }) }
  }
  const met = (under: number) => meetReply('black-bear', ask, 0, {
    heightAt: () => 0, liquidHeightAt: () => -Infinity, lavaAt: () => false, upAt: () => 1,
    boughs: () => (_from, to) => Math.hypot(to.x, to.z) < under ? .9 : 0,
  } satisfies MeetGround, 1.6)
  const open = met(0), hidden = met(4)
  if (!open?.position || !hidden?.position) throw Error('no start on a flat meadow')
  expect(open.pose && open.follow).toBe('black-bear')
  expect(hidden.pose && hidden.follow).toBe('black-bear:1')
})

// A visitor was put beside a cub, and as the cover lifted the mother was met instead, with a branch before her face from there.
it.each([['stands still', false], ['turns round at play', true]])('stays with a cub that %s while the mother is behind boughs from where the vehicle stands', (_does, turns) => {
  const bears = [{ x: 0, z: 0, tall: 1.14, long: 1.95 }, { x: 11, z: 0, tall: .56, long: .95 }]
  const ask = (t: number, name = 'black-bear'): Whereabouts => {
    const i = name === 'black-bear' ? 0 : 1, all = bears.map(one => ({ ...one, y: 0, hx: 0, hz: one.tall < 1 && turns && t > 4 ? -1 : 1 }))
    return { ...all[i], herd: [all[1 - i]], keep: 8, openly: true, about: () => ({ home: 0, way: [] }) }
  }
  const visit = (covered: (from: { x: number; z: number }) => boolean, mine?: { x: number; z: number }) => meetReply('black-bear', ask, 0, {
    heightAt: () => 0, liquidHeightAt: () => -Infinity, lavaAt: () => false, upAt: () => 1,
    boughs: () => (from, to) => Math.hypot(to.x, to.z) < 4 && covered(from) ? .9 : 0,
  } satisfies MeetGround, 1.6, [], 0, mine)
  const taken = visit(() => true)
  if (!taken?.position) throw Error('no start on a flat meadow')
  expect(taken.follow).toBe('black-bear:1')
  const { x, z } = taken.position, side = Math.atan2(x, z)
  // Now she is hidden from the visitor's half of the meadow only.
  const lifted = visit(from => Math.cos(Math.atan2(from.x, from.z) - side) > -.2, { x, z })
  if (!lifted?.position) throw Error('no start as the cover lifts')
  expect(Math.hypot(lifted.position.x - x, lifted.position.z - z)).toBeLessThan(.1)
  expect(lifted.pose && lifted.follow).toBe('black-bear:1')
})

// On a computer the family stood a tenth of the picture high and dark under the firs, and had to be looked for (28 December 2026).
it('draws a family that stands together closer, from the same place, and never leaves one of them out for it', () => {
  const flat = { heightAt: () => 0, liquidHeightAt: () => -Infinity, lavaAt: () => false, upAt: () => 1 } satisfies MeetGround
  const family = (apart: number, close: Whereabouts['close']) => (_t: number, name = 'black-bear'): Whereabouts => {
    const all = [0, 1, 2].map(i => ({ x: i * apart, y: 0, z: i, hx: 0, hz: 1, tall: i ? .65 : 1.14 })), i = name === 'black-bear' ? 0 : Number(name.slice(-1))
    return { ...all[i], herd: all.filter((_, k) => k !== i), keep: 8, long: 1.95, company: 2, openly: true, close, about: () => ({ home: 0, way: [] }) }
  }
  for (const aspect of [1.6, 390 / 844]) for (const apart of [1.2, 2.5, 5]) {
    const shot = (margin: number, close?: Whereabouts['close']) => {
      const start = meetReply('black-bear', family(apart, close), 0, flat, aspect)
      if (!start?.position || !start.pose) throw Error('no lens on a flat meadow')
      const { pose } = start, all = family(apart, close)(0), whole = [all, ...all.herd!].map(one => [0, one.tall!].every(up => { const at = meetThrough(pose, one.x, up, one.z!, aspect); return Math.min(at.at, 1 - at.at, at.up, 1 - at.up) > margin }))
      return { pose, whole, high: meetThrough(pose, 0, 1.14, 0, aspect).up - meetThrough(pose, 0, 0, 0, aspect).up }
    }
    const far = shot(aspect < 1 ? .33 : .1), near = shot(0, { wide: 47, upright: 62 }), say = `${apart} m apart on ${aspect}`
    expect([near.pose.x, near.pose.y, near.pose.z], say).toEqual([far.pose.x, far.pose.y, far.pose.z])
    expect(near.whole.map((one, i) => one || !far.whole[i]), say).toEqual([true, true, true])
    if (apart < 2) expect(near.high / far.high, say).toBeGreaterThan(aspect < 1 ? 1.1 : 1.25)
  }
})

// On a phone the lens stepped back to hold all three, and a visitor saw a forest with a bear in it (28 December 2026).
it('gives an upright phone the mother herself, large, wherever she stands clear, and a computer the family', () => {
  const bears = [{ x: 0, z: 0, tall: 1.14, long: 1.95 }, { x: 5, z: 1, tall: .56, long: .95 }, { x: -5, z: 1, tall: .56, long: .95 }], phone = 390 / 844
  const visit = (aspect: number, open: number, stands = false) => {
    const ask = (t: number, name = 'black-bear'): Whereabouts => {
      const i = name === 'black-bear' ? 0 : Number(name.slice(-1)), all = bears.map((one, k) => ({ ...one, tall: one.tall * (!k && stands && Math.abs(t - 10) < 1.5 ? 1.64 : 1), y: 0, hx: 0, hz: 1 }))
      return { ...all[i], herd: all.filter((_, k) => k !== i), keep: 8, company: 2, uprightAlone: true, openly: true, close: { wide: 47, upright: 62 }, about: () => ({ home: 0, way: [] }) }
    }
    const start = meetReply('black-bear', ask, 0, {
      heightAt: () => 0, liquidHeightAt: () => -Infinity, lavaAt: () => false, upAt: () => 1,
      // She is seen only from that far round her face, radians.
      boughs: () => (from, to) => Math.hypot(to.x, to.z) < 2 && Math.abs(Math.atan2(from.x, from.z)) > open ? .9 : 0,
    } satisfies MeetGround, aspect)
    if (!start?.position || !start.pose) throw Error('no lens on a flat meadow')
    const { pose, follow } = start, high = (at: { x: number; z: number; tall: number }) => meetThrough(pose, at.x, at.tall, at.z, aspect).up - meetThrough(pose, at.x, 0, at.z, aspect).up
    return { follow, high: high(bears[0]), back: Math.hypot(pose.x, pose.z) }
  }
  // Her lens is placed for her as she stands up, and she is on her feet again when the cover lifts.
  expect(visit(phone, 4, true).high * 844).toBeGreaterThanOrEqual(100)
  // From one of twelve sides, which is few enough for a computer to look at a cub first.
  for (const open of [4, .4]) {
    const her = visit(phone, open)
    expect(her.follow, `${open}`).toBe('black-bear')
    expect(her.high * 844, `${open}`).toBeGreaterThanOrEqual(100)
  }
  expect(visit(phone, 0).follow).not.toBe('black-bear')
  expect(visit(1.6, 4).back).toBeGreaterThan(visit(phone, 4).back + 1)
})
