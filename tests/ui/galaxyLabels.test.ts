import { describe, expect, it } from 'vitest'
import { pickLobbyTarget } from '../../src/ui/galaxy/Galaxy'
import { captionBlocked, captionBox, captionClearance, captionHidden, captionKey, captionNeedsSnap, captionLayout, captionOptions, captionRows, covered, discClearance, dockButtonBounds, preferPrevious, type CaptionOption, type LabelPlace, type ScreenDisc } from '../../src/ui/galaxy/labels'

const place = (id: string, x: number, y: number, radius: number, depth: number): LabelPlace => ({ id, x, y, radius, visible: true, depth })

describe('planet captions: depth', () => {
  // Bug it catches: a caption written over the planet in front of its own.
  it('fades a planet mostly behind a nearer one, and only then', () => {
    const back = place('back', 100, 100, 20, 10), front = place('front', 104, 100, 30, 5)
    expect(captionHidden(back, [back, front])).toBe(true)
    expect(captionHidden(front, [back, front])).toBe(false)
    expect(captionHidden(back, [back, { ...front, x: 160 }])).toBe(false)
  })
  it('fades a planet behind the sun, not one in front of it', () => {
    const p = place('p', 200, 200, 10, 10)
    expect(captionHidden(p, [p], { x: 200, y: 200, radius: 20, depth: 5 })).toBe(true)
    expect(captionHidden(p, [p], { x: 200, y: 200, radius: 20, depth: 15 })).toBe(false)
  })
  it('measures cover as a share of the disc', () => {
    expect(covered({ x: 0, y: 0, radius: 10 }, { x: 0, y: 0, radius: 20 })).toBe(1)
    expect(covered({ x: 0, y: 0, radius: 10 }, { x: 40, y: 0, radius: 10 })).toBe(0)
  })
})

describe('planet captions: occlusion', () => {
  it('keeps the whole caption clear of globes and the sun at any depth', () => {
    const far = place('far', 300, 300, 20, 20), near = place('near', 310, 335, 18, 10)
    const box = { left: 280, top: 325, right: 305, bottom: 350 }
    expect(captionClearance(box, far, [near])).toBeLessThan(0)
    expect(captionClearance(box, far, [{ ...near, depth: 30 }])).toBeLessThan(0)
    expect(captionClearance(box, far, [], { ...near })).toBeLessThan(0)
    expect(captionClearance({ ...box, right: 290 }, far, [near])).toBeGreaterThan(0)
  })

  it('places the name beside its own globe when a farther globe sits behind the usual caption', () => {
    const world = place('world', 100, 110, 15, 10), other = place('behind', 100, 145, 17, 20)
    const metrics = { scale: 1, name: { width: 65, height: 14 }, biome: { width: 55, height: 11 } }
    const options = captionOptions(world, metrics, { width: 220, height: 200, blockers: [] }, [world, other])
    expect(options.length).toBeGreaterThan(0)
    expect(options.every(({ box }) => captionClearance(box, world, [other]) > 1)).toBe(true)
  })
})

describe('captions and the lobby controls', () => {
  // Bug caught: a caption over the Settings button or reading through the settings card.
  const dock = { left: 600, top: 1000, right: 728, bottom: 1100 }
  it('blocks a caption that touches a control or comes within the margin of one', () => {
    expect(captionBlocked({ left: 560, top: 980, right: 640, bottom: 1010 }, [dock])).toBe(true)
    expect(captionBlocked({ left: 500, top: 960, right: 596, bottom: 995 }, [dock])).toBe(true)
  })
  it('leaves a caption clear of every control alone', () => {
    expect(captionBlocked({ left: 100, top: 400, right: 220, bottom: 440 }, [dock])).toBe(false)
    expect(captionBlocked({ left: 100, top: 400, right: 220, bottom: 440 }, [])).toBe(false)
  })
})

