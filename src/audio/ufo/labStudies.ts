/**
 * UFO Studies (issue #630): the Sound study the lab page mounts in its 'sound' slot.
 *
 * Every voice is synthesised (./voices.ts). A craft family's sustained voice follows a distance
 * and a speed set by sliders or by a fly-by; the events (materialise in four looks, the instant
 * departure, the one squeal in the record), the tractor beam and silence play on buttons. A
 * small drawing shows where the craft is relative to the listener and the bus's spectrum.
 */
import type { UfoLabContext, UfoLabStudy } from '../../world/ufo/motion/contract'
import { button, check, choices, dial, fieldset, readChoice, readSeed, seedField } from '../../world/ufo/motion/controls'
import { renderNotes } from '../../world/ufo/encounter/notes'
import { FAMILY_LABELS, VOICE_FAMILIES, spatial, type VoiceFamily } from './voices'
import { UfoSound } from './stage'
import { ufoDopplerScale, ufoHumLevel, ufoSilenceDepth, ufoVolume } from './params'
import type { MaterialiseLook } from '../../world/ufo/motion/trajectories'

const LOOKS: readonly MaterialiseLook[] = ['fold', 'shimmer', 'condense', 'pop']
const LOOK_LABELS: Record<MaterialiseLook, string> = { fold: 'Fold open', shimmer: 'Shimmer', condense: 'Condense', pop: 'Silent pop' }
const SIZES: Record<VoiceFamily, number> = { hull: 320, craft: 18, orb: 3, silent: 40 }

function range(parent: HTMLElement, label: string, min: number, max: number, step: number, value: number, unit: string, signal: AbortSignal, onInput: (v: number) => void): HTMLInputElement {
  const l = document.createElement('label')
  l.className = 'ufs-dial'
  const name = document.createElement('span'); name.textContent = label
  const out = document.createElement('output')
  const input = document.createElement('input')
  input.type = 'range'; input.min = String(min); input.max = String(max); input.step = String(step); input.value = String(value)
  const show = () => { out.textContent = `${input.value} ${unit}` }
  show()
  input.addEventListener('input', () => { show(); onInput(Number(input.value)) }, { signal })
  l.append(name, out, input)
  parent.append(l)
  return input
}

