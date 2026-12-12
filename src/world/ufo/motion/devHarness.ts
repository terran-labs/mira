/**
 * Temporary harness (branch ufo/motion-sound only): mounts the motion and sound studies the way
 * the UFO Studies page does, so they can be seen before the branches are joined. `?only=<slot>`
 * mounts one study. Delete once the page on ufo/craft-lab mounts them.
 */
import { studies as motion } from './labStudies'
import { studies as sound } from '../../../audio/ufo/labStudies'
import type { UfoLabContext } from './contract'

const q = new URLSearchParams(location.search)
const only = q.get('only')
const host = document.getElementById('studies')!
const ac = new AbortController()
const ctx: UfoLabContext = {
  signal: ac.signal, query: q, portal: false,
  save(key, value) { q.set('u.' + key, value); history.replaceState(null, '', '?' + q) },
}
const disposers: (() => void)[] = []
for (const s of [...motion, ...sound]) {
  if (only && s.slot !== only) continue
  const card = document.createElement('section')
  card.dataset.slot = s.slot
  host.append(card)
  disposers.push(s.mount(card, ctx))
}
addEventListener('pagehide', () => { ac.abort(); for (const d of disposers) d() })
;(window as unknown as { ufoHarness: unknown }).ufoHarness = { dispose: () => { ac.abort(); for (const d of disposers) d() } }
