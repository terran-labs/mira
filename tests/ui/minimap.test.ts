import { describe, expect, it } from 'vitest'
import { Quaternion, Vector3, Matrix4 } from 'three'
import { ARROW, FORMS, MAP_LUMA, Minimap, RIM, RIM_AURA_STOPS, UNITS, ZORB_DOT, cameraHeading, followTurn, turnOffset, heightPixels, mapPoint, mapScroll, markColor, markShades, markLook, placeMark, placePole, rimArrowMetrics, rimFade, type MarkPlace } from '../../src/ui/Minimap'
import type { Terrain } from '../../src/world/Terrain'
import { wrapDelta } from '../../shared/wrap'

describe('minimap projection and terrain cache', () => {
  it('maps world center and corners without swapping north and east', () => {
    expect(mapPoint(0, 0, 600, 160)).toEqual([80, 80])
    expect(mapPoint(-300, -300, 600, 160)).toEqual([0, 0])
    expect(mapPoint(300, 300, 600, 160)).toEqual([160, 160])
  })
  it('samples exactly once per pixel and shades height differences', () => {
    let calls = 0
    const pixels = heightPixels({ size: 600, heightAt(x) { calls++; return x } }, 8)
    expect(calls).toBe(64); expect(pixels.length).toBe(256)
    expect(pixels[28]).toBeGreaterThan(pixels[0]); expect(pixels[3]).toBe(255)
  })
  it('shades a magma cave roof like the ground a driver stands on above it', () => {
    const roof = (x: number, z: number) => 150 + x * 0.3 - z * 0.1
    const floor = (x: number, z: number) => Math.abs(x) < 20 && Math.abs(z) < 20 ? 30 : roof(x, z)
    const surface = { size: 128, heightAt: roof, mapColourAt: () => 0x887766 }
    const chamber = {
      ...surface, heightAt: floor,
      viewHeightAt: (x: number, z: number, y: number) => y >= roof(x, z) ? roof(x, z) : floor(x, z),
    }
    expect(heightPixels(chamber, 8)).toEqual(heightPixels(surface, 8))
  })
})

const size = 600, perMetre = UNITS / size, rim = RIM * size / 2, far = size * Math.SQRT1_2
const place = (): MarkPlace => ({ x: 0, y: 0, distance: 0, bearing: 0, blend: 0 })

describe('polar minimap marker', () => {
  it('arrives at the summit from either side and passes through on crossing', () => {
    const pole = { x: 0, z: -110 }, marker = place()
    for (const offset of [-40, -1, 0, 1, 40]) {
      placePole(pole.x, pole.z + offset, size, pole, marker)
      expect(marker.x).toBe(0)
      expect(marker.y).toBeCloseTo(-offset * perMetre)
      expect(marker.blend).toBe(0)
    }
  })

  it('projects the nearest copy before turning the map', () => {
    const pole = { x: -size / 2 + 20, z: -110 }, x = size / 2 - 10, z = pole.z + 15
    const marker = place(), copy = place()
    placePole(x, z, size, pole, marker)
    placePole(x - size, z + size, size, pole, copy)
    expect(copy).toEqual(marker)
    const turned = turnOffset(marker.x, marker.y, Math.PI / 2, { x: 0, y: 0 })
    expect(turned.x).toBeCloseTo(15 * perMetre)
    expect(turned.y).toBeCloseTo(30 * perMetre)
  })

  it('keeps the rim compass at long range and without a summit', () => {
    const marker = place()
    placePole(size / 2, 0, size, { x: 0, z: 0 }, marker)
    expect(marker.blend).toBe(1)
    placePole(0, 0, size, { x: 0, z: 0 }, marker)
    expect(marker.blend).toBe(0)
    placePole(0, 0, size, null, marker)
    expect(marker.blend).toBe(1)
  })
})

const hue = (hex: string): number => {
  const v = parseInt(hex.slice(1), 16), r = (v >> 16 & 255) / 255, g = (v >> 8 & 255) / 255, b = (v & 255) / 255
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b)
  return (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4) * 60
}