function mountSound(container: HTMLElement, ctx: UfoLabContext): () => void {
  const ac = new AbortController()
  const signal = AbortSignal.any([ac.signal, ctx.signal])
  const q = ctx.query
  const state = {
    family: readChoice(q, 'u.voice', VOICE_FAMILIES, 'hull'),
    seed: readSeed(q, 'u.vseed', 630),
    distance: 120, speed: 0, flyby: true, beam: false, lift: 0.5, size: 0,
  }
  state.size = SIZES[state.family]
  const sound = new UfoSound(ctx.portal)
  container.replaceChildren()
  container.classList.add('ufs-study-host')
  const root = document.createElement('div')
  root.className = 'ufs-study ready'
  // The card carries the title. The readout sits under the drawing, where it can wrap.
  root.innerHTML = `
    <div class="ufs-left">
      <div class="ufs-stage" style="background:#1d1c1a;height:min(44svh,380px)">
        <canvas aria-label="Where the craft is relative to the listener, and what the voices sound like"></canvas>
      </div>
      <p class="ufs-readout" aria-live="off"></p>
      <p class="ufs-caption"></p>
    </div>
    <div class="ufs-bench"></div>`
  container.append(root)
  const canvas = root.querySelector('canvas')!
  canvas.style.opacity = '1'
  const readout = root.querySelector<HTMLElement>('.ufs-readout')!
  const caption = root.querySelector('.ufs-caption')!
  caption.textContent = 'Every sound here is synthesised as it plays. The record has almost none to go on, so silence carries as much as any voice.'
  const b = root.querySelector<HTMLElement>('.ufs-bench')!

  const f0 = fieldset(b, 'Listen')
  const start = button(f0, 'Start sound', () => {
    if (sound.enabled) { sound.disable(); start.textContent = 'Start sound'; start.setAttribute('aria-pressed', 'false'); return }
    sound.setCraft(state.family, state.seed, state.size)
    void sound.enable().then(() => { analyser = sound.analyser(); wake() })
    start.textContent = 'Stop sound'; start.setAttribute('aria-pressed', 'true')
  }, signal)
  check(f0, 'Wind in the world (so silence has something to take)', true, v => sound.setBed(v), signal)

  const f1 = fieldset(b, 'Voice')
  choices(f1, VOICE_FAMILIES, k => FAMILY_LABELS[k], state.family, k => {
    state.family = k; state.size = SIZES[k]; sizeInput.value = String(state.size); sizeInput.dispatchEvent(new Event('input'))
    ctx.save('voice', k); sound.setCraft(state.family, state.seed, state.size)
  }, signal)
  seedField(f1, state.seed, v => { state.seed = v; ctx.save('vseed', String(v)); sound.setCraft(state.family, state.seed, state.size) }, signal)
  const sizeInput = range(f1, 'Size', 1, 1500, 1, state.size, 'm', signal, v => { state.size = v; sound.setCraft(state.family, state.seed, state.size) })

  const f2 = fieldset(b, 'Distance and motion')
  check(f2, 'Fly-by (passes at the distance below)', state.flyby, v => { state.flyby = v }, signal)
  range(f2, 'Distance (closest pass)', 5, 2000, 5, state.distance, 'm', signal, v => { state.distance = v })
  range(f2, 'Speed', 0, 400, 5, 60, 'm/s', signal, v => { state.speed = v })
  state.speed = 60

  const f3 = fieldset(b, 'Events')
  const looks = document.createElement('div'); looks.className = 'ufs-choices'; f3.append(looks)
  for (const look of LOOKS) button(looks, 'Materialise: ' + LOOK_LABELS[look], () => { sound.event('materialise', currentDistance, look); sound.hush(1, look === 'pop' ? 0.6 : 4) }, signal)
  const ev = document.createElement('div'); ev.className = 'ufs-choices'; f3.append(ev)
  button(ev, 'Instant departure', () => { sound.event('depart', currentDistance); sound.release() }, signal)
  button(ev, 'The squeal (Rendlesham)', () => { sound.event('squeal', currentDistance) }, signal)
  const sil = document.createElement('div'); sil.className = 'ufs-choices'; f3.append(sil)
  button(sil, 'Silence: the world holds its breath', () => sound.hush(1, 4), signal)
  button(sil, 'The world comes back', () => sound.hush(0, 3), signal)
  const beamBtn = button(sil, 'Tractor beam', () => { state.beam = !state.beam; beamBtn.setAttribute('aria-pressed', String(state.beam)) }, signal)
  range(f3, 'Beam lift', 0, 1, 0.05, state.lift, '', signal, v => { state.lift = v })

  const f4 = fieldset(b, 'Mix (parameter registry)')
  for (const p of [ufoVolume, ufoHumLevel, ufoSilenceDepth, ufoDopplerScale]) dial(f4, p, signal)
  renderNotes(b, ['sound'], 'Notes: the record, and silence')

  let analyser: AnalyserNode | undefined
  let currentDistance = state.distance
  let raf = 0
  let last = 0
  let pathT = 0
  const spec = new Uint8Array(512)
  const sp = { gain: 0, cutoff: 0, doppler: 1 }
  // The drawing runs only while the card is on screen and the tab is visible. With the sound
  // off it is idle: one still frame is drawn after each change, then the loop stops.
  let onScreen = false
  let stale = true
  const io = new IntersectionObserver(entries => { for (const e of entries) onScreen = e.isIntersecting; wake() })
  io.observe(root)
  signal.addEventListener('abort', () => io.disconnect(), { once: true })
  document.addEventListener('visibilitychange', () => wake(), { signal })
  b.addEventListener('input', () => { stale = true; wake() }, { signal })
  b.addEventListener('click', () => { stale = true; wake() }, { signal })
  function wake(): void {
    if (!raf && !signal.aborted) raf = requestAnimationFrame(frame)
  }
  sound.watch(root, signal)
  const frame = (now: number) => {
    raf = 0
    if (!onScreen || document.hidden || (!sound.enabled && !stale)) { last = 0; return }
    stale = false
    raf = requestAnimationFrame(frame)
    if (!sound.enabled) { cancelAnimationFrame(raf); raf = 0 }
    const dt = last && sound.enabled ? Math.min(0.1, (now - last) / 1000) : 0
    last = now
    // A straight pass: along-track position x, closest distance d.
    let x = 0, radial = 0, pan = 0
    const d0 = state.distance
    if (state.flyby && state.speed > 0) {
      const span = Math.max(600, d0 * 3)
      pathT += dt * state.speed
      if (pathT > span) pathT = -span
      x = pathT
      const r = Math.hypot(x, d0)
      radial = (x / r) * state.speed
      pan = x / r
      currentDistance = r
    } else {
      x = 0; pan = 0; radial = -state.speed; currentDistance = d0
    }
    sound.follow(currentDistance, radial, 1, pan, 0.5)
    sound.beam(state.beam ? 1 : 0, state.lift)
    spatial(currentDistance, radial, state.size, ufoDopplerScale.value, sp)
    draw(x, d0, sp)
  }
  const draw = (x: number, d0: number, s: typeof sp) => {
    const w = canvas.clientWidth, h = canvas.clientHeight
    const k = Math.min(devicePixelRatio, 2)
    if (canvas.width !== Math.round(w * k)) { canvas.width = Math.round(w * k); canvas.height = Math.round(h * k) }
    const g = canvas.getContext('2d')
    if (!g || !w) return
    g.setTransform(k, 0, 0, k, 0, 0)
    g.clearRect(0, 0, w, h)
    const span = Math.max(600, d0 * 3)
    const m = (w * 0.42) / span
    const lx = w / 2, ly = h * 0.78
    const cx = lx + x * m, cy = ly - Math.min(h * 0.55, d0 * m * 1.6 + 18)
    g.strokeStyle = 'rgba(241,223,189,.25)'; g.setLineDash([4, 4])
    g.beginPath(); g.moveTo(0, cy); g.lineTo(w, cy); g.stroke(); g.setLineDash([])
    g.beginPath(); g.moveTo(lx, ly); g.lineTo(cx, cy); g.stroke()
    g.fillStyle = '#fff7e9'; g.beginPath(); g.arc(lx, ly, 5, 0, Math.PI * 2); g.fill()
    const r = 4 + Math.min(26, Math.log2(1 + state.size) * 2.6)
    const glow = g.createRadialGradient(cx, cy, 0, cx, cy, r * 2.4)
    glow.addColorStop(0, `rgba(255,240,214,${0.25 + 0.75 * s.gain})`); glow.addColorStop(1, 'rgba(255,240,214,0)')
    g.fillStyle = glow; g.beginPath(); g.arc(cx, cy, r * 2.4, 0, Math.PI * 2); g.fill()
    const line = `${Math.round(currentDistance)} m away · level ${(20 * Math.log10(Math.max(1e-4, s.gain))).toFixed(0)} dB · air above ${Math.round(s.cutoff)} Hz cut · pitch ×${s.doppler.toFixed(3)}`
    if (readout.textContent !== line) readout.textContent = line
    if (analyser) {
      analyser.getByteFrequencyData(spec)
      const bw = w * 0.4, bh = h * 0.16, bx = w - bw - 14, by = 14
      g.fillStyle = 'rgba(0,0,0,.25)'; g.fillRect(bx, by, bw, bh)
      g.fillStyle = 'rgba(241,223,189,.8)'
      const n = 96
      for (let i = 0; i < n; i++) {
        // Log-spaced bins, so the hull's low partials are as wide as the orb's high ones.
        const f = Math.pow(i / n, 2.2) * spec.length
        const v = spec[Math.min(spec.length - 1, Math.floor(f))] / 255
        g.fillRect(bx + (i / n) * bw, by + bh * (1 - v), bw / n - 1, bh * v)
      }
    }
  }
  wake()
  return () => { ac.abort(); cancelAnimationFrame(raf); sound.dispose(); root.remove() }
}

export const studies: UfoLabStudy[] = [{ slot: 'sound', mount: mountSound }]
