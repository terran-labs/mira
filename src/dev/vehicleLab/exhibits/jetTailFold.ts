/**
 * Jet tail fold study (issue #287): ways for the Mk2's hexagonal tail ring to fold out of sight
 * for hover and landing, leaving only the two pairs of fins that carry it.
 *
 * Vehicle lab only. The game's jet is not touched: this exhibit builds the shipped design with
 * its ring left out (jetTail/rig.ts) and puts the ring back as separate parts that four schemes
 * pose. Stock, and every scheme at 0 %, is the shipped tail.
 *
 * The controls sit over the view (LabModel.overlay), so they are in reach on a phone with the
 * sheet closed and while orbiting; the same panel is in the sidebar under Tail fold.
 *
 *   vehicle-lab.html?vehicle=jet-tail-fold&scheme=slide|scissor|split|iris|stock&fold=0..100&auto=1
 *
 * For scripted frames: vehicleLab.control('tail.scheme', 0..4), control('tail.fold', 0..100),
 * control('tail.hover', true|false) to play, control('tail.auto', true|false).
 */
import * as THREE from 'three/webgpu'
import { NextJet } from '../../../vehicles/jetgen/NextJet'
import { GROUND_Y } from '../../../vehicles/jetgen/shapes'
import { MK2_EYE, SHIPPED_JET } from '../../../vehicles/jetgen/shipped'
import { jetScale } from '../../../vehicles/jetgen/size'
import { readShippedTail, TAILLESS_JET, TAIL_SCHEMES, TailRig } from '../jetTail/rig'
import type { LabExhibit } from '../types'
import * as ui from '../ui'

/** The game's close model is built at this detail (GameJet.near); the study matches it. */
const DETAIL = .6
/** Seconds for a whole fold, flight to hover. */
const SECONDS = 4
/** Seconds Auto rests at each end before folding back. */
const REST = 1.2
/** Control surface travel, radians, as NextJet.setControls. */
const TRAVEL = .35
const GEAR = ['With fold', 'Up', 'Down']

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