describe('people and bots on the minimap', () => {
  it('draws a person larger and brighter than a bot at the same distance, on the map and off it', () => {
    expect(ARROW.person).toBeGreaterThan(ARROW.bot)
    for (let d = rim; d <= far; d += 4) {
      const f = rimFade(d, rim, far), person = markLook('person', f), bot = markLook('bot', f)
      expect(person.radius).toBeGreaterThan(bot.radius)
      expect(person.alpha).toBeGreaterThan(bot.alpha)
    }
  })
  it('draws an arrow inside the rim and a dot outside it, at the bearing toward the vehicle', () => {
    const inside = placeMark(rim * .5, 0, perMetre, 10, place())
    expect(inside.blend).toBe(0); expect(inside.x).toBeCloseTo(rim * .5 * perMetre)
    for (const deg of [0, 37, 90, 200, 315]) {
      const a = deg * Math.PI / 180, d = rim * 1.4
      const p = placeMark(Math.cos(a) * d, Math.sin(a) * d, perMetre, 10, place())
      expect(p.blend).toBe(1)
      expect(Math.hypot(p.x, p.y)).toBeCloseTo(RIM * UNITS / 2 + 10)
      expect(Math.atan2(p.y, p.x)).toBeCloseTo(Math.atan2(Math.sin(a), Math.cos(a)))
    }
  })
  it('hands over smoothly across the rim', () => {
    let last = -1, lastR = 0
    for (let d = rim * .8; d < rim * 1.2; d += .5) {
      const p = placeMark(d, 0, perMetre, 10, place()), r = Math.hypot(p.x, p.y)
      expect(p.blend).toBeGreaterThanOrEqual(last)
      if (last >= 0) expect(Math.abs(r - lastR)).toBeLessThan(1)
      last = p.blend; lastR = r
    }
  })
  it('fades dots with wrapped distance to almost nothing at the far side', () => {
    let prev = { person: Infinity, bot: Infinity }
    for (let d = rim; d <= far; d += 5) {
      const f = rimFade(d, rim, far), person = markLook('person', f).alpha, bot = markLook('bot', f).alpha
      expect(person).toBeLessThanOrEqual(prev.person); expect(bot).toBeLessThanOrEqual(prev.bot)
      prev = { person, bot }
    }
    expect(markLook('bot', rimFade(far, rim, far)).alpha).toBeLessThan(.01)
    const person = markLook('person', rimFade(far, rim, far)).alpha
    expect(person).toBeGreaterThan(0); expect(person).toBeLessThan(.15)
  })
  it('keeps a bot dot clearly visible through the nearest third of the fade', () => {
    expect(markLook('bot', rimFade(rim + (far - rim) / 3, rim, far)).alpha).toBeGreaterThan(.35)
  })
  it('takes the bearing the shortest way round the planet', () => {
    // Just across the west seam from someone at the east edge: east of them, not a world away.
    const dx = wrapDelta(size / 2 - 10, -size / 2 + 20, size), dz = wrapDelta(0, 0, size)
    expect(dx).toBe(30)
    const p = placeMark(dx, dz, perMetre, 10, place())
    expect(p.distance).toBe(30); expect(p.bearing).toBeCloseTo(0)
  })
  it("shades a mark's facets in its own paint, darkest to lightest, hue kept", () => {
    for (const tint of ['#e0457b', '#2a7de1', '#46c46b']) {
      const shades = markShades(tint), luma = (hex: string) => { const v = parseInt(hex.slice(1), 16); return .2126 * (v >> 16 & 255) + .7152 * (v >> 8 & 255) + .0722 * (v & 255) }
      for (let i = 1; i < shades.length; i++) expect(luma(shades[i])).toBeGreaterThan(luma(shades[i - 1]))
      for (const shade of shades.slice(0, 5)) expect(Math.abs(hue(shade) - hue(tint))).toBeLessThan(4)
    }
  })
  it('gives people a different, larger form than bots', () => {
    expect(FORMS.dart.facets.length).toBeGreaterThan(FORMS.bot.facets.length)
    expect(FORMS.kite.facets.length).toBeGreaterThan(FORMS.bot.facets.length)
  })
  it("keeps the hue of the vehicle's own tint, lifting only dark tints", () => {
    for (const tint of ['#ff2a2a', '#22aa44', '#1030a0', '#6a1b9a', '#ffd400', '#0d0d40']) {
      expect(Math.abs(hue(markColor(tint)) - hue(tint))).toBeLessThan(2)
    }
    expect(markColor('#ffd400')).toBe('#ffd400')
    expect(markColor('#0d0d40')).not.toBe('#0d0d40')
  })
})

