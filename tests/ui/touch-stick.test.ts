/** The floating thumb stick's maths: deflection, dead zone, fixed base and drag threshold. */
import { describe, expect, it, vi } from 'vitest'
import { vehicleHelp, touchHelp, quickHelp } from '../../src/ui/VehicleHelp'
import { Input } from '../../src/core/Input'
import { jetDoubleTap, ThrottleLatch } from '../../src/core/ThrottleLatch'
import { TouchControls, bindThrottleButton, DRAG_THRESHOLD, STICK_DEAD_ZONE, isDrag, stickRadius, stickResponse, stickVector } from '../../src/ui/TouchControls'

it('keeps BOARD in the Zorb slot only for Rey and updates its pressed state', () => {
  const button = () => {
    const attrs = new Map<string, string>()
    return {
      textContent: '', querySelector: () => null, classList: { toggle() {} },
      getAttribute: (key: string) => attrs.get(key) ?? null,
      setAttribute: (key: string, value: string) => attrs.set(key, value),
      removeAttribute: (key: string) => attrs.delete(key),
    }
  }
  const input = new Input(new EventTarget() as Window)
  input.jumpOnSpace = true
  const zorbButton = button(), specialButton = button(), brakesButton = button()
  const touch = Object.assign(Object.create(TouchControls.prototype), {
    input, kind: 'rey', available: true, tagStick: { held: false }, lastCord: false,
    syncGearButton() {}, zorbButton, specialButton, brakesButton,
  })
  touch.update()
  expect([zorbButton.textContent, specialButton.textContent, brakesButton.textContent]).toEqual(['BOARD', 'TUCK', 'JUMP'])
  input.toggleZorb()
  touch.update()
  expect(zorbButton.getAttribute('aria-pressed')).toBe('true')
  expect(input.state.zorb).toBe(false)
  expect(touchHelp('rey')).toMatch(/JUMP.*TUCK.*BOARD/)
  for (const lines of [vehicleHelp('rey'), quickHelp('rey')]) {
    expect(lines.join(' ')).toMatch(/WASD.*walk.*Shift.*sprint.*Z.*hoverboard/)
    expect(lines.join(' ')).not.toMatch(/zorb/i)
  }
  input.jumpOnSpace = false
  touch.kind = 'buggy'
  touch.update()
  expect(zorbButton.textContent).toBe('ZORB')
  expect(zorbButton.getAttribute('aria-pressed')).toBe('false')
})

it('keeps Rey’s strafe, crouch and jump independent and reserves Q/E for swimming', () => {
  const target = new EventTarget()
  const input = new Input(target as Window)
  input.jumpOnSpace = true
  const key = (code: string, down = true) => target.dispatchEvent(Object.assign(new Event(down ? 'keydown' : 'keyup'), { code }))
  key('KeyW'); key('ShiftLeft'); key('KeyQ'); key('KeyC')
  expect(input.poll()).toMatchObject({ y: 1, sprint: true, w: -1, z: -1, brakes: false })
  key('KeyF'); key('KeyC', false); key('Space')
  expect(input.poll()).toMatchObject({ w: -1, z: -1, brakes: true, special: false })
  key('Space', false); key('KeyQ', false); key('KeyE')
  expect(input.poll()).toMatchObject({ w: 1, z: -1, brakes: false })
  input.reySwimming = true
  key('KeyC'); key('KeyR')
  expect(input.poll()).toMatchObject({ y: 1, w: 0, z: 1 })
  key('KeyQ')
  expect(input.poll()).toMatchObject({ w: 0, z: 0 })
  key('KeyE', false)
  expect(input.poll()).toMatchObject({ w: 0, z: -1 })
  input.releaseHeld()
  input.reySwimming = false
  key('KeyR')
  expect(input.poll()).toMatchObject({ w: 0, z: 0, brakes: false })
  key('KeyC'); key('KeyC', false); key('Space'); key('Space', false)
  key('KeyE'); key('KeyE', false)
  input.poll(false)
  input.poll(false)
  expect(input.poll()).toMatchObject({ z: -1, brakes: true, w: 1 })
  expect(input.poll()).toMatchObject({ z: 0, brakes: false, w: 0 })
  key('KeyF'); key('Space')
  input.suspended = true
  input.suspended = false
  expect(input.poll()).toMatchObject({ z: 0, brakes: false })
})