export const jetTailFold: LabExhibit = {
  // Its own heading: under 'Design studies' the lab would rename it as a second round of jets.
  section: 'Animation studies',
  id: 'jet-tail-fold',
  aliases: ['jet-tail', 'tail-fold'],
  title: 'Jet tail fold',
  family: 'jet',
  paramGroups: [],
  async designs() {
    return [{
      id: 'hex-mk2-fold', name: 'Hexring Mk2: tail fold for hover',
      notes: ['Four ways to stow the tail ring, leaving the two pairs of fins. Pick one over the view, then press Flight ⇄ Hover or drag Fold.', 'Lab study for issue #287. The game’s jet is unchanged.'],
    }]
  },
  async build() {
    const jet = new NextJet(TAILLESS_JET, DETAIL)
    const rig = new TailRig(readShippedTail(), jet.materials, DETAIL)
    // Before the shading is applied, so the ring wears the same paint and chrome as the body.
    jet.object.add(rig.object)
    jet.showroom()
    const size = jetScale()
    const object = new THREE.Group()
    object.scale.setScalar(size)
    object.add(jet.object)

    const query = new URLSearchParams(location.search)
    const named = TAIL_SCHEMES.findIndex(s => s.id === query.get('scheme'))
    const numbered = query.get('scheme') === null ? NaN : Number(query.get('scheme'))
    let scheme = named >= 0 ? named : Number.isInteger(numbered) && numbered >= 0 && numbered < TAIL_SCHEMES.length ? numbered : 1
    let fold = clamp01((Number(query.get('fold')) || 0) / 100)
    /** Where a running fold is heading, or null when it is at rest or being dragged. */
    let target: number | null = null
    let auto = query.get('auto') === '1'
    let rest = 0
    let gearMode = 0, gear = 0
    let live = true

    /** Keeps the address bar a link to this scheme at this fold. */
    const remember = () => {
      if (!live) return
      const q = new URLSearchParams(location.search)
      q.set('scheme', TAIL_SCHEMES[scheme].id); q.set('fold', String(Math.round(fold * 100)))
      if (auto) q.set('auto', '1'); else q.delete('auto')
      history.replaceState(null, '', `?${q.toString()}`)
    }

    // One panel over the view and one in the sidebar; both show the same state.
    const panels: { root: HTMLElement; sync(): void }[] = []
    const sync = () => { for (const p of panels) p.sync() }
    const setScheme = (index: number) => {
      scheme = Math.min(TAIL_SCHEMES.length - 1, Math.max(0, Math.round(index) || 0))
      if (scheme === 0) { target = null; auto = false }
      sync(); remember()
    }
    const setFold = (value: number) => { fold = clamp01(value); target = null; auto = false; sync() }
    /** Runs the fold to hover (1) or flight (0); with no argument, to whichever end it is not at or heading for. */
    const play = (to?: number) => {
      if (scheme === 0) return
      target = to ?? ((target ?? (fold >= .5 ? 1 : 0)) === 1 ? 0 : 1)
      auto = false
      sync()
    }
    const setAuto = (on: boolean) => {
      auto = on && scheme !== 0
      if (auto) { target = fold >= 1 ? 0 : 1; rest = 0 }
      sync(); remember()
    }

    const panel = () => {
      const root = ui.el('div', 'tailfold')
      const pick = ui.segmented('Tail fold', TAIL_SCHEMES.map(s => s.short), scheme, setScheme)
      const caption = ui.el('div', 'note')
      const row = ui.el('div', 'tailfold-row')
      const go = ui.button('Flight ⇄ Hover', () => play(), 'btn')
      go.title = 'Play the fold to hover, or back to flight'
      const loop = ui.button('Auto', () => setAuto(!auto), 'btn')
      loop.title = 'Fold and unfold over and over'
      const out = ui.el('output')
      const range = ui.el('input')
      range.type = 'range'; range.min = '0'; range.max = '100'; range.step = '1'
      range.setAttribute('aria-label', 'Fold, percent')
      range.oninput = () => setFold(Number(range.value) / 100)
      range.onchange = remember
      row.append(go, loop, out, range)
      root.append(pick.root, caption, row)
      let shown = -1, percent = -1
      const one = {
        root,
        sync() {
          if (shown !== scheme) {
            shown = scheme
            pick.set(scheme)
            caption.textContent = scheme ? `${TAIL_SCHEMES[scheme].name}. ${TAIL_SCHEMES[scheme].caption}` : TAIL_SCHEMES[0].caption
            go.disabled = loop.disabled = range.disabled = scheme === 0
          }
          const p = scheme ? Math.round(fold * 100) : 0
          if (p !== percent) { percent = p; range.value = String(p); out.textContent = p === 0 ? 'Flight' : p === 100 ? 'Hover' : `${p}%` }
          go.setAttribute('aria-pressed', String(scheme !== 0 && (target ?? (fold >= .5 ? 1 : 0)) === 1))
          loop.setAttribute('aria-pressed', String(auto))
        },
      }
      one.sync()
      return one
    }
    const overlay = panel()
    panels.push(overlay)
    if (auto && scheme) target = fold >= 1 ? 0 : 1

    return {
      object,
      groundY: GROUND_Y * size,
      overlay: overlay.root,
      setColors(body, accent) { jet.setColors(body, accent) },
      resetColors() { jet.setColors(SHIPPED_JET.paint, SHIPPED_JET.accent) },
      update(dt, state) {
        if (target !== null) {
          if (fold !== target) {
            const step = dt / SECONDS
            fold = target > fold ? Math.min(target, fold + step) : Math.max(target, fold - step)
            for (const p of panels) p.sync()
          } else if (auto) {
            rest += dt
            if (rest >= REST) { rest = 0; target = target ? 0 : 1; for (const p of panels) p.sync() }
          } else { target = null; for (const p of panels) p.sync(); remember() }
        }
        const f = scheme ? fold : 0
        rig.pose(scheme, f)
        // The ring's control surfaces work in flight and centre as a fold begins.
        rig.setControls(-state.pitch, state.steer, state.yaw, TRAVEL, 1 - clamp01(f / .04))
        // 'With fold' lowers the gear over the last part of the fold, as a landing would.
        const wanted = gearMode === 0 ? clamp01((f - .55) / .4) : gearMode - 1
        gear += Math.sign(wanted - gear) * Math.min(Math.abs(wanted - gear), dt * (gearMode === 0 ? 4 : .7))
        jet.setGear(gear); jet.setThrottle(state.animate ? state.throttle : .4)
        jet.setVector(-state.pitch * .3, state.steer * .06 + state.yaw * .26)
      },
      cockpit: { eye: new THREE.Vector3(...MK2_EYE) },
      controls: [
        {
          kind: 'custom', id: 'tail.scheme', label: 'Scheme', group: 'Tail fold',
          // The sidebar is rebuilt on every selection: the newest panel replaces the last one.
          build() { const p = panel(); panels.length = 1; panels.push(p); return p.root },
          set(value) { setScheme(Number(value)) },
        },
        { kind: 'custom', id: 'tail.fold', label: 'Fold', group: 'Tail fold', set(value) { setFold(Number(value) / 100) } },
        { kind: 'custom', id: 'tail.hover', label: 'Hover', group: 'Tail fold', set(value) { play(value ? 1 : 0) } },
        { kind: 'custom', id: 'tail.auto', label: 'Auto', group: 'Tail fold', set(value) { setAuto(Boolean(value)) } },
        { kind: 'cycle', id: 'tail.gear', label: 'Landing gear', group: 'Tail fold', options: GEAR, index: 0, onChange: i => { gearMode = i } },
      ],
      dispose() { live = false; panels.length = 0; jet.dispose() },
    }
  },
}