describe("the map shows the world's own colours", () => {
  const flat = (colour: number, liquid: 'lava' | 'water' | null = null) => heightPixels({ size: 600, heightAt: () => 0, mapColourAt: () => colour, liquidKindAt: () => liquid }, 4)
  const rgb = (p: Uint8ClampedArray) => [p[0], p[1], p[2]]
  const luma = ([r, g, b]: number[]) => (.2126 * r + .7152 * g + .0722 * b) / 255
  const hueOf = ([r, g, b]: number[]) => hue('#' + [r, g, b].map(v => v.toString(16).padStart(2, '0')).join(''))
  it("keeps the hook's hue on ground and liquids", () => {
    for (const [colour, liquid] of [[0x3366cc, null], [0x2f8a3a, null], [0x1d5f8a, 'water'], [0xff7a1a, 'lava']] as const) {
      const c = rgb(flat(colour, liquid)), want = '#' + colour.toString(16).padStart(6, '0')
      expect(Math.abs(hueOf(c) - hue(want))).toBeLessThan(4)
    }
  })
  it('fits pale ice, bright lava and black rock into the luma band marks stand out from', () => {
    for (const colour of [0xffffff, 0xe8f4ff, 0xff7a1a, 0xffd23a, 0x050505]) {
      const l = luma(rgb(flat(colour)))
      expect(l).toBeLessThanOrEqual(MAP_LUMA[1] + .01); expect(l).toBeGreaterThanOrEqual(MAP_LUMA[0] - .01)
    }
  })
  it('draws the brown relief map, with its sea, when the terrain has no colours', () => {
    const ground = rgb(heightPixels({ size: 600, heightAt: () => 0 }, 4))
    expect(ground[0]).toBeGreaterThan(ground[2])
    const sea = rgb(heightPixels({ size: 600, heightAt: () => 0, liquidKindAt: () => 'water' }, 4))
    expect(sea[2]).toBeGreaterThan(sea[0])
  })
})