it('lets Rey stop after repeated full stick strokes and crouch taps', () => {
  const target = new EventTarget()
  const input = new Input(target as Window)
  input.jumpOnSpace = true
  const latch = new ThrottleLatch()
  const frame = () => {
    const command = { ...input.poll() }
    latch.apply(input, command, false, 1 / 60, true)
    return command
  }
  for (const at of [10, 50]) {
    input.sampleTouchDrive(1, at)
    expect(frame().sprint).toBe(true)
    input.sampleTouchDrive(0, at + 10)
    expect(frame().y).toBe(0)
  }
  for (let i = 0; i < 2; i++) {
    target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyF' }))
    expect(frame().z).toBe(-1)
    target.dispatchEvent(Object.assign(new Event('keyup'), { code: 'KeyF' }))
    expect(frame().z).toBe(0)
  }
  expect(latch.value).toBeNull()
})

it('marks only the latched Jet throttle button, including minimum throttle', () => {
  const makeButton = (action: string) => {
    const attrs = new Map<string, string>()
    return {
      dataset: { action }, getAttribute: (name: string) => attrs.get(name) ?? null,
      setAttribute: vi.fn((name: string, value: string) => attrs.set(name, value)),
    }
  }
  const up = makeButton('throttleUp'), down = makeButton('throttleDown')
  const controls: TouchControls = Object.assign(Object.create(TouchControls.prototype), {
    kind: 'jet', active: true, jetThrottleLatch: null, throttleButtons: [up, down], resetters: [],
  })
  const pressed = () => [up.getAttribute('aria-pressed'), down.getAttribute('aria-pressed')]

  controls.setJetThrottleLatch(1)
  expect(pressed()).toEqual(['true', 'false'])
  controls.setJetThrottleLatch(0)
  expect(pressed()).toEqual(['false', 'true'])
  const writes = [up.setAttribute.mock.calls.length, down.setAttribute.mock.calls.length]
  controls.setJetThrottleLatch(0)
  expect([up.setAttribute.mock.calls.length, down.setAttribute.mock.calls.length]).toEqual(writes)
  controls.cancelActive()
  expect(pressed()).toEqual(['false', 'false'])
})

it.each([1, -1] as const)('treats overlapping fingers as one THR press and ignores lost capture after release (%s)', direction => {
  const input = new Input(new EventTarget() as Window)
  const button = Object.assign(new EventTarget(), { setPointerCapture() {} }) as unknown as HTMLButtonElement
  const latch = new ThrottleLatch()
  const reset = bindThrottleButton(button, input, direction, () => true, down => {
    input.external.z = down ? direction : 0
  }, new AbortController().signal, () => true)
  const send = (type: string, pointerId: number) => button.dispatchEvent(Object.assign(new Event(type), { pointerId }))
  const sample = () => latch.apply(input, { ...input.poll() }, true, 1 / 60)
  send('pointerdown', 1); send('pointerdown', 2); send('pointerup', 1); send('lostpointercapture', 1)
  sample()
  expect(input.external.z).toBe(direction)
  expect(latch.value).toBeNull()
  send('pointerup', 2); send('lostpointercapture', 2)
  send('pointerdown', 3); send('pointerup', 3); send('lostpointercapture', 3)
  sample()
  expect(input.external.z).toBe(0)
  expect(latch.value).toBe(direction === 1 ? 1 : 0)
  for (const interrupted of ['pointercancel', 'lostpointercapture', 'reset']) {
    send('pointerdown', 4)
    if (interrupted === 'reset') reset()
    else send(interrupted, 4)
    send('lostpointercapture', 4)
    send('pointerdown', 5); send('pointerup', 5)
    sample()
    expect(latch.value).toBeNull()
    expect(input.external.z).toBe(0)
  }
})