describe('caption placement', () => {
  it('keeps an edge caption inside the viewport', () => {
    const world = place('edge', 5, 370, 30, 10)
    const box = captionBox(world, 405, { width: 100, height: 32 }, 350, 400)!
    expect(box.left).toBeGreaterThanOrEqual(0)
    expect(box.bottom).toBeLessThanOrEqual(400)

  })

  it('uses the free space beside the desktop dock when a wide caption grazes its corner', () => {
    const world = place('archipelago', 1015, 600, 40, 10)
    const dock = { left: 1116, top: 688, right: 1264, bottom: 784 }
    const box = captionBox(world, 650, { width: 220, height: 60 }, 1280, 800, [dock])!
    expect(box.top).toBe(650)
    expect(box.left).toBeLessThan(world.x)
    expect(box.right).toBeGreaterThan(world.x)
    expect(captionBlocked(box, [dock])).toBe(false)
  })

  it('keeps a caption continuous as it crosses the dock’s vertical boundary', () => {
    const world = place('archipelago', 1015, 600, 40, 10)
    const dock = { left: 1116, top: 688, right: 1264, bottom: 784 }
    const near = (top: number) => captionBox(world, top, { width: 220, height: 60 }, 1280, 800, [dock])!
    const justAbove = near(619.5), justInside = near(620.5)
    expect(captionBlocked(justInside, [dock])).toBe(false)
    expect(Math.abs(justAbove.left - justInside.left)).toBeLessThan(1)
  })

  const option = (left: number, width = 90, content: CaptionOption['content'] = 'full'): CaptionOption =>
    ({ box: { left, right: left + width, top: 40, bottom: 70 }, content })

  it('keeps the highlighted name when two names have no non-overlapping placements', () => {
    const idle = { id: 'idle', options: [option(10)], priority: 0 }
    const pointed = { id: 'pointed', options: [option(10)], priority: 3 }
    expect([...captionLayout([idle, pointed]).keys()]).toEqual(['pointed'])
  })

  it('keeps a neighbour’s name by moving a caption and compacting the next conflict', () => {
    const highlighted = { id: 'highlighted', options: [option(10), option(150)], priority: 3 }
    const current = { id: 'current', options: [option(170), option(245, 44, 'name')], priority: 1 }
    const cornered = { id: 'cornered', options: [option(25, 44)], priority: 0 }
    const layout = captionLayout([highlighted, current, cornered])
    expect(layout.size).toBe(3)
    expect(layout.get('highlighted')?.box).toEqual(highlighted.options[1].box)
    expect(layout.get('current')?.content).toBe('name')
    expect(layout.get('cornered')?.box).toEqual(cornered.options[0].box)
  })

  it('tries moving a neighbouring name before accepting a spot in the solar glare', () => {
    const parent = { id: 'parent', priority: 3, options: [option(10), option(150)] }
    const other = { id: 'other', priority: 0, options: [option(25, 44), { ...option(265, 44), inGlare: true as const }] }
    const layout = captionLayout([parent, other])
    expect(layout.get('parent')).toBe(parent.options[1])
    expect(layout.get('other')?.inGlare).toBeUndefined()
  })

  it('keeps the planet in place when a more strongly highlighted moon conflicts', () => {
    const parent = { id: 'alpine', priority: 0, options: [option(10), option(150)] }
    const moon = { id: 'moon', priority: 3, moon: true, options: [option(25, 44)] }
    const crowded = captionLayout([moon, parent])
    expect(crowded.get('alpine')).toBe(parent.options[0])
    expect(crowded.has('moon')).toBe(false)
    const clear = captionLayout([parent, { ...moon, options: [option(190, 44)] }])
    expect(clear.has('moon')).toBe(true)
  })

  it('puts a caption above its globe when the usual place is bright even if the sun is behind', () => {
    const world = place('swamp', 665, 345, 18, 10)
    const sun = { x: 640, y: 424, radius: 16, depth: 20 }
    const metrics = { scale: 1.18, name: { width: 72, height: 13 }, biome: { width: 22, height: 12 } }
    const options = captionOptions(world, metrics, { width: 1280, height: 800, blockers: [] }, [world], sun)
    expect(options[0].inGlare).toBeUndefined()
    expect(options[0].box.bottom).toBeLessThan(world.y - world.radius)
    expect(options.some(option => option.inGlare)).toBe(true)
  })

  const glareBounds = (sun: ScreenDisc) => ({
    bloom: { ...sun, radius: 6 * sun.radius },
    streak: {
      left: sun.x - 16 * sun.radius, right: sun.x + 16 * sun.radius,
      top: sun.y - 1.25 * sun.radius, bottom: sun.y + 1.25 * sun.radius,
    },
  })

  const printedRows = (caption: CaptionOption, metrics: Parameters<typeof captionOptions>[1]) => {
    const rows = [metrics.name]
    if (caption.content === 'full') rows.push(metrics.biome)
    if (caption.content !== 'name' && metrics.count) rows.push(metrics.count)
    return captionRows(caption.box, rows.map(row => ({
      width: row.width * metrics.scale, height: row.height * metrics.scale,
    })), caption.inline, caption.blockEnd)
  }

  it('returns Alpine to a clear centered position below its globe without crowding Moon', () => {
    // These relative positions follow the owner's cropped Alpine and Moon view.
    const alpine = place('alpine', 323, 181, 68, 10)
    const moon = place('moon', 222, 140, 30, 11)
    const places = [alpine, moon]
    const metrics = { scale: 1.9, name: { width: 74, height: 14 }, biome: { width: 0, height: 0 } }
    const space = { width: 566, height: 390, blockers: [] }
    const options = captionOptions(alpine, metrics, space, places)
    const previous = new Map([[alpine.id, captionKey(options.find(option => option.anchor === 'above')!)]])
    const moonCaption = { id: moon.id, priority: 0, moon: true, options: captionOptions(moon,
      { ...metrics, scale: 1.4, moon: true, name: { width: 61, height: 14 } }, space, places) }
    const layout = captionLayout(preferPrevious([{ id: alpine.id, priority: 0, options }, moonCaption], previous))
    const alpineBox = layout.get(alpine.id)!.box
    expect(alpineBox.top).toBeGreaterThan(alpine.y + alpine.radius)
    expect((alpineBox.left + alpineBox.right) / 2).toBeCloseTo(alpine.x)
    expect(discClearance(alpineBox, moon)).toBeGreaterThan(1)
    expect(captionBlocked(alpineBox, [layout.get(moon.id)!.box], 5)).toBe(false)
    const dock = { left: 160, top: 255, right: 470, bottom: 385 }
    const alternative = captionOptions(alpine, metrics, { ...space, blockers: [dock] }, places)[0]
    expect(captionBlocked(alternative.box, [dock])).toBe(false)
    expect(discClearance(alternative.box, moon)).toBeGreaterThan(1)
  })

  it('leaves room for both Desert and Fire in the measured desktop cluster while Fire fades', () => {
    const fire = place('volcanic', 633.868, 453.613, 29.408, 12.34)
    const desert = place('desert', 551.674, 454.354, 31.288, 11.599)
    const places = [fire, desert, place('alpine', 270.615, 537.465, 35.308, 10.278),
      place('archipelago', 519.921, 392.810, 22.992, 15.784), place('ice', 1215.731, 605.216, 61.014, 5.948),
      place('moon', 331.222, 506.565, 15.793, 10.992), place('swamp', 479.084, 484.864, 29.451, 12.322)]
    const sun = { x: 720, y: 450, radius: 18, depth: 12.502 }
    const space = { width: 1440, height: 900, blockers: [] }
    const metrics = { scale: 1.68, name: { width: 56.65625, height: 13.984375 }, biome: { width: 0, height: 0 } }
    const fireOptions = captionOptions(fire, { ...metrics, scale: 1.6, name: { ...metrics.name, width: 32 } }, space, places, sun)
    const desertOptions = captionOptions(desert, metrics, space, places, sun)
    const currentFire = { left: 598.668, top: 491.021, right: 669.068, bottom: 542.221 }
    const reserved = new Map([[fire.id, currentFire], ['swamp', { left: 443.88, top: 522.31, right: 514.28, bottom: 573.51 }]])
    const layout = captionLayout([{ id: fire.id, priority: 1, options: fireOptions },
      { id: desert.id, priority: 0, options: desertOptions }], reserved)
    const fireCaption = layout.get(fire.id)!, desertCaption = layout.get(desert.id)!
    expect(fireCaption.content).toBe(fireOptions[0].content)
    expect(captionBlocked(desertCaption.box, [fireCaption.box, reserved.get('swamp')!], 2)).toBe(false)
    expect(captionClearance(desertCaption.box, desert, places)).toBeGreaterThan(16)
    expect(discClearance(desertCaption.box, glareBounds(sun).bloom)).toBeGreaterThan(0)
  })

  it('recovers the missing Desert name in the recorded desktop crowd without stealing a globe pick', () => {
    // Desktop spin clip from bbc8e563. The report stored globe positions but no text metrics.
    const desert = place('desert', 552.09, 443.18, 29.88, 12.145)
    const fire = place('volcanic', 640.76, 444.42, 28.11, 12.911)
    const mire = place('swamp', 490.41, 470.55, 28.04, 12.969)
    const tropic = place('archipelago', 548.47, 383.16, 22.25, 16.296)
    const places = [fire, desert, mire, tropic,
      place('alpine', 282.73, 513.16, 33.07, 10.965), place('moon', 342.29, 486.80, 14.92, 11.639),
      place('ice', 1184.79, 665.87, 65.35, 5.552)]
    const sun = { x: 720, y: 450, radius: 18, depth: 14 }
    const space = { width: 1440, height: 900, blockers: [
      { left: 12, top: 78, right: 304, bottom: 799 },
      { left: 1276, top: 687, right: 1424, bottom: 884 },
    ] }
    const metrics = { scale: 1.62, name: { width: 92 / 1.62, height: 14 }, biome: { width: 0, height: 0 } }
    const options = captionOptions(desert, metrics, space, places, sun)
    // Reserve the other visible words so the regression cannot pass by moving them.
    const neighbours = new Map([
      [fire.id, { left: 606, top: 383, right: 674, bottom: 414 }],
      [mire.id, { left: 451, top: 504, right: 527, bottom: 533 }],
      [tropic.id, { left: 503, top: 332, right: 591, bottom: 357 }],
    ])
    const candidate = { id: desert.id, priority: 0, options }
    const { bloom, streak } = glareBounds(sun)
    const expectSafe = (caption: CaptionOption) => {
      const { box } = caption
      const [ink] = printedRows(caption, metrics)
      expect(captionBlocked(box, space.blockers)).toBe(false)
      expect(captionBlocked(box, [...neighbours.values()], 2)).toBe(false)
      expect(captionClearance(box, desert, places)).toBeGreaterThan(16)
      expect(discClearance(box, desert)).toBeGreaterThan(1)
      expect(discClearance(box, bloom)).toBeGreaterThan(0)
      expect(captionBlocked(ink, [streak], 0)).toBe(false)
      expect(discClearance(ink, desert)).toBeLessThan(metrics.name.height * metrics.scale)
      for (const x of [box.left, box.right]) {
        for (const y of [box.top, box.bottom]) {
          for (const margin of [6, 16]) {
            expect(pickLobbyTarget(places, sun, x, y, margin, desert.id)).toBe(desert.id)
            expect([undefined, desert.id]).toContain(pickLobbyTarget(places, sun, x, y, margin))
          }
        }
      }
    }
    const recovered = captionLayout([candidate], neighbours).get(desert.id)
    expect(recovered).toBeDefined()
    expectSafe(recovered!)

    const blocker = { left: 500, top: 480, right: 640, bottom: 545 }
    const reserved = captionLayout([candidate], new Map([...neighbours, ['drawn', blocker]])).get(desert.id)
    if (reserved) {
      expectSafe(reserved)
      expect(captionBlocked(reserved.box, [blocker], 2)).toBe(false)
    }
    const dockOptions = captionOptions(desert, metrics, { ...space, blockers: [...space.blockers, blocker] }, places, sun)
    const besideDock = captionLayout([{ ...candidate, options: dockOptions }], neighbours).get(desert.id)
    if (besideDock) {
      expectSafe(besideDock)
      expect(captionBlocked(besideDock.box, [blocker])).toBe(false)
    }
  })

  it('keeps a valid previous fallback and gives ordinary captions first refusal', () => {
    const below = { ...option(10, 44, 'name'), anchor: 'fallback-below-0-0', fallback: true as const }
    const above = { ...option(80, 44, 'name'), anchor: 'fallback-above-0-0', fallback: true as const }
    const crowded = { id: 'crowded', priority: 3, options: [below, above] }
    const previous = new Map([[crowded.id, captionKey(above)]])
    const preferred = preferPrevious([crowded], previous)
    expect(captionLayout(preferred).get(crowded.id)).toBe(above)
    const neighbour = { id: 'neighbour', priority: 0, options: [option(80)] }
    const layout = captionLayout([...preferred, neighbour])
    expect(layout.get(neighbour.id)).toBe(neighbour.options[0])
    expect(layout.get(crowded.id)).toBe(below)
    const normal = { ...option(210), anchor: 'above' }
    expect(captionLayout(preferPrevious([{ ...crowded, options: [normal, below, above] }], previous)).get(crowded.id)).toBe(normal)
  })

  it('keeps both names legible when a neighbouring caption takes the usual glare-free slot', () => {
    const world = place('obsidian', 138, 429, 7, 20)
    const sun = { x: 195, y: 447, radius: 8, depth: 16 }
    const metrics = { scale: 1.04, name: { width: 49, height: 11 }, biome: { width: 44, height: 10 } }
    const options = captionOptions(world, metrics, { width: 390, height: 844, blockers: [] }, [world], sun)
    const alpine = { id: 'alpine', priority: 1, options: [{ ...option(6),
      box: { left: 6, right: 111, top: 384, bottom: 421 } }] }
    const layout = captionLayout([alpine, { id: world.id, priority: 0, options }])
    expect(layout.get(alpine.id)).toBe(alpine.options[0])
    const obsidian = layout.get(world.id)!
    const { bloom, streak } = glareBounds(sun)
    const [name] = printedRows(obsidian, metrics)
    expect(obsidian.inGlare).toBeUndefined()
    expect(captionBlocked(obsidian.box, [alpine.options[0].box], 2)).toBe(false)
    expect(discClearance(obsidian.box, world)).toBeGreaterThan(1)
    expect(discClearance(obsidian.box, bloom)).toBeGreaterThan(0)
    expect(captionBlocked(name, [streak], 0)).toBe(false)
    expect(discClearance(name, world)).toBeLessThan(metrics.name.height * metrics.scale)
  })

  it('accounts for the desktop streak beyond the circular glow', () => {
    const world = place('obsidian', 510, 383, 15, 18)
    const sun = { x: 640, y: 424, radius: 16, depth: 15 }
    const metrics = { scale: 1.08, name: { width: 60, height: 14 }, biome: { width: 50, height: 12 } }
    const options = captionOptions(world, metrics, { width: 1280, height: 800, blockers: [] }, [world], sun)
    const [selected] = options
    const { bloom, streak } = glareBounds(sun)
    const rows = printedRows(selected, metrics)
    expect(selected.inGlare).toBeUndefined()
    expect(discClearance(selected.box, world)).toBeGreaterThan(1)
    expect(discClearance(selected.box, bloom)).toBeGreaterThan(0)
    expect(rows.every(row => !captionBlocked(row, [streak], 0))).toBe(true)
    expect(rows.some(row => discClearance(row, world) < metrics.name.height * metrics.scale)).toBe(true)

    // An option outside the round bloom is still a fallback when its name crosses the streak.
    expect(options.some(candidate => candidate.inGlare && discClearance(candidate.box, bloom) > 0
      && captionBlocked(printedRows(candidate, metrics)[0], [streak], 0))).toBe(true)
  })

  it('keeps the narrower printed row attached after clamping an above-caption to an edge', () => {
    const world = place('alpine', 12, 435, 9, 18)
    const metrics = { scale: 1.16, name: { width: 90.6, height: 11 }, biome: { width: 26.3, height: 11 } }
    const [caption] = captionOptions(world, metrics, { width: 390, height: 442, blockers: [] }, [world])
    expect(caption.content).toBe('full')
    expect(caption.blockEnd).toBe(true)
    expect(caption.inline).toBe('start')
    const [, biome] = captionRows(caption.box, [metrics.name, metrics.biome]
      .map(row => ({ width: row.width * metrics.scale, height: row.height * metrics.scale })), caption.inline, caption.blockEnd)
    expect(biome.left).toBeLessThan(world.x)
    expect(biome.right).toBeGreaterThan(world.x)
    expect(world.y - world.radius - biome.bottom).toBeLessThan(metrics.name.height * metrics.scale)
  })

  it('uses the unused height of the hit target to keep printed rows next to an above-caption globe', () => {
    const world = place('ice', 351, 415, 4, 23)
    const metrics = { scale: 1, name: { width: 97, height: 11 }, biome: { width: 39, height: 11 } }
    const [caption] = captionOptions(world, metrics, { width: 390, height: 427, blockers: [] }, [world])
    expect(caption.blockEnd).toBe(true)
    expect(caption.box.bottom - caption.box.top).toBeGreaterThan(metrics.name.height + metrics.biome.height)
    const [, biome] = captionRows(caption.box, [metrics.name, metrics.biome], caption.inline, caption.blockEnd)
    expect(world.y - world.radius - biome.bottom).toBeLessThan(metrics.name.height)
  })

  it('bottom-aligns desktop captions placed above their globe so min-height padding does not widen the gap', () => {
    const world = place('swamp', 640, 310, 14, 18)
    const sun = { x: 640, y: 424, radius: 16, depth: 15 }
    for (const scale of [0.9, 1.0]) {
      const metrics = { scale, name: { width: 70, height: 14 }, biome: { width: 32, height: 12 } }
      const [caption] = captionOptions(world, metrics, { width: 1280, height: 800, blockers: [] }, [world], sun)
      expect(caption.anchor).toBe('above')
      expect(caption.blockEnd).toBe(true)
      const [, biome] = captionRows(caption.box, [metrics.name, metrics.biome]
        .map(row => ({ width: row.width * scale, height: row.height * scale })), caption.inline, caption.blockEnd)
      expect(world.y - world.radius - biome.bottom).toBeLessThanOrEqual(5 * scale + 0.01)
    }
  })

  it('drops a moon when every local option is inside the solar glare', () => {
    const world = place('moon', 55, 60, 10, 10)
    const sun = { x: 100, y: 100, radius: 30, depth: 20 }
    const space = { width: 200, height: 200, blockers: [] }
    const metrics = { scale: 1, name: { width: 50, height: 12 }, biome: { width: 40, height: 10 } }
    expect(captionOptions(world, metrics, space, [world], sun).some(option => option.inGlare)).toBe(true)
    expect(captionOptions(world, { ...metrics, moon: true }, space, [world], sun)).toEqual([])
  })

  it('unions DOMRect-like button edges without sending invalid dock coordinates to projection', () => {
    const rect = (left: number, top: number, right: number, bottom: number) => Object.create({
      get left() { return left },
      get top() { return top },
      get right() { return right },
      get bottom() { return bottom },
    })
    const empty = rect(0, 0, 0, 0)
    const invalid = rect(Number.NaN, 687, 1424, Number.POSITIVE_INFINITY)
    const search = rect(1336, 687, 1380, 733)
    const settings = rect(1276, 736, 1424, 780)

    expect(dockButtonBounds([empty, invalid])).toBeUndefined()
    expect(dockButtonBounds([search])).toEqual({ left: 1336, top: 687, right: 1380, bottom: 733 })
    expect(dockButtonBounds([empty, search, invalid, settings])).toEqual({ left: 1276, top: 687, right: 1424, bottom: 780 })
  })

  it('keeps the recorded desktop Glacial name out of the occupied dock', () => {
    const dock = dockButtonBounds([
      { left: 1336, top: 687, right: 1380, bottom: 733 },
      { left: 1380, top: 687, right: 1424, bottom: 733 },
      { left: 1276, top: 736, right: 1424, bottom: 780 },
      { left: 1276, top: 788, right: 1424, bottom: 832 },
      { left: 1276, top: 840, right: 1424, bottom: 884 },
      { left: 0, top: 0, right: 0, bottom: 0 }, // hidden compact controls
    ])!
    expect(dock).toEqual({ left: 1276, top: 687, right: 1424, bottom: 884 })
    const held = place('ice', 1248.1, 673.7, 59.3, 6.12)
    const sun = { x: 720, y: 450, radius: 18, depth: 12.5 }
    const metrics = { scale: 1.9, name: { width: 63.1, height: 14 }, biome: { width: 0, height: 0 } }
    const space = { width: 1440, height: 900, blockers: [dock] }
    const captured = { left: 1188.2, top: 742.4, right: 1308, bottom: 803.2 }
    expect(captionBlocked(captured, space.blockers)).toBe(true)
    const [caption] = captionOptions(held, metrics, space, [held], sun)
    expect(caption).toBeDefined()
    expect(captionBlocked(caption.box, space.blockers)).toBe(false)
    const [ink] = captionRows(caption.box, [{ width: metrics.name.width * metrics.scale, height: metrics.name.height * metrics.scale }],
      caption.inline, caption.blockEnd)
    expect(discClearance(ink, held)).toBeLessThan(metrics.name.height * metrics.scale)
  })

  it('keeps the full caption above its disc if the dock takes the preferred place below', () => {
    const world = place('world', 100, 100, 18, 10)
    const metrics = { scale: 1, name: { width: 60, height: 14 }, biome: { width: 83, height: 11 } }
    const dock = { left: 50, right: 150, top: 122, bottom: 200 }
    const options = captionOptions(world, metrics, { width: 200, height: 200, blockers: [dock] }, [world])
    expect(options[0].content).toBe('full')
    expect(options[0].box.bottom).toBeLessThan(world.y - world.radius)
    expect(options.every(({ box }) => !captionBlocked(box, [dock]))).toBe(true)
  })

  it('uses the side if foreground bodies block both vertical placements', () => {
    const world = place('world', 100, 100, 15, 10)
    const foreground = [place('near-top', 100, 60, 19, 5), place('near-bottom', 100, 140, 19, 5)]
    const metrics = { scale: 1, name: { width: 60, height: 14 }, biome: { width: 55, height: 11 } }
    const options = captionOptions(world, metrics, { width: 220, height: 200, blockers: [] }, [world, ...foreground])
    const { box, content } = options[0]
    expect(content).toBe('full')
    expect(box.right < world.x - world.radius || box.left > world.x + world.radius).toBe(true)
  })

  it('offers only a reachable name and count if the biome row is too wide', () => {
    const world = place('world', 70, 65, 14, 10)
    const metrics = { scale: 1, name: { width: 44, height: 12 }, biome: { width: 145, height: 11 }, count: { width: 50, height: 10 } }
    const options = captionOptions(world, metrics, { width: 140, height: 130, blockers: [] }, [world])
    expect(options[0].content).toBe('with-count')
    expect(options.some(option => option.content === 'name')).toBe(true)
    expect(options.every(({ box }) => box.right - box.left >= 44 && box.bottom - box.top >= 24)).toBe(true)
  })

  it('leaves the whole target clear of the sun and foreground and omits a wholly covered world', () => {
    const world = place('world', 90, 80, 18, 10)
    // Most of this disc is covered, but its exposed side still has a name and hit target.
    const front = place('front', 96, 80, 20, 5)
    const sun = { x: 100, y: 40, radius: 12, depth: 4 }
    const metrics = { scale: 1, name: { width: 55, height: 12 }, biome: { width: 48, height: 11 } }
    const space = { width: 250, height: 200, blockers: [] }
    const options = captionOptions(world, metrics, space, [world, front], sun)
    expect(options.length).toBeGreaterThan(0)
    expect(options.every(({ box }) => captionClearance(box, world, [front], sun) > 1)).toBe(true)
    expect(captionOptions(world, metrics, space, [world], { ...world, depth: 5 })).toEqual([])
  })

  it('avoids another caption reserved box while allowing a caption to reuse its own', () => {
    const opt = (left: number, top: number): CaptionOption => ({
      content: 'full', anchor: 'below',
      box: { left, top, right: left + 60, bottom: top + 24 },
    })
    const candidates = [
      { id: 'desert', priority: 1, options: [opt(100, 100), opt(200, 100)] },
      { id: 'volcanic', priority: 1, options: [opt(200, 100), opt(300, 100)] },
    ]
    const reserved = new Map([['desert', { left: 200, top: 100, right: 260, bottom: 124 }]])
    const out = captionLayout(candidates, reserved)
    expect(out.get('desert')?.box.left).toBe(100)
    expect(out.get('volcanic')?.box.left).toBe(300)
    // Desert itself can still take its own reserved box when its preferred option is unavailable
    const ownOnly = [{ id: 'desert', priority: 1, options: [opt(200, 100)] }]
    expect(captionLayout(ownOnly, reserved).get('desert')?.box.left).toBe(200)
  })
})

