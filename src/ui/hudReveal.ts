/**
 * The HUD's entry reveal (hud-reveal.css): once per arrival in a world, the play interface comes
 * in group by group, each sliding a short way in from its own edge as it fades up, timed to land
 * as the descent's camera settles. The owner, 25 November 2026: "Fade the initial sidebar,
 * minimap, etc UX in slower as the user is entering a world. Try and do a cool animation so it
 * slides and fades gracefully in."
 *
 * A deliberate exception to the interface's rule that nothing slides: only this one reveal, at
 * entry. Nothing opening during play slides, and nothing moves once it is done. Pausing, a
 * vehicle change, a quality change or panels opening never replay it: Shell calls
 * startHudReveal only where a world is entered (the descent and covered entry), and the reveal
 * ends early if play stops (the pause menu) so a resume shows the HUD as it was.
 *
 * Only opacity and the individual `translate` property animate, from a starting keyframe to the
 * element's own value, so every group ends exactly where its rules put it, and nothing is built.
 */
import { defineParam, params } from '../../shared/params'
import './hud-reveal.css'

export const hudRevealOn = defineParam({ id: 'hud.revealOn', label: 'Entry reveal: the HUD slides and fades in on arrival', group: 'Interface', scope: 'client', default: true })
/** How long each group takes to come in, in milliseconds. */
export const hudRevealMs = defineParam({ id: 'hud.revealMs', label: 'Entry reveal: each group (ms)', group: 'Interface', scope: 'client', default: 750, min: 0, max: 3000, step: 50 })
/** The wait between one group starting and the next, in milliseconds. */
export const hudRevealStep = defineParam({ id: 'hud.revealStep', label: 'Entry reveal: between groups (ms)', group: 'Interface', scope: 'client', default: 110, min: 0, max: 1000, step: 10 })

/** Groups in order, by their --reveal-at index (hud-reveal.css); the last one's index. */
export const HUD_REVEAL_LAST = 6
export const HUD_REVEAL_ATTRIBUTE = 'data-hud-reveal'
/** On a group that opened or closed while the reveal ran: it appears at once (hud-reveal.css). */
export const HUD_REVEAL_SKIP = 'data-reveal-skip'

function setTiming(root: HTMLElement): void {
  root.style.setProperty('--reveal-ms', `${hudRevealMs.value}ms`)
  root.style.setProperty('--reveal-step', `${hudRevealStep.value}ms`)
}

/** The whole reveal's length in milliseconds at the current settings. */
export const hudRevealTotal = (): number => hudRevealMs.value + hudRevealStep.value * HUD_REVEAL_LAST

const running = new WeakMap<HTMLElement, () => void>()

/** Paint only behind the opaque lobby. Keep play, input and the reveal clock stopped. */
export function prepareHudReveal(root: HTMLElement, cover: HTMLElement): void {
  if (!hudRevealOn.value || hudRevealTotal() <= 0 || !cover.isConnected || cover.hidden ||
      root.classList.contains('is-playing') || root.hasAttribute('data-hud-ready')) return
  const style = getComputedStyle(cover)
  if (style.display === 'none' || style.visibility !== 'visible' || style.opacity !== '1') return
  const nav = root.querySelector<HTMLElement>('.hud-navigation')
  root.setAttribute('data-hud-ready', nav?.hidden ? 'show-nav' : '')
  setTiming(root)
  if (nav) nav.hidden = false
}

export function clearHudReady(root: HTMLElement): void {
  if (!root?.hasAttribute?.('data-hud-ready')) return
  if (!root.classList.contains('is-playing') && root.getAttribute('data-hud-ready') === 'show-nav') {
    const nav = root.querySelector<HTMLElement>('.hud-navigation')
    if (nav) nav.hidden = true
  }
  root.removeAttribute('data-hud-ready')
}

/**
 * Play the reveal on the shell `root`, called just after play begins (Shell.closeMenu). Sets one attribute for the reveal's length
 * and clears it after, or at once if play stops first.
 */
export function startHudReveal(root: HTMLElement, inspector?: HTMLElement): void {
  clearHudReady(root)
  running.get(root)?.()
  // A reveal must never throw on entry: without a real shell element (a test's stand-in, or
  // anywhere without the DOM's observer) there is simply no reveal.
  if (typeof root?.classList?.contains !== 'function' || typeof MutationObserver === 'undefined') return
  if (!hudRevealOn.value || hudRevealTotal() <= 0 || !root.classList.contains('is-playing')) return
  setTiming(root)
  root.setAttribute(HUD_REVEAL_ATTRIBUTE, '')
  // Whether the panels show as the reveal starts. Opened or closed after that by the player, they
  // are not part of the arrival: they appear at once, with their own motion, if any.
  // A closed inspector can be parked outside the DOM. Watch its own hidden flag
  // so there is no computed style read while the lobby is closing.
  const hidden = inspector?.hidden
  const watch = new MutationObserver(() => {
    if (!root.classList.contains('is-playing')) { end(); return }
    if (inspector && inspector.hidden !== hidden) inspector.setAttribute(HUD_REVEAL_SKIP, '')
  })
  const timer = setTimeout(() => end(), hudRevealTotal() + 50)
  const off = params.onChange(id => { if (id === hudRevealOn.def.id && !hudRevealOn.value) end() })
  function end(): void {
    clearTimeout(timer); watch.disconnect(); off(); running.delete(root)
    root.removeAttribute(HUD_REVEAL_ATTRIBUTE)
    inspector?.removeAttribute(HUD_REVEAL_SKIP)
  }
  watch.observe(root, { attributeFilter: ['class'] })
  if (inspector) watch.observe(inspector, { attributeFilter: ['hidden'] })
  running.set(root, end)
}