it.each([
  [1, false, false], [-1, false, true], [1, true, true], [-1, true, false],
] as const)('latches the observed Jet touch pair (%s, flight %s, queued %s)', (direction, flight, queued) => {
  const input = new Input(new EventTarget() as Window), latch = new ThrottleLatch()
  const button = Object.assign(new EventTarget(), { setPointerCapture() {} }) as unknown as HTMLButtonElement
  const reset = bindThrottleButton(button, input, direction, () => true, down => {
    input.external.z = down ? direction : 0
  }, new AbortController().signal, () => true)
  input.state.special = flight
  input.sampleTouchDrive(.8, 1)
  const latchedThrottle = direction === 1 ? 1 : flight ? 0 : -1
  // Preserve the proportions of the observed 187 ms press and 165 ms gap if the window is tuned.
  const relative = (ms: number) => 1000 + ms * (jetDoubleTap.value / .3)
  const send = (type: string, timeStamp: number) => {
    const event = Object.assign(new Event(type), { pointerId: 1 })
    Object.defineProperty(event, 'timeStamp', { value: timeStamp })
    button.dispatchEvent(event)
  }
  const frame = () => {
    const command = { ...input.poll() }
    latch.apply(input, command, true, 1 / 60)
    return command
  }

  send('pointerdown', relative(0))
  if (!queued) {
    expect(frame()).toMatchObject({ y: .8, z: direction })
    expect(latch.value).toBeNull()
  }
  send('pointerup', relative(187))
  if (!queued) expect(frame().z).toBe(0)
  send('pointerdown', relative(352))
  if (!queued) {
    expect(frame().z).toBe(latchedThrottle)
    expect(latch.value).toBe(Number(direction > 0))
  }
  send('pointerup', relative(516))
  expect(frame()).toMatchObject({ y: .8, z: latchedThrottle })
  expect(latch.value).toBe(Number(direction > 0))
  send('pointerdown', relative(537)); send('pointerup', relative(577))
  expect(frame().z).toBe(0)
  expect(latch.value).toBeNull()

  const overWindow = Math.ceil(jetDoubleTap.value * 1000) + 1
  const start = relative(577) + overWindow
  // A long hold cannot prime a latch even when the next touch lands immediately after lift.
  send('pointerdown', start)
  send('pointerup', start + overWindow)
  send('pointerdown', start + overWindow + 1)
  expect(frame().z).toBe(direction)
  expect(latch.value).toBeNull()
  reset()
  // A short tap cannot prime a latch past the full gap, either.
  const later = start + 2 * overWindow
  send('pointerdown', later)
  send('pointerup', later + 1)
  send('pointerdown', later + 1 + overWindow)
  expect(frame().z).toBe(direction)
  expect(latch.value).toBeNull()
  reset()
})

it('recognizes two full drive strokes between polls and discards interrupted or late strokes', () => {
  const events = new EventTarget(), lifetime = new AbortController()
  const input = new Input(events as Window), latch = new ThrottleLatch()
  const base = Object.assign(new EventTarget(), {
    style: {}, offsetWidth: 100, classList: { add() {}, remove() {} },
    setPointerCapture() {}, querySelector: () => ({ style: {} }),
  })
  // Install TouchControls' actual stick listeners. Hit testing and layout need a browser.
  const controls = Object.assign(Object.create(TouchControls.prototype), {
    input, active: true, driven: true, kind: 'buggy', resetters: [],
    gestures: { claimed: () => false }, role: () => 'drive', element: { querySelector: () => base },
  })
  const send = (type: string, clientY: number, timeStamp: number) => {
    const event = Object.assign(new Event(type), { pointerType: 'touch', pointerId: 1, clientX: 100, clientY })
    Object.defineProperty(event, 'timeStamp', { value: timeStamp })
    const target = type === 'lostpointercapture' ? base : events
    target.dispatchEvent(event)
  }
  const stroke = (start: number, end = 'pointerup') => {
    send('pointerdown', 100, start)
    send('pointermove', 50, start + 1)
    send(end, 50, start + 2)
  }
  const poll = () => {
    const command = { ...input.poll() }
    latch.apply(input, command, false, 1 / 60)
    return command.y
  }
  try {
    vi.stubGlobal('addEventListener', events.addEventListener.bind(events))
    vi.stubGlobal('document', { querySelector: () => null })
    controls.stick(lifetime.signal)
    stroke(10); send('lostpointercapture', 50, 13); stroke(30)
    expect(input.external.y).toBe(0)
    expect(poll()).toBe(1)
    for (const [start, end] of [[50, 'pointercancel'], [90, 'lostpointercapture']] as const) {
      stroke(start, end); stroke(start + 20)
      expect(poll()).toBe(0)
      expect(latch.value).toBeNull()
    }
    const later = 1000 + jetDoubleTap.value * 1000 + 1
    stroke(1000); stroke(later)
    expect(poll()).toBe(0)
    expect(latch.value).toBeNull()
  } finally { lifetime.abort(); vi.unstubAllGlobals() }
})