describe('caption reanchoring', () => {
  const anchor = { x: 200, y: 300 }
  it('reanchors a returning caption even when its stale position is nearby', () => {
    expect(captionNeedsSnap(true, anchor, anchor, 390)).toBe(true)
  })
  it('reanchors a visible caption across a large camera jump', () => {
    expect(captionNeedsSnap(false, { x: 500, y: 300 }, anchor, 900)).toBe(true)
  })
  it('tracks small orbital steps continuously', () => {
    expect(captionNeedsSnap(false, { x: 198, y: 303 }, anchor, 390)).toBe(false)
  })
})

describe('private twin captions on narrow phones (#148)', () => {
  // Bug (#148): a smaller private companion sitting 6 px beside its public parent at depth + 1e-3
  // had every centered caption rejected against its parent disc on a 360x780 viewport.
  it('places a private twin caption clear of its paired parent disc mid-screen and near the right edge', () => {
    const space = {
      width: 360,
      height: 780,
      blockers: [{ left: 260, top: 690, right: 352, bottom: 772 }],
    }
    const privateMetrics = { scale: 1.04, name: { width: 108, height: 22 }, biome: { width: 104, height: 10 } }
    const publicMetrics = { scale: 1.12, name: { width: 74, height: 12 }, biome: { width: 86, height: 10 } }

    for (const parentX of [170, 295]) {
      const parent = place('volcanic', parentX, 340, 14, 10)
      const twinRadius = Math.max(5, parent.radius * 0.64)
      const offset = parent.radius + 6 + twinRadius
      const twin = place('volcanic:private', parent.x + offset, parent.y, twinRadius, parent.depth + 1e-3)
      const places = [parent, twin]

      const pubOpts = captionOptions(parent, publicMetrics, space, places)
      const privOpts = captionOptions(twin, { ...privateMetrics, twinOf: parent }, space, places)
      expect(privOpts.length).toBeGreaterThan(0)
      for (const opt of privOpts) {
        expect(captionClearance(opt.box, twin, places)).toBeGreaterThan(1)
        expect(captionBlocked(opt.box, space.blockers)).toBe(false)
        expect(opt.box.left).toBeGreaterThanOrEqual(0)
        expect(opt.box.right).toBeLessThanOrEqual(space.width)
      }

      const layout = captionLayout([
        { id: parent.id, priority: 1, options: pubOpts },
        { id: twin.id, priority: 1, options: privOpts },
      ])
      const pubBox = layout.get(parent.id)?.box
      const privBox = layout.get(twin.id)?.box
      expect(pubBox).toBeDefined()
      expect(privBox).toBeDefined()
      const separated =
        privBox!.right <= pubBox!.left || privBox!.left >= pubBox!.right ||
        privBox!.bottom <= pubBox!.top || privBox!.top >= pubBox!.bottom
      expect(separated).toBe(true)
    }
  })

  it('places a private twin caption clear of both its parent and the sun when squeezed between them', () => {
    const space = {
      width: 360,
      height: 780,
      blockers: [
        { left: 214, top: 540, right: 350, bottom: 684 },
        { left: 6, top: 690, right: 168, bottom: 778 },
      ],
    }
    const sun = { x: 180, y: 390, radius: 7.2, depth: 16.47 }
    const parent = place('obsidian', 127.2, 398.8, 8.2, 14.65)
    const twin = place('obsidian:private', 146.7, 398.8, 5.2, 14.651)
    const badlands = place('badlands', 196.9, 434.3, 13.4, 11.31)
    const places = [parent, twin, badlands]
    const pubMetrics = { scale: 1.2, name: { width: 54, height: 12 }, biome: { width: 93, height: 10 } }
    const privMetrics = { scale: 1.0, name: { width: 116, height: 21.25 }, biome: { width: 112, height: 10 }, twinOf: parent }

    const pubOpts = captionOptions(parent, pubMetrics, space, places, sun)
    const privOpts = captionOptions(twin, privMetrics, space, places, sun)
    expect(privOpts.length).toBeGreaterThan(0)
    const layout = captionLayout([
      { id: parent.id, priority: 1, options: pubOpts },
      { id: twin.id, priority: 1, options: privOpts },
    ])
    const pubBox = layout.get(parent.id)?.box
    const privBox = layout.get(twin.id)?.box
    expect(pubBox).toBeDefined()
    expect(privBox).toBeDefined()
    expect(captionClearance(privBox!, twin, places, sun)).toBeGreaterThan(1)
    expect(
      privBox!.right <= pubBox!.left || privBox!.left >= pubBox!.right ||
      privBox!.bottom <= pubBox!.top || privBox!.top >= pubBox!.bottom,
    ).toBe(true)
  })
})