describe('heading-up minimap', () => {
  // Game headings: 0 faces north (-z), -π/2 east, π south; east is +x, which is screen right north up.
  const NORTH = 0, EAST = -Math.PI / 2, SOUTH = Math.PI
  const at = (dx: number, dz: number, turn: number) => turnOffset(dx, dz, turn, { x: 0, y: 0 })
  it('puts a target due east on the right facing north, at the top facing east, on the left facing south', () => {
    const north = at(100, 0, NORTH), east = at(100, 0, EAST), south = at(100, 0, SOUTH)
    expect(north.x).toBeCloseTo(100); expect(north.y).toBeCloseTo(0)
    expect(east.x).toBeCloseTo(0); expect(east.y).toBeCloseTo(-100)
    expect(south.x).toBeCloseTo(-100); expect(south.y).toBeCloseTo(0)
  })
  it("puts whatever is to the camera's right on the right of the map, not mirrored", () => {
    for (const heading of [0, .7, -1.9, 2.8]) {
      const ahead = [-Math.sin(heading), -Math.cos(heading)], right = [Math.cos(heading), -Math.sin(heading)]
      const a = at(ahead[0] * 50, ahead[1] * 50, heading), r = at(right[0] * 50, right[1] * 50, heading)
      expect(a.x).toBeCloseTo(0); expect(a.y).toBeCloseTo(-50)
      expect(r.x).toBeCloseTo(50); expect(r.y).toBeCloseTo(0)
    }
  })
  it('sits the N at the top only when the camera faces north', () => {
    for (let deg = 0; deg < 360; deg += 15) {
      const n = at(0, -1, deg * Math.PI / 180), top = n.y < -.999
      expect(top).toBe(deg === 0)
    }
  })
  it('maps wrapped positions the same in both orientations, at the same distance', () => {
    const dx = wrapDelta(size / 2 - 10, -size / 2 + 20, size), dz = wrapDelta(-size / 2 + 5, size / 2 - 15, size)
    const up = placeMark(dx, dz, perMetre, 0, place())
    for (const turn of [0, 1.1, -2.4, Math.PI]) {
      const o = at(dx, dz, turn), turned = placeMark(o.x, o.y, perMetre, 0, place())
      expect(turned.distance).toBeCloseTo(up.distance)
      expect(Math.hypot(turned.x, turned.y)).toBeCloseTo(Math.hypot(up.x, up.y))
      const back = at(turned.x, turned.y, -turn)
      expect(back.x).toBeCloseTo(up.x); expect(back.y).toBeCloseTo(up.y)
    }
  })
  const lookFrom = (heading: number, pitch: number) => {
    const forward = new Vector3(-Math.sin(heading) * Math.cos(pitch), Math.sin(pitch), -Math.cos(heading) * Math.cos(pitch))
    // A camera with no roll: its up is in the vertical plane through forward.
    const up = new Vector3(Math.sin(heading) * Math.sin(pitch), Math.cos(pitch), Math.cos(heading) * Math.sin(pitch))
    const right = new Vector3().crossVectors(forward, up)
    return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(right, up, forward.clone().negate()))
  }
  it("follows the camera's heading at every pitch, straight down and up included, without flipping", () => {
    for (const heading of [0, .5, -1.2, 2.9]) for (const pitch of [-Math.PI / 2, -1.4, -.3, 0, .6, 1.5, Math.PI / 2]) {
      const h = cameraHeading(lookFrom(heading, pitch), 99)
      expect(Math.abs(Math.atan2(Math.sin(h - heading), Math.cos(h - heading)))).toBeLessThan(1e-6)
    }
  })
  it('reads three.js lookAt cameras the same way', () => {
    const q = new Quaternion().setFromRotationMatrix(new Matrix4().lookAt(new Vector3(0, 0, 0), new Vector3(10, -2, 0), new Vector3(0, 1, 0)))
    expect(cameraHeading(q, 0)).toBeCloseTo(EAST)
  })
  it('keeps up with a turning camera and only eases hairline wobble', () => {
    expect(followTurn(0, .3)).toBeCloseTo(.3)
    expect(followTurn(3.1, -3.1)).toBeCloseTo(-3.1)
    const small = followTurn(0, .005)
    expect(small).toBeGreaterThan(0); expect(small).toBeLessThan(.005)
    let t = 0; for (let i = 0; i < 20; i++) t = followTurn(t, .005)
    expect(t).toBeCloseTo(.005, 5)
  })
  it('never produces a non-finite heading', () => {
    expect(Number.isFinite(cameraHeading({ x: NaN, y: 0, z: 0, w: 1 }, .4))).toBe(true)
  })
})