describe('touch stick maths', () => {
  it('keeps the stick inside its base at every size', () => {
    for (const base of [80, 124, 140]) {
      expect(stickRadius(base)).toBeGreaterThan(0)
      expect(stickRadius(base)).toBeLessThan(base / 2)
    }
    expect(stickRadius(0)).toBe(0)
  })

  it('maps the finger offset to a deflection inside the unit circle', () => {
    const out = { x: 9, y: 9 }
    expect(stickVector({ x: 100, y: 100 }, 100, 100, 50, out)).toEqual({ x: 0, y: 0 })
    expect(stickVector({ x: 100, y: 100 }, 125, 100, 50, out)).toEqual({ x: 0.5, y: 0 })
    expect(stickVector({ x: 100, y: 100 }, 100, 50, 50, out)).toEqual({ x: 0, y: -1 })
    // Past the radius it is clamped to unit length, keeping the direction.
    stickVector({ x: 0, y: 0 }, 300, 400, 50, out)
    expect(out.x).toBeCloseTo(0.6); expect(out.y).toBeCloseTo(0.8); expect(Math.hypot(out.x, out.y)).toBeCloseTo(1)
  })

  it('writes into the object it is given and survives a zero radius', () => {
    const out = { x: 1, y: 1 }
    expect(stickVector({ x: 0, y: 0 }, 10, 10, 0, out)).toBe(out)
    expect(out).toEqual({ x: 0, y: 0 })
    expect(stickVector({ x: 0, y: 0 }, 10, 10, Number.NaN, out)).toEqual({ x: 0, y: 0 })
  })

  it('zeroes each axis inside the dead zone without rescaling outside it', () => {
    expect(stickResponse(0)).toBe(0)
    expect(stickResponse(STICK_DEAD_ZONE - 0.001)).toBe(0)
    expect(stickResponse(-(STICK_DEAD_ZONE - 0.001))).toBe(0)
    expect(stickResponse(STICK_DEAD_ZONE)).toBe(STICK_DEAD_ZONE)
    expect(stickResponse(-0.5)).toBe(-0.5)
    expect(stickResponse(1)).toBe(1)
  })

  it('keeps the anchor fixed past the rim and returns through the same centre', () => {
    const origin = Object.freeze({ x: 50, y: 80 }), out = { x: 0, y: 0 }
    for (const distance of [40, 120, 1000]) {
      stickVector(origin, 50 + distance, 80, 40, out)
      expect(out).toEqual({ x: 1, y: 0 })
      expect(origin).toEqual({ x: 50, y: 80 })
    }
    stickVector(origin, 50, 80, 40, out)
    expect(out).toEqual({ x: 0, y: 0 })
    stickVector(origin, 10, 80, 40, out)
    expect(out).toEqual({ x: -1, y: 0 })
  })

  it('needs some travel before a touch is a drag, the same in every direction', () => {
    const far = DRAG_THRESHOLD
    expect(isDrag(10, 10, 10, 10)).toBe(false)
    expect(isDrag(10, 10, 10 + far * 0.6, 10 + far * 0.6)).toBe(false)
    expect(isDrag(10, 10, 10 + far, 10)).toBe(true)
    expect(isDrag(10, 10, 10 - far * 0.8, 10 - far * 0.8)).toBe(true)
  })

  it('releases active touch controls when input becomes suspended (e.g. Pause open)', () => {
    const input = new Input(new EventTarget() as Window)
    let resets = 0
    const touch = Object.assign(Object.create(TouchControls.prototype), {
      available: true,
      input,
      wasSuspended: false,
      kind: 'buggy',
      active: true,
      jetThrottleLatch: null,
      throttleButtons: [],
      cordButtons: [],
      tagStick: { held: false },
      lastCord: false,
      lastSpecialPressed: false,
      lastZorbPressed: false,
      syncGearButton() {},
      resetters: [() => { resets++; input.external.x = 0; input.external.y = 0; input.external.brakes = false }],
    }) as TouchControls

    input.external.x = 0.6
    input.external.y = 0.8
    input.external.brakes = true
    touch.update()
    expect(resets).toBe(0)

    input.suspended = true
    touch.update()
    expect(resets).toBe(1)
    expect(input.external.x).toBe(0)
    expect(input.external.y).toBe(0)
    expect(input.external.brakes).toBe(false)

    // Staying suspended does not repeatedly reset every frame.
    touch.update()
    expect(resets).toBe(1)

    // Resuming and pausing again triggers another clean reset.
    input.suspended = false
    touch.update()
    input.suspended = true
    touch.update()
    expect(resets).toBe(2)
  })

  it('releases held BRAKE and FLIP state when setFlipReady hides either button', () => {
    const input = new Input(new EventTarget() as Window)
    const makeBtn = () => {
      const classes = new Set<string>(['held'])
      return {
        hidden: false,
        textContent: '',
        setAttribute() {},
        classList: {
          remove(name: string) { classes.delete(name) },
          contains(name: string) { return classes.has(name) },
        },
      }
    }
    const brakesButton = makeBtn()
    const flipButton = makeBtn()
    flipButton.hidden = true
    let brakeReleases = 0
    let flipReleases = 0
    const buttonReleasers = new Map<unknown, () => void>([
      [brakesButton, () => { brakeReleases++; input.external.brakes = false; brakesButton.classList.remove('held') }],
      [flipButton, () => { flipReleases++; flipButton.classList.remove('held') }],
    ])
    const touch = Object.assign(Object.create(TouchControls.prototype), {
      available: true,
      flipReady: null,
      brakesButton,
      flipButton,
      buttonReleasers,
    }) as TouchControls

    // Holding BRAKE while capsizing must release external.brakes and visual highlight once FLIP replaces BRAKE.
    input.external.brakes = true
    touch.setFlipReady('flip')
    expect(flipButton.textContent).toBe('FLIP')
    expect(brakesButton.hidden).toBe(true)
    expect(flipButton.hidden).toBe(false)
    expect(brakeReleases).toBe(1)
    expect(input.external.brakes).toBe(false)
    expect(brakesButton.classList.contains('held')).toBe(false)

    // Righted in a pocket with no way out, the same button offers the lift (#542).
    touch.setFlipReady('lift')
    expect(flipButton.textContent).toBe('LIFT')
    expect(brakesButton.hidden).toBe(true)

    // Returning upright hides FLIP, restores BRAKE, and clears any held state on FLIP.
    touch.setFlipReady(null)
    expect(flipButton.hidden).toBe(true)
    expect(brakesButton.hidden).toBe(false)
    expect(flipReleases).toBe(1)
    expect(flipButton.classList.contains('held')).toBe(false)
  })

  it('ignores throttle button presses and resets active touch controls while Chat is typing', () => {
    const input = new Input(new EventTarget() as Window)
    const button = new EventTarget() as unknown as HTMLButtonElement
    const abort = new AbortController()
    let heldCount = 0
    bindThrottleButton(button, input, 1, () => true, (down) => { if (down) heldCount++ }, abort.signal)

    input.typing = true
    button.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerId: 1 }))
    expect(heldCount).toBe(0)

    input.typing = false
    button.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerId: 2 }))
    expect(heldCount).toBe(1)
    abort.abort()
  })
})

