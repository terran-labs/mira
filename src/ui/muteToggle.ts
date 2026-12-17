/**
 * The one mute button (#739, #747): a speaker that shows sound on or off, on the shared mute
 * setting (audio.muted). The lobby's quick controls and the Master volume row (Settings, Search
 * and the in-game Sound card) each wear one; pressing any of them changes them all. Its tooltip
 * (tooltip.ts, data-tip) and accessible name say what a press will do.
 */
import { params } from '../../shared/params'
import { muted as mutedSetting } from '../audio/params'

/** Sound on: a speaker with two waves (#739). */
export const SPEAKER_ICON = 'M4 9.5H7.5L12 5.5V18.5L7.5 14.5H4Z M15.4 9.3C16.2 10 16.7 11 16.7 12S16.2 14 15.4 14.7 M17.9 6.9C19.4 8.2 20.3 10 20.3 12S19.4 15.8 17.9 17.1'
/** Sound off: a slashed circle over a speaker, with breaks in the speaker outline at the slash (#739). */
export const SPEAKER_MUTED_ICON = 'M12 1.5A10.5 10.5 0 1 1 12 22.5A10.5 10.5 0 1 1 12 1.5Z M4.58 4.58L19.42 19.42 M7.1 9.5H6V14.5H9L14 18V16.7 M14 11.3V6L11 8.1'
/** The mute button's icon, accessible name and pressed state for a mute setting (#739). */
export function muteButtonState(isMuted: boolean): { icon: string; label: string; pressed: 'true' | 'false' } {
  return isMuted ? { icon: SPEAKER_MUTED_ICON, label: 'Unmute sound', pressed: 'true' } : { icon: SPEAKER_ICON, label: 'Mute sound', pressed: 'false' }
}

/**
 * Make `button` a mute toggle on the shared setting until `signal` aborts. `iconClass` names its
 * icon for the caller's stylesheet; `cue` sounds when sound comes back on (a click heard only then).
 */
export function bindMuteButton(button: HTMLButtonElement, signal: AbortSignal, iconClass: string, cue?: () => void): void {
  button.type = 'button'
  button.innerHTML = `<svg class="${iconClass}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path/></svg>`
  const sync = () => {
    const state = muteButtonState(mutedSetting.value)
    button.querySelector('path')!.setAttribute('d', state.icon)
    button.setAttribute('aria-label', state.label)
    button.dataset.tip = state.label
    button.setAttribute('aria-pressed', state.pressed)
  }
  sync()
  button.addEventListener('click', () => {
    const next = !mutedSetting.value
    params.set(mutedSetting.def.id, next)
    if (!next) cue?.()
  }, { signal })
  const unwatch = params.onChange(id => { if (id === mutedSetting.def.id) sync() })
  signal.addEventListener('abort', unwatch, { once: true })
}