describe('a crowded name wraps as a last resort (#747)', () => {
  // Bug it catches: Corecyne Deep (Alpine) beside its moon on a 390 x 844 phone had no name at all:
  // every single-line place collided with Desert's name below, Mire's globe above or the screen
  // edge. Geometry measured in the lobby at both crowded arrival headings (clock held at 0).
  type Fixture = {
    width: number; height: number; blockers: number[][]; sun: number[]
    places: [string, number, number, number, number][]
    metrics: Record<string, { scale: number; name: number[]; biome: number[]; moon?: true; wrap?: number[][] }>
    previous: Record<string, string>
  }
  // Measured in the lobby at 390 x 844 (caption metrics are before each name's scale).
  const POSES: Record<string, Fixture> = {
    'yaw 4.920': {
      width: 390, height: 844, sun: [195,422,7.8,16.26],
      blockers: [[292,743,380,834],[129.61,796.86,260.39,827.14],[106.56,160.13,283.44,220.21]],
      places: [
        ['volcanic', 212.76, 417.87, 9.31, 16.89],
        ['desert', 192.16, 443.04, 11.56, 13.61],
        ['alpine', 82.9, 447.58, 11.94, 13.17],
        ['archipelago', 272.41, 447.51, 11.72, 13.42],
        ['ice', 199.92, 386.64, 6.29, 24.99],
        ['moon', 103.47, 444.13, 5.44, 13.82],
        ['swamp', 152.82, 406.55, 8.57, 18.36],
      ],
      metrics: {
        volcanic: { scale: 1.24, name: [74.17,11.98], biome: [16.63,10], wrap: [[56.97,11.98],[12.77,11.98]] },
        desert: { scale: 1.48, name: [103.64,11.98], biome: [31,10], wrap: [[61.56,11.98],[37.64,11.98]] },
        alpine: { scale: 1.52, name: [100.94,11.98], biome: [29.16,10], wrap: [[65.31,11.98],[31.19,11.98]] },
        archipelago: { scale: 1.5, name: [63.45,11.98], biome: [28.48,10] },
        ice: { scale: 1.02, name: [71.03,11.98], biome: [31.8,10] },
        moon: { scale: 1, name: [90.03,11.98], biome: [25.88,10], moon: true, wrap: [[57.86,11.98],[27.73,11.98]] },
        swamp: { scale: 1.18, name: [55.75,11.98], biome: [20.94,10], wrap: [[42.25,11.98],[9.06,11.98]] },
      },
      previous: {
        volcanic: 'name|right||0',
        desert: 'full|below||0',
        archipelago: 'name|lower-right||0',
        ice: 'full|outward-above|start|1',
        swamp: 'full|left||0',
      },
    },
    'yaw 4.950 (arrival phase 85 s)': {
      width: 390, height: 844, sun: [195,422,7.8,16.26],
      blockers: [[292,743,380,834],[129.61,796.86,260.39,827.14],[106.56,160.14,283.44,220.22]],
      places: [
        ['volcanic', 212.92, 417.96, 9.32, 16.88],
        ['desert', 191.61, 443.02, 11.55, 13.61],
        ['alpine', 82.57, 446.83, 11.88, 13.24],
        ['archipelago', 272.3, 448.03, 11.76, 13.37],
        ['ice', 200.89, 386.66, 6.3, 24.98],
        ['moon', 103.17, 443.51, 5.42, 13.88],
        ['swamp', 153.12, 406.35, 8.55, 18.39],
      ],
      metrics: {
        volcanic: { scale: 1.24, name: [74.16,11.98], biome: [16.63,10], wrap: [[56.97,11.98],[12.77,11.98]] },
        desert: { scale: 1.48, name: [103.63,11.98], biome: [31,10], wrap: [[61.56,11.98],[37.64,11.98]] },
        alpine: { scale: 1.52, name: [100.92,11.98], biome: [29.16,10], wrap: [[65.31,11.98],[31.19,11.98]] },
        archipelago: { scale: 1.5, name: [63.45,11.98], biome: [28.48,10] },
        ice: { scale: 1.02, name: [71.03,11.98], biome: [31.8,10] },
        moon: { scale: 1, name: [90,11.98], biome: [25.88,10], moon: true, wrap: [[57.86,11.98],[27.73,11.98]] },
        swamp: { scale: 1.18, name: [55.73,11.98], biome: [20.94,10], wrap: [[42.25,11.98],[9.06,11.98]] },
      },
      previous: {
        volcanic: 'name|right||0',
        desert: 'full|below||0',
        archipelago: 'name|lower-right||0',
        ice: 'full|outward-above|start|1',
        swamp: 'full|left||0',
      },
    },
  }
  const size = ([width, height]: number[]) => ({ width, height })
  const layoutAt = (pose: Fixture, { wraps = true, without = [] as string[], previous = pose.previous } = {}) => {
    const places = pose.places.map(([id, x, y, radius, depth]) => place(id, x, y, radius, depth)).filter(p => !without.includes(p.id))
    const [sx, sy, sr, sd] = pose.sun, sun = { x: sx, y: sy, radius: sr, depth: sd }
    const space = { width: pose.width, height: pose.height, blockers: pose.blockers.map(([left, top, right, bottom]) => ({ left, top, right, bottom })) }
    const candidates = places.map(p => {
      const m = pose.metrics[p.id]
      const wrap = wraps && m.wrap ? [size(m.wrap[0]), size(m.wrap[1])] as const : undefined
      return { id: p.id, priority: p.id === 'volcanic' ? 1 : 0, moon: m.moon,
        options: captionOptions(p, { scale: m.scale, name: size(m.name), biome: size(m.biome), moon: m.moon, wrap }, space, places, sun) }
    }).filter(c => c.options.length)
    return { places, layout: captionLayout(preferPrevious(candidates, new Map(Object.entries(previous)))) }
  }
  for (const [name, pose] of Object.entries(POSES)) {
    it(`names Alpine and Desert at ${name}, wrapping only Alpine and moving no other name`, () => {
      const { places, layout } = layoutAt(pose)
      const alpine = layout.get('alpine'), desert = layout.get('desert')
      expect(alpine?.wrap).toBe(true)
      expect(alpine?.content).toBe('name')
      expect(desert?.wrap).toBeUndefined()
      // Its first line starts half a line or more off Desert's row, so the two do not read as one name.
      expect(Math.abs(alpine!.box.top - desert!.box.top)).toBeGreaterThanOrEqual((alpine!.box.bottom - alpine!.box.top) / 4)
      // Every other name keeps the place it has without the wrap.
      const plain = layoutAt(pose, { wraps: false }).layout
      expect(plain.has('alpine')).toBe(false)
      for (const [id, option] of plain) expect(layout.get(id), id).toEqual(option)
      // The wrapped name is on screen, clear of every globe but its own and of every other name, and beside its own.
      const box = alpine!.box, own = places.find(p => p.id === 'alpine')!
      expect(box.left).toBeGreaterThanOrEqual(0); expect(box.right).toBeLessThanOrEqual(pose.width)
      for (const p of places) if (p.id !== 'alpine') expect(discClearance(box, p), p.id).toBeGreaterThan(0)
      for (const [id, option] of layout) if (id !== 'alpine') {
        const o = option.box
        expect(o.right + 2 <= box.left || o.left >= box.right + 2 || o.bottom + 2 <= box.top || o.top >= box.bottom + 2, id).toBe(true)
      }
      expect(box.left < own.x && box.right > own.x).toBe(true)
      expect(discClearance(box, own)).toBeLessThan(pose.metrics.alpine.name[1] * pose.metrics.alpine.scale)
    })
  }
  it('takes a single line whenever one is free, and returns to it from a wrap', () => {
    const pose = Object.values(POSES)[0]
    const free = layoutAt(pose, { without: ['desert'] }).layout.get('alpine')
    expect(free).toBeDefined()
    expect(free?.wrap).toBeUndefined()
    const back = layoutAt(pose, { without: ['desert'], previous: { ...pose.previous, alpine: captionKey(layoutAt(pose).layout.get('alpine')!) } }).layout.get('alpine')
    expect(back?.wrap).toBeUndefined()
    expect(back).toEqual(free)
  })
})