/** Minimal DOM stand-in supporting real `new TouchControls(input, parent)` construction without a browser (#1143). */
class FakeTouchElement extends EventTarget {
  readonly tagName: string
  readonly children: FakeTouchElement[] = []
  readonly attrs = new Map<string, string>()
  readonly dataset: Record<string, string> = {}
  readonly classes = new Set<string>()
  readonly captured = new Set<number>()
  readonly style: Record<string, unknown> & { cssText: string; setProperty(k: string, v: string): void } = {
    cssText: '',
    setProperty(k: string, v: string) { this[k] = v },
  }
  parentElement: FakeTouchElement | null = null
  hidden = false
  textContent = ''
  offsetWidth = 124
  isConnected = true
  readonly classList = {
    add: (...names: string[]) => { for (const n of names) if (n) this.classes.add(n) },
    remove: (...names: string[]) => { for (const n of names) this.classes.delete(n) },
    toggle: (name: string, force?: boolean) => {
      const on = force ?? !this.classes.has(name)
      if (on) this.classes.add(name); else this.classes.delete(name)
      return on
    },
    contains: (name: string) => this.classes.has(name),
  }

  constructor(tag: string) {
    super()
    this.tagName = tag.toUpperCase()
  }

  get className(): string { return [...this.classes].join(' ') }
  set className(value: string) {
    this.classes.clear()
    for (const part of value.trim().split(/\s+/)) if (part) this.classes.add(part)
  }

