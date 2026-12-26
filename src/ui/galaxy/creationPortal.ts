import { CREATOR_KEY_EVENT } from '../../core/creatorKey'
import { hasCreatorAccess, VEHICLE_ACCESS_EVENT } from '../../vehicles/available'
import { CARD_CLOSE } from '../cardClose'
import { solarCorona, type SolarDisc } from './solarCorona'
import './creationPortal.css'

/** Each voice belongs to the passage. The cue bus, its context and their gain controls belong to GameAudio. */
function swell(bus: GainNode) {
  const ctx = bus.context
  const gain = ctx.createGain()
  const at = ctx.currentTime
  gain.gain.setValueAtTime(0, at)
  gain.gain.linearRampToValueAtTime(.11, at + 1.15)
  gain.gain.exponentialRampToValueAtTime(.0001, at + 2.5)
  gain.connect(bus)
  const voices = [146.83, 220, 293.66, 369.99, 440.5].map((hz, index) => {
    const voice = ctx.createOscillator()
    voice.type = 'sine'
    voice.frequency.setValueAtTime(hz * .996, at)
    voice.frequency.exponentialRampToValueAtTime(hz, at + 1.4)
    voice.connect(gain)
    voice.start(at + .065 * index)
    voice.stop(at + 2.5)
    return voice
  })
  return () => {
    for (const voice of voices) { voice.stop(); voice.disconnect() }
    gain.disconnect()
  }
}

/** Returns once the visitor leaves the Void. Both exits release the frame before handing control back to the lobby. */
export function visitCreationVoid(sun: SolarDisc, audio: Promise<GainNode | undefined>, entryURL: URL,
  signal: AbortSignal, covered: () => void): Promise<URL | undefined> {
  if (signal.aborted) return Promise.resolve(undefined)
  return new Promise((resolve, reject) => {
    const lifetime = new AbortController()
    const dialog = document.createElement('dialog')
    dialog.className = 'sun-portal'
    dialog.tabIndex = -1
    dialog.setAttribute('aria-label', 'SolarForge')
    const root = document.createElement('div')
    root.className = 'sun-portal-lab'
    root.inert = true
    const canvas = document.createElement('canvas')
    canvas.className = 'solar-plunge'
    canvas.setAttribute('aria-hidden', 'true')
    const close = document.createElement('button')
    close.type = 'button'
    close.className = 'card-close'
    close.setAttribute('aria-label', 'Back to Galaxy')
    close.innerHTML = CARD_CLOSE
    const status = document.createElement('span')
    status.className = 'solar-loading'
    status.setAttribute('role', 'status')
    dialog.append(root, canvas, status, close)
    const shell = document.querySelector('.mira-shell.exploration-ui') ?? document.body
    shell.append(dialog)
    let frame = 0, loading = 0, deadline = 0, ready = false, arrived = false
    let corona: ReturnType<typeof solarCorona>
    let disposeLab: (() => void | Promise<void>) | undefined, stopSound: (() => void) | undefined
    const finish = async (url?: URL, error?: unknown) => {
      if (lifetime.signal.aborted) return
      lifetime.abort()
      cancelAnimationFrame(frame)
      clearTimeout(loading)
      clearTimeout(deadline)
      corona?.dispose()
      stopSound?.()
      try {
        // Keep the document attached until its renderer has released the device.
        await disposeLab?.()
        if (error) reject(error)
        else resolve(url)
      } catch (cleanupError) {
        reject(cleanupError)
      } finally {
        dialog.close()
        dialog.remove()
      }
    }
    const listen = { signal: lifetime.signal }
    const checkAccess = () => { if (!hasCreatorAccess()) void finish() }
    window.addEventListener(CREATOR_KEY_EVENT, checkAccess, listen)
    window.addEventListener(VEHICLE_ACCESS_EVENT, checkAccess, listen)
    signal.addEventListener('abort', () => finish(), listen)
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish() }, listen)
    close.addEventListener('click', () => finish(), listen)
    const reveal = () => {
      if (!ready || !arrived || lifetime.signal.aborted) return
      clearTimeout(deadline)
      clearTimeout(loading)
      status.remove()
      close.remove()
      root.inert = false
      dialog.classList.add('is-ready')
      root.querySelector('iframe')?.focus({ preventScroll: true })
    }
    const enter = () => {
      arrived = true
      dialog.classList.add('has-arrived')
      corona?.dispose()
      corona = undefined
      canvas.remove()
      covered()
      reveal()
    }
    try {
      dialog.showModal()
      dialog.focus?.({ preventScroll: true })
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
      if (reduced) enter()
      else {
        corona = solarCorona(canvas, sun)
        if (!corona) dialog.classList.add('solar-fallback')
        void audio.then(bus => { if (bus && !arrived && !lifetime.signal.aborted) stopSound = swell(bus) })
        const start = performance.now()
        const draw = (now: number) => {
          const t = Math.min(1, (now - start) / 2400)
          if (t >= 1) { enter(); return }
          corona?.draw(t)
          frame = requestAnimationFrame(draw)
        }
        draw(start)
      }
      loading = window.setTimeout(() => { status.textContent = 'Opening SolarForge…' }, 2900)
      deadline = window.setTimeout(() => finish(undefined, new Error('Lab did not open')), 60000)
      void import('../../dev/theLab/mount').then(({ openCreationLab }) => {
        if (lifetime.signal.aborted) return
        disposeLab = openCreationLab(root, {
          entryURL, signal: lifetime.signal,
          onReady: () => { ready = true; reveal() },
          onClose: () => finish(), onPlaytest: url => finish(url),
        })
      }).catch(error => finish(undefined, error))
    } catch (error) { finish(undefined, error) }
  })
}