describe('Zorb minimap 2D circle markers', () => {
  it('sizes Zorb dots consistently between self, people, and bots', () => {
    expect(ZORB_DOT.self).toBeGreaterThan(ZORB_DOT.person)
    expect(ZORB_DOT.person).toBeGreaterThan(ZORB_DOT.bot)
  })

  it('draws 2D circles in each vehicle arrow colour when zorbed and restores arrows immediately when exited', () => {
    const prevDocument = globalThis.document
    const prevWindow = globalThis.window
    interface DrawOp { op: 'arc' | 'moveTo' | 'lineTo' | 'fill' | 'stroke'; fillStyle?: string; strokeStyle?: string; args?: number[] }
    const elements: { className: string; ops: DrawOp[] }[] = []
    const makeCtx = (owner: { ops: DrawOp[] }) => {
      const ops = owner.ops
      const ctx = {
        fillStyle: '',
        strokeStyle: '',
        globalAlpha: 1,
        lineWidth: 1,
        lineJoin: 'miter',
        lineCap: 'butt',
        setTransform() {},
        translate() {},
        clearRect() {},
        beginPath() {},
        closePath() {},
        arc(...args: number[]) { ops.push({ op: 'arc', args }) },
        moveTo(...args: number[]) { ops.push({ op: 'moveTo', args }) },
        lineTo(...args: number[]) { ops.push({ op: 'lineTo', args }) },
        fill() { ops.push({ op: 'fill', fillStyle: String(ctx.fillStyle) }) },
        stroke() { ops.push({ op: 'stroke', strokeStyle: String(ctx.strokeStyle) }) },
        drawImage() {},
        createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData() {},
        createRadialGradient: () => ({ addColorStop() {} }),
        fillRect() {},
      }
      return ctx
    }
    const makeEl = (tag: string) => {
      const styleMap = new Map<string, string>()
      const record = { className: '', ops: [] as DrawOp[] }
      if (tag === 'canvas') elements.push(record)
      const el = {
        tagName: tag.toUpperCase(),
        get className() { return record.className },
        set className(v: string) { record.className = v },
        width: 160,
        height: 160,
        textContent: '',
        dataset: {} as Record<string, string>,
        style: {
          transform: '',
          getPropertyValue: (k: string) => styleMap.get(k) ?? '',
          setProperty: (k: string, v: string) => styleMap.set(k, v),
          removeProperty: (k: string) => styleMap.delete(k),
        },
        setAttribute() {},
        append() {},
        remove() {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 160, height: 160 }),
        getContext: tag === 'canvas' ? () => makeCtx(record) : undefined,
      }
      return el
    }
    const parent = makeEl('div')
    try {
      ;(globalThis as unknown as { document: unknown }).document = { createElement: (tag: string) => makeEl(tag) }
      ;(globalThis as unknown as { window: unknown }).window = { devicePixelRatio: 1 }
      const minimap = new Minimap({ size: 600, heightAt: () => 0 } as unknown as Terrain, parent as unknown as HTMLElement)
      const marksOps = elements.find(e => e.className === 'shell-minimap-marks')!.ops
      const personColor = '#e0457b', botColor = '#2a7de1'
      const expectedPersonFill = markShades(markColor(personColor))[4].toLowerCase()
      const expectedBotFill = markShades(markColor(botColor))[4].toLowerCase()

      marksOps.length = 0
      minimap.setSelf({ x: 0, z: 0, heading: 0, color: '#1768b4', zorbed: false, self: true })
      minimap.setEntities([
        { x: 40, z: 0, heading: 0.4, color: personColor, kind: 'person', zorbed: false },
        { x: -40, z: 20, heading: -0.3, color: botColor, kind: 'bot', zorbed: false },
      ])
      minimap.update()
      expect(marksOps.some(o => o.op === 'moveTo')).toBe(true)
      expect(marksOps.some(o => o.op === 'arc')).toBe(false)

      // Activating Zorb redraws immediately on the next update() and switches all three marks to 2D circles.
      marksOps.length = 0
      minimap.setSelf({ x: 0, z: 0, heading: 0, color: '#1768b4', zorbed: true, self: true })
      minimap.setEntities([
        { x: 40, z: 0, heading: 0.4, color: personColor, kind: 'person', zorbed: true },
        { x: -40, z: 20, heading: -0.3, color: botColor, kind: 'bot', zorbed: true },
      ])
      minimap.update()
      expect(marksOps.some(o => o.op === 'moveTo')).toBe(false)
      const fills = marksOps.filter(o => o.op === 'fill').map(o => o.fillStyle?.toLowerCase())
      expect(fills).toContain('#ffffff')
      expect(fills).toContain(expectedPersonFill)
      expect(fills).toContain(expectedBotFill)
      expect(marksOps.filter(o => o.op === 'arc').length).toBeGreaterThanOrEqual(6)

      // Exiting Zorb redraws immediately and returns all three marks to arrows.
      marksOps.length = 0
      minimap.setSelf({ x: 0, z: 0, heading: 0, color: '#1768b4', zorbed: false, self: true })
      minimap.setEntities([
        { x: 40, z: 0, heading: 0.4, color: personColor, kind: 'person', zorbed: false },
        { x: -40, z: 20, heading: -0.3, color: botColor, kind: 'bot', zorbed: false },
      ])
      minimap.update()
      expect(marksOps.some(o => o.op === 'moveTo')).toBe(true)
      expect(marksOps.some(o => o.op === 'arc')).toBe(false)

      // The landmark draws at its position inside the map.
      expect(markLook('landmark', 0)).toEqual({ alpha: 1, radius: 6 })
      marksOps.length = 0
      minimap.setEntities([{ x: 35, z: -20, heading: 0, color: '#f4d35e', kind: 'landmark' }])
      minimap.update()
      expect(marksOps.some(o => o.op === 'fill' && o.fillStyle?.toLowerCase() === '#f4d35e')).toBe(true)
      expect(marksOps.some(o => o.op === 'arc')).toBe(true)

      marksOps.length = 0
      minimap.setEntities([])
      minimap.update()
      const withoutLandmark = marksOps.slice()

      // The same landmark outside the map adds no draw operations.
      marksOps.length = 0
      minimap.setEntities([{ x: 260, z: 0, heading: 0, color: '#f4d35e', kind: 'landmark' }])
      minimap.update()
      expect(marksOps).toEqual(withoutLandmark)
      minimap.dispose()
    } finally {
      ;(globalThis as unknown as { document: unknown }).document = prevDocument
      ;(globalThis as unknown as { window: unknown }).window = prevWindow
    }
  })

  it('scales rim arrows strictly with distance and tones down aura glow', () => {
    const nearFade = rimFade(rim * 1.05, rim, far)
    const midFade = rimFade(rim + (far - rim) * 0.5, rim, far)
    const farFade = rimFade(far * 0.96, rim, far)
    const near = rimArrowMetrics('person', nearFade, 1, 0.5)
    const mid = rimArrowMetrics('person', midFade, 1, 0.5)
    const distant = rimArrowMetrics('person', farFade, 1, 0.5)

    // Length and width must decrease cleanly across the entire range, even near the rim.
    expect(near.length).toBeGreaterThan(mid.length + 1)
    expect(mid.length).toBeGreaterThan(distant.length + 1)
    expect(near.width).toBeGreaterThan(mid.width)
    expect(mid.width).toBeGreaterThan(distant.width)

    // Bot and crowd rim arrows share monotonic distance scaling and slightly compact silhouettes.
    const botNear = rimArrowMetrics('bot', nearFade, 1, 0.5, false)
    const botFar = rimArrowMetrics('bot', farFade, 1, 0.5, false)
    expect(botNear.length).toBeGreaterThan(botFar.length + 1)
    expect(near.length).toBeLessThan(12)
    expect(botNear.length).toBeLessThan(9)

    // Aura stops and draw alpha remain subdued instead of saturating the rim.
    expect(parseInt(RIM_AURA_STOPS.center, 16) / 255).toBeLessThan(0.3)
    expect(near.auraAlpha).toBeLessThan(0.5)
    expect(botNear.auraAlpha).toBeLessThan(0.4)
  })

  it('throttles turning 2D canvas redraws to 20 Hz while updating CSS rotation every frame', () => {
    const prevDocument = globalThis.document
    const prevWindow = globalThis.window
    interface CanvasRec { className: string; role: string; style: { transform: string }; clears: number }
    const canvases: CanvasRec[] = []
    const makeEl = (tag: string) => {
      const styleMap = new Map<string, string>()
      const style = {
        transform: '',
        translate: '',
        opacity: '',
        getPropertyValue: (k: string) => styleMap.get(k) ?? '',
        setProperty: (k: string, v: string) => styleMap.set(k, v),
        removeProperty: (k: string) => styleMap.delete(k),
      }
      const rec: CanvasRec = { className: '', role: '', style, clears: 0 }
      if (tag === 'canvas') canvases.push(rec)
      const ctx = {
        fillStyle: '',
        strokeStyle: '',
        globalAlpha: 1,
        lineWidth: 1,
        lineJoin: 'miter',
        lineCap: 'butt',
        setTransform() {},
        translate() {},
        clearRect() { rec.clears++ },
        beginPath() {},
        closePath() {},
        arc() {},
        moveTo() {},
        lineTo() {},
        fill() {},
        stroke() {},
        drawImage() {},
        createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData() {},
        createRadialGradient: () => ({ addColorStop() {} }),
        fillRect() {},
      }
      return {
        tagName: tag.toUpperCase(),
        get className() { return rec.className },
        set className(v: string) { rec.className = v },
        width: 160,
        height: 160,
        textContent: '',
        dataset: {} as Record<string, string>,
        style,
        setAttribute(k: string, v: string) { if (k === 'role') rec.role = v },
        append() {},
        remove() {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 160, height: 160 }),
        getContext: tag === 'canvas' ? () => ctx : undefined,
      }
    }
    const parent = makeEl('div')
    try {
      ;(globalThis as unknown as { document: unknown }).document = { createElement: (tag: string) => makeEl(tag) }
      ;(globalThis as unknown as { window: unknown }).window = { devicePixelRatio: 1 }
      const minimap = new Minimap({ size: 600, heightAt: () => 0 } as unknown as Terrain, parent as unknown as HTMLElement)
      const terrainCanvas = canvases.find(c => c.role === 'img')!
      const marksCanvas = canvases.find(c => c.className === 'shell-minimap-marks')!
      minimap.setSelf({ x: 0, z: 0, heading: 0, color: '#1768b4', self: true })

      // First update redraws immediately.
      marksCanvas.clears = 0
      minimap.setView(0)
      minimap.update(1000)
      expect(marksCanvas.clears).toBe(1)
      expect(terrainCanvas.style.transform).toBe('rotate(0.0000rad)')

      // Rapid steering frames (< 50 ms) skip 2D canvas redraws but still rotate CSS transforms every frame.
      minimap.setView(0.2)
      minimap.update(1016)
      expect(marksCanvas.clears).toBe(1)
      expect(terrainCanvas.style.transform).toBe('rotate(0.2000rad)')
      expect(marksCanvas.style.transform).toBe('rotate(0.2000rad)')

      minimap.setView(0.4)
      minimap.update(1033)
      expect(marksCanvas.clears).toBe(1)
      expect(terrainCanvas.style.transform).toBe('rotate(0.4000rad)')
      expect(marksCanvas.style.transform).toBe('rotate(0.4000rad)')

      // Once 50 ms elapses, the turning redraw runs and resets the marks carry transform.
      minimap.setView(0.6)
      minimap.update(1050)
      expect(marksCanvas.clears).toBe(2)
      expect(terrainCanvas.style.transform).toBe('rotate(0.6000rad)')
      expect(marksCanvas.style.transform).toBe('rotate(0.0000rad)')

      // Toggling north-up snaps and redraws immediately even within 50 ms.
      minimap.setNorthUp(true)
      minimap.update(1060)
      expect(marksCanvas.clears).toBe(3)
      expect(terrainCanvas.style.transform).toBe('rotate(0.0000rad)')

      minimap.dispose()
    } finally {
      ;(globalThis as unknown as { document: unknown }).document = prevDocument
      ;(globalThis as unknown as { window: unknown }).window = prevWindow
    }
  })
})