  setAttribute(name: string, value: string): void {
    this.attrs.set(name, String(value))
    if (name === 'class') this.className = String(value)
    else if (name === 'hidden') this.hidden = true
    else if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
      this.dataset[key] = String(value)
    }
  }
  getAttribute(name: string): string | null { return this.attrs.get(name) ?? null }
  removeAttribute(name: string): void {
    this.attrs.delete(name)
    if (name === 'hidden') this.hidden = false
    else if (name.startsWith('data-')) {
      const key = name.slice(5).replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
      delete this.dataset[key]
    }
  }
  toggleAttribute(name: string, force?: boolean): boolean {
    const on = force ?? !this.attrs.has(name)
    if (on) this.setAttribute(name, '')
    else this.removeAttribute(name)
    return on
  }
  setPointerCapture(id: number): void { this.captured.add(id) }
  hasPointerCapture(id: number): boolean { return this.captured.has(id) }
  releasePointerCapture(id: number): void { this.captured.delete(id) }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 } }
  closest(): null { return null }
  append(...nodes: FakeTouchElement[]): void {
    for (const node of nodes) {
      node.parentElement = this
      this.children.push(node)
    }
  }
  remove(): void {
    if (!this.parentElement) return
    const idx = this.parentElement.children.indexOf(this)
    if (idx >= 0) this.parentElement.children.splice(idx, 1)
    this.parentElement = null
  }

  set innerHTML(markup: string) {
    this.children.length = 0
    const stack: FakeTouchElement[] = [this]
    const tokenRe = /<\/([a-z0-9-]+)>|<([a-z0-9-]+)([^>]*)>|([^<]+)/gi
    let match: RegExpExecArray | null
    while ((match = tokenRe.exec(markup)) !== null) {
      if (match[1]) {
        if (stack.length > 1) stack.pop()
      } else if (match[2]) {
        const el = new FakeTouchElement(match[2])
        const attrRe = /([a-z0-9-]+)(?:="([^"]*)")?/gi
        let attr: RegExpExecArray | null
        while ((attr = attrRe.exec(match[3] ?? '')) !== null) {
          el.setAttribute(attr[1], attr[2] ?? '')
        }
        stack[stack.length - 1]!.append(el)
        stack.push(el)
      } else if (match[4]) {
        stack[stack.length - 1]!.textContent += match[4]
      }
    }
  }

  private matchesSimple(selector: string): boolean {
    const sel = selector.trim()
    const notMatch = /^([a-z*][a-z0-9-]*):not\(\[data-action="([^"]+)"\]\)$/i.exec(sel)
    if (notMatch) {
      return (notMatch[1] === '*' || this.tagName === notMatch[1].toUpperCase()) && this.dataset.action !== notMatch[2]
    }
    const eqAttr = /^\[data-action="([^"]+)"\]$/.exec(sel)
    if (eqAttr) return this.dataset.action === eqAttr[1]
    const prefixAttr = /^\[data-action\^="([^"]+)"\]$/.exec(sel)
    if (prefixAttr) return (this.dataset.action ?? '').startsWith(prefixAttr[1])
    if (sel.startsWith('.')) return this.classes.has(sel.slice(1))
    return this.tagName === sel.toUpperCase()
  }

  private matches(selector: string): boolean {
    return selector.split(',').some(part => this.matchesSimple(part))
  }

  querySelectorAll<T extends FakeTouchElement = FakeTouchElement>(selector: string): T[] {
    const out: T[] = []
    const walk = (node: FakeTouchElement) => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child as T)
        walk(child)
      }
    }
    walk(this)
    return out
  }

  querySelector<T extends FakeTouchElement = FakeTouchElement>(selector: string): T | null {
    return this.querySelectorAll<T>(selector)[0] ?? null
  }
}

describe('TouchControls held button releases', () => {
  function setup() {
    const win = Object.assign(new EventTarget(), {
      innerWidth: 844,
      innerHeight: 390,
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
    }) as unknown as Window & EventTarget
    const docEl = new FakeTouchElement('html')
    const body = new FakeTouchElement('body')
    const doc = Object.assign(new EventTarget(), {
      documentElement: docEl,
      body,
      hidden: false,
      createElement: (tag: string) => new FakeTouchElement(tag),
      querySelector: () => null,
      querySelectorAll: () => [],
    })

    vi.stubGlobal('window', win)
    vi.stubGlobal('document', doc)
    vi.stubGlobal('navigator', { maxTouchPoints: 5 })
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' }))
    vi.stubGlobal('screen', {})
    vi.stubGlobal('innerWidth', 844)
    vi.stubGlobal('innerHeight', 390)
    vi.stubGlobal('addEventListener', win.addEventListener.bind(win))
    vi.stubGlobal('removeEventListener', win.removeEventListener.bind(win))
    vi.stubGlobal('getComputedStyle', () => ({ paddingLeft: '0px', paddingRight: '0px', paddingTop: '0px', paddingBottom: '0px' }))

    const input = new Input(win)
    const controls = new TouchControls(input, body as unknown as HTMLElement)
    const root = controls.element as unknown as FakeTouchElement
    const send = (btn: FakeTouchElement, type: string, pointerId: number) => {
      btn.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { pointerId, pointerType: 'touch' }))
    }
    return { win, doc, input, controls, root, send }
  }

  it('combines TUCK, strafe and JUMP without losing a hold or carrying it into water', () => {
    const { input, controls, root, send } = setup()
    try {
      input.jumpOnSpace = true
      controls.setVehicleKind('rey')
      controls.enabled = true
      controls.update()
      const button = (name: string) => root.querySelector(`[data-action="${name}"]`)!
      const left = button('throttleDown'), right = button('throttleUp')
      const tuck = button('special'), jump = button('brakes'), board = button('zorb')
      expect([left, right, tuck, jump, board].filter(b => !b.hidden).map(b => b.textContent))
        .toEqual(['LEFT', 'RIGHT', 'TUCK', 'JUMP', 'BOARD'])
      send(tuck, 'pointerdown', 1)
      send(left, 'pointerdown', 2)
      send(left, 'pointerdown', 3)
      send(left, 'pointerup', 2)
      expect(input.poll()).toMatchObject({ w: -1, z: -1 })
      send(right, 'pointerdown', 4)
      expect(input.poll()).toMatchObject({ w: 0, z: -1 })
      send(left, 'lostpointercapture', 3)
      send(jump, 'pointerdown', 5)
      expect(input.poll()).toMatchObject({ w: 1, z: -1, brakes: true })
      send(right, 'pointercancel', 4)
      expect(input.poll()).toMatchObject({ w: 0, z: -1, brakes: true })
      send(left, 'pointerdown', 6)
      input.reySwimming = true
      controls.setSwimming(true)
      expect(input.poll()).toMatchObject({ w: 0, z: 0, brakes: false })
      expect([left.textContent, right.textContent]).toEqual(['DIVE', 'RISE'])
      expect(tuck.hidden && jump.hidden).toBe(true)
      send(left, 'pointerdown', 7)
      send(tuck, 'pointerup', 1)
      send(left, 'lostpointercapture', 6)
      expect(input.poll()).toMatchObject({ w: 0, z: -1 })
      send(left, 'pointerup', 7)
      send(right, 'pointerdown', 8)
      expect(input.poll()).toMatchObject({ w: 0, z: 1 })
      input.reySwimming = false
      controls.setSwimming(false)
      expect(input.poll()).toMatchObject({ w: 0, z: 0 })
      send(jump, 'pointerdown', 9)
      send(jump, 'pointercancel', 9)
      send(tuck, 'pointerdown', 10)
      send(tuck, 'pointerup', 10)
      expect(input.poll()).toMatchObject({ z: -1, brakes: false })
      expect(input.poll().z).toBe(0)
      send(board, 'pointerdown', 11)
      send(board, 'pointerup', 11)
      send(jump, 'pointerdown', 12)
      expect(input.poll()).toMatchObject({ special: true, zorb: false, brakes: true })
      controls.cancelActive()
      expect(input.poll()).toMatchObject({ special: true, zorb: false, brakes: false })
    } finally {
      controls.dispose()
      input.dispose()
      vi.unstubAllGlobals()
    }
  })

  it('stops Cyber THRUST and stops LET OUT once on lift, cancel, multi-touch release, trailing lost capture, and blur/hide', () => {
    const { win, doc, input, controls, root, send } = setup()
    const reel: number[] = []
    try {
      controls.setVehicleKind('cyber', 0)
      controls.setGear({ attached: () => true, letGo: () => {}, setReel: direction => reel.push(direction) })
      controls.enabled = true
      controls.update()

      const thrustBtn = root.querySelector('[data-action="special"]')!
      const letOutBtn = root.querySelector('[data-action="letOut"]')!
      expect(thrustBtn).toBeTruthy()
      expect(letOutBtn).toBeTruthy()
      expect(thrustBtn.textContent).toBe('THRUST')
      expect(letOutBtn.hidden).toBe(false)

      // 1. Press then lift (+ trailing lostpointercapture changes nothing).
      send(thrustBtn, 'pointerdown', 1)
      expect(input.state.special).toBe(true)
      expect(thrustBtn.classList.contains('held')).toBe(true)
      send(thrustBtn, 'pointerup', 1)
      expect(input.state.special).toBe(false)
      expect(thrustBtn.classList.contains('held')).toBe(false)
      send(thrustBtn, 'lostpointercapture', 1)
      expect(input.state.special).toBe(false)

      reel.length = 0
      send(letOutBtn, 'pointerdown', 11)
      expect(reel).toEqual([1])
      expect(letOutBtn.classList.contains('held')).toBe(true)
      send(letOutBtn, 'pointerup', 11)
      expect(reel).toEqual([1, 0])
      expect(letOutBtn.classList.contains('held')).toBe(false)
      send(letOutBtn, 'lostpointercapture', 11)
      expect(reel).toEqual([1, 0])

      // 2. Press then cancel (+ trailing lostpointercapture changes nothing).
      send(thrustBtn, 'pointerdown', 2)
      expect(input.state.special).toBe(true)
      send(thrustBtn, 'pointercancel', 2)
      expect(input.state.special).toBe(false)
      expect(thrustBtn.classList.contains('held')).toBe(false)
      send(thrustBtn, 'lostpointercapture', 2)
      expect(input.state.special).toBe(false)

      reel.length = 0
      send(letOutBtn, 'pointerdown', 12)
      expect(reel).toEqual([1])
      send(letOutBtn, 'pointercancel', 12)
      expect(reel).toEqual([1, 0])
      expect(letOutBtn.classList.contains('held')).toBe(false)
      send(letOutBtn, 'lostpointercapture', 12)
      expect(reel).toEqual([1, 0])

      // 3. Two overlapping fingers: lifting the first keeps held; lifting the second releases once;
      //    trailing lostpointercapture changes nothing.
      send(thrustBtn, 'pointerdown', 3)
      send(thrustBtn, 'pointerdown', 4)
      expect(input.state.special).toBe(true)
      send(thrustBtn, 'pointerup', 3)
      send(thrustBtn, 'lostpointercapture', 3)
      expect(input.state.special).toBe(true)
      expect(thrustBtn.classList.contains('held')).toBe(true)
      send(thrustBtn, 'pointerup', 4)
      expect(input.state.special).toBe(false)
      expect(thrustBtn.classList.contains('held')).toBe(false)
      send(thrustBtn, 'lostpointercapture', 4)
      expect(input.state.special).toBe(false)

      reel.length = 0
      send(letOutBtn, 'pointerdown', 13)
      send(letOutBtn, 'pointerdown', 14)
      expect(reel).toEqual([1])
      send(letOutBtn, 'pointerup', 13)
      send(letOutBtn, 'lostpointercapture', 13)
      expect(reel).toEqual([1])
      expect(letOutBtn.classList.contains('held')).toBe(true)
      send(letOutBtn, 'pointerup', 14)
      expect(reel).toEqual([1, 0])
      expect(letOutBtn.classList.contains('held')).toBe(false)
      send(letOutBtn, 'lostpointercapture', 14)
      expect(reel).toEqual([1, 0])

      // 4. Direct lostpointercapture without prior pointerup releases both buttons once.
      send(thrustBtn, 'pointerdown', 5)
      expect(input.state.special).toBe(true)
      send(thrustBtn, 'lostpointercapture', 5)
      expect(input.state.special).toBe(false)
      send(thrustBtn, 'pointerup', 5)
      expect(input.state.special).toBe(false)

      reel.length = 0
      send(letOutBtn, 'pointerdown', 15)
      expect(reel).toEqual([1])
      send(letOutBtn, 'lostpointercapture', 15)
      expect(reel).toEqual([1, 0])
      send(letOutBtn, 'pointerup', 15)
      expect(reel).toEqual([1, 0])

      // 5. Window blur and tab visibility loss release both held buttons once and ignore stale lifts.
      reel.length = 0
      send(thrustBtn, 'pointerdown', 6)
      send(letOutBtn, 'pointerdown', 16)
      expect(input.state.special).toBe(true)
      expect(reel).toEqual([1])
      win.dispatchEvent(new Event('blur'))
      expect(input.state.special).toBe(false)
      expect(reel).toEqual([1, 0])
      send(thrustBtn, 'pointerup', 6)
      send(letOutBtn, 'pointerup', 16)
      expect(input.state.special).toBe(false)
      expect(reel).toEqual([1, 0])

      reel.length = 0
      send(thrustBtn, 'pointerdown', 7)
      send(letOutBtn, 'pointerdown', 17)
      doc.hidden = true
      doc.dispatchEvent(new Event('visibilitychange'))
      expect(input.state.special).toBe(false)
      expect(reel).toEqual([1, 0])
      send(thrustBtn, 'lostpointercapture', 7)
      send(letOutBtn, 'lostpointercapture', 17)
      expect(input.state.special).toBe(false)
      expect(reel).toEqual([1, 0])
    } finally {
      controls.dispose()
      input.dispose()
      vi.unstubAllGlobals()
    }
  })
})