// #1005. The bug: the ground picture scrolled in whole tile pixels and both layers redrew ten
// times a second, so a mark slid off the ground feature it marked and the map stepped as it moved.
describe('the ground picture and the marks are one sheet (#1005)', () => {
  it('lands a fixed place on the same map point for the picture and for its mark, at any centre', () => {
    const world = 2048, n = 160, spot = { x: 310.5, z: -777.25 }, at = place()
    // Whole and fractional tile pixels, and centres either side of the world's seam.
    for (const [cx, cz] of [[0, 0], [3.7, -9.1], [317.123, -770.9], [1023.9, 1023.9], [-1023.9, -1000.01], [640, 6.4]]) {
      const [px, pz] = mapPoint(spot.x, spot.z, world, n)
      const pictureX = (px + mapScroll(cx, world, n)) * UNITS / n, pictureZ = (pz + mapScroll(cz, world, n)) * UNITS / n
      placeMark(wrapDelta(cx, spot.x, world), wrapDelta(cz, spot.z, world), UNITS / world, 0, at, false)
      // The tile repeats every UNITS across the map, so compare within one repeat.
      const offX = pictureX - (UNITS / 2 + at.x), offZ = pictureZ - (UNITS / 2 + at.y)
      expect(offX - UNITS * Math.round(offX / UNITS)).toBeCloseTo(0, 6)
      expect(offZ - UNITS * Math.round(offZ / UNITS)).toBeCloseTo(0, 6)
    }
  })
  it('scrolls the picture by a fraction of a tile pixel, with the marks, as soon as the player moves', () => {
    const prevDocument = globalThis.document, prevWindow = globalThis.window
    interface Rec { className: string; blit: number[]; clears: number }
    const canvases: Rec[] = []
    const makeEl = (tag: string) => {
      const rec: Rec = { className: '', blit: [], clears: 0 }
      if (tag === 'canvas') canvases.push(rec)
      // Every drawing call is accepted; only the picture's blit and the marks' clear are recorded.
      const ctx = new Proxy({} as Record<string, unknown>, {
        get: (target, key: string) => key in target ? target[key]
          : key === 'drawImage' ? (_image: unknown, ...a: number[]) => { rec.blit = a }
          : key === 'clearRect' ? () => { rec.clears++ }
          : key === 'createImageData' ? (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4) })
          : () => ({ addColorStop() {} }),
      })
      return {
        get className() { return rec.className }, set className(v: string) { rec.className = v },
        width: 160, height: 160, textContent: '', hidden: false, dataset: {} as Record<string, string>,
        style: { transform: '', translate: '', opacity: '' },
        setAttribute() {}, append() {}, remove() {},
        getBoundingClientRect: () => ({ left: 0, top: 0, width: 160, height: 160 }),
        getContext: tag === 'canvas' ? () => ctx : undefined,
      }
    }
    try {
      ;(globalThis as unknown as { document: unknown }).document = { createElement: makeEl }
      ;(globalThis as unknown as { window: unknown }).window = { devicePixelRatio: 1 }
      const world = 600, n = 160
      const minimap = new Minimap({ size: world, heightAt: () => 0 } as unknown as Terrain, makeEl('div') as unknown as HTMLElement)
      // The picture's canvas is made just before the marks' canvas.
      const marksAt = canvases.findIndex(c => c.className === 'shell-minimap-marks')
      const picture = canvases[marksAt - 1]!, marks = canvases[marksAt]!
      const self = { x: 100.3, z: -40.7, heading: 0, color: '#1768b4', self: true }
      minimap.setSelf(self); minimap.setView(0); minimap.update(1000)
      expect(picture.blit[0]).toBeCloseTo(mapScroll(100.3, world, n), 9)
      expect(picture.blit[1]).toBeCloseTo(mapScroll(-40.7, world, n), 9)
      expect(Number.isInteger(picture.blit[0])).toBe(false)
      // One frame later and a metre on (a quarter of a tile pixel): both layers follow at once.
      const drawn = marks.clears
      self.x = 101.3; minimap.update(1016)
      expect(marks.clears).toBe(drawn + 1)
      expect(picture.blit[0]).toBeCloseTo(mapScroll(101.3, world, n), 9)
      minimap.dispose()
    } finally {
      ;(globalThis as unknown as { document: unknown }).document = prevDocument
      ;(globalThis as unknown as { window: unknown }).window = prevWindow
    }
  })
})
