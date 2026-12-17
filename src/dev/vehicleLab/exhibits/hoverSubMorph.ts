/**
 * Hover to submarine study (issue #373): Venturi mechanisms and their earlier references.
 *
 * Vehicle lab only. The game's hovercraft is not touched: every variation draws the live body
 * (vehicles/hover/HoverBody.ts) and adds its parts round it in hoverSub/rig.ts, with its
 * drive's effects on the air and the water from hoverSub/effects.ts.
 *
 * The controls sit over the view (LabModel.overlay), so they are in reach on a phone with the
 * sheet closed and while orbiting; the same panel is in the sidebar under Submarine.
 *
 *   vehicle-lab.html?vehicle=hover-sub-morph&scheme=venturi-wrap|venturi-intake|venturi-trim&morph=0..100&env=surface|underwater&auto=1
 *
 * For scripted frames: vehicleLab.control('sub.scheme', 0..9), control('sub.morph', 0..100),
 * control('sub.sub', true|false) to play, control('sub.auto', true|false),
 * control('sub.underwater', true|false).
 */
import * as THREE from 'three/webgpu'
import { HoverSubRig, SUB_SCHEMES } from '../hoverSub/rig'
import type { LabExhibit } from '../types'
import * as ui from '../ui'

/** Phones and short landscape screens, where the panel over the view folds (keep in step with vehicle-lab.html). */
const SMALL_SCREEN = '(max-width: 699px), (max-height: 500px)'

/** Seconds for a whole morph, hover to submarine. */
const SECONDS = 5
/** Seconds Auto rests at each end before morphing back. */
const REST = 1.6
/** Height of the hull over the floor: riding its cushion, and swimming over the seabed. */
const GAP = { hover: .3, sub: .7 }
const DEG = Math.PI / 180
const VENTURI_INDEX = SUB_SCHEMES.findIndex(scheme => scheme.venturi)

const clamp01 = (v: number) => Math.min(1, Math.max(0, v))
const smooth = (v: number) => { const t = clamp01(v); return t * t * (3 - 2 * t) }

export const hoverSubMorph: LabExhibit = {
  // Its own heading: under 'Design studies' the lab would rename it as another round of hovercraft.
  section: 'Animation studies',
  id: 'hover-sub-morph',
  aliases: ['hover-sub', 'hover-submarine'],
  title: 'Hover to submarine',
  family: 'hover',
  paramGroups: [],
  async designs() {
    return [{
      id: 'organic-sub', name: 'Hovercraft: hover to submarine',
      notes: ['Compare three Venturi mechanisms at the same morph position. Open Reference studies to revisit Venturi 6 or an earlier hull.'],
    }]
  },
  async build(_info, ctx) {
    const rig = new HoverSubRig()
    // The lab owns `object`'s position (it lifts it by groundY), so the craft floats in `craft`.
    const object = new THREE.Group(), craft = new THREE.Group()
    object.add(craft)
    craft.add(rig.object)

    const query = new URLSearchParams(location.search)
    const named = SUB_SCHEMES.findIndex(s => s.id === query.get('scheme'))
    const numbered = query.get('scheme') === null ? NaN : Number(query.get('scheme'))
    let scheme = named >= 0 ? named : Number.isInteger(numbered) && numbered >= 0 && numbered < SUB_SCHEMES.length ? numbered : VENTURI_INDEX
    let morph = clamp01((Number(query.get('morph')) || 0) / 100)
    /** Where a running morph is heading, or null when it is at rest or being dragged. */
    let target: number | null = null
    let auto = query.get('auto') === '1'
    let underwater = query.get('env') === 'underwater'
    let rest = 0, clock = 0, wet = underwater ? 1 : 0
    let live = true
    ctx.setUnderwater?.(underwater)

    /** Keeps the address bar a link to this scheme, morph and lighting. */
    const remember = () => {
      if (!live) return
      const q = new URLSearchParams(location.search)
      q.set('scheme', SUB_SCHEMES[scheme].id); q.set('morph', String(Math.round(morph * 100))); q.set('env', underwater ? 'underwater' : 'surface')
      if (auto) q.set('auto', '1'); else q.delete('auto')
      ui.replaceViewUrl(`?${q}`)
    }

    // One panel over the view and one in the sidebar; both show the same state.
    const panels: { root: HTMLElement; sync(): void }[] = []
    /** Removes the overlay's screen-size listener; set when the overlay is built. */
    let releaseFold: (() => void) | undefined
    const sync = () => { for (const p of panels) p.sync() }
    const setScheme = (index: number) => {
      scheme = Math.min(SUB_SCHEMES.length - 1, Math.max(0, Math.round(index) || 0))
      sync(); remember()
    }
    const setMorph = (value: number) => { morph = clamp01(value); target = null; auto = false; sync() }
    /** Runs the morph to submarine (1) or hover (0). */
    const play = (to: number) => {
      target = to; auto = false
      sync()
    }
    const setAuto = (on: boolean) => {
      auto = on
      if (auto) { target = morph >= 1 ? 0 : 1; rest = 0 }
      sync(); remember()
    }
    const setUnderwater = (on: boolean) => {
      underwater = on
      ctx.setUnderwater?.(on)
      sync(); remember()
    }

    const panel = (compact: boolean) => {
      const root = ui.el('div', 'submorph')
      const comparing = SUB_SCHEMES.slice(VENTURI_INDEX)
      const pick = ui.segmented('Venturi mechanisms', comparing.map(s => s.short), scheme - VENTURI_INDEX,
        index => setScheme(index + VENTURI_INDEX))
      const earlier = ui.choice('Reference studies', ['Venturi mechanisms', ...SUB_SCHEMES.slice(0, VENTURI_INDEX).map(s => s.short)],
        scheme < VENTURI_INDEX ? scheme + 1 : 0, index => setScheme(index === 0 ? VENTURI_INDEX : index - 1))
      const tagline = ui.el('div', 'note submorph-tagline')
      // What moves, and how it would handle, in full. Closed over the view, where it would cover the craft.
      const about = ui.el('details', 'submorph-about')
      about.open = !compact
      const name = ui.el('summary'), moves = ui.el('p'), swims = ui.el('p')
      about.append(name, moves, swims)
      const row = ui.el('div', 'submorph-row')
      const hover = ui.button('Hover', () => play(0), 'btn')
      hover.title = 'Play the morph back to hovercraft'
      const sub = ui.button('Sub', () => play(1), 'btn')
      sub.title = 'Play the morph to submarine'
      const loop = ui.button('Auto', () => setAuto(!auto), 'btn')
      loop.title = 'Morph there and back, over and over'
      const out = ui.el('output')
      const range = ui.el('input')
      range.type = 'range'; range.min = '0'; range.max = '100'; range.step = '1'
      range.setAttribute('aria-label', 'Morph, percent')
      range.oninput = () => setMorph(Number(range.value) / 100)
      range.onchange = remember
      row.append(hover, sub, loop, out, range)
      const water = ui.segmented('Lighting', ['Surface', 'Underwater'], underwater ? 1 : 0, i => setUnderwater(i === 1))
      water.root.classList.add('inline')
      root.append(pick.root, tagline, row, water.root, earlier.root, about)
      // Over the view on a small or short screen the panel starts folded to Hover, Sub and a button
      // that opens the rest, so the craft has the screen (#373); the sidebar keeps every setting. The
      // lab refits the view when the panel's height changes. Desktop never shows the button.
      if (compact) {
        const fold = ui.button('Mechanisms', () => setFolded(!root.classList.contains('is-folded')), 'btn submorph-fold')
        row.append(fold)
        const setFolded = (on: boolean) => {
          root.classList.toggle('is-folded', on)
          fold.setAttribute('aria-expanded', String(!on))
          fold.title = on ? 'Show the mechanisms, lighting and studies' : 'Fold the mechanisms away'
        }
        const small = typeof matchMedia === 'function' ? matchMedia(SMALL_SCREEN) : undefined
        setFolded(!!small?.matches)
        // Named so dispose() can remove it: a switch to another exhibit must not keep this panel alive.
        const onSmallChange = () => { if (live) setFolded(!!small?.matches) }
        small?.addEventListener('change', onSmallChange)
        releaseFold = () => small?.removeEventListener('change', onSmallChange)
      }
      let shown = -1, percent = -1
      const one = {
        root,
        sync() {
          if (shown !== scheme) {
            shown = scheme
            pick.set(scheme - VENTURI_INDEX)
            earlier.set(scheme < VENTURI_INDEX ? scheme + 1 : 0)
            const s = SUB_SCHEMES[scheme]
            tagline.textContent = `${s.name}. ${s.tagline}`
            name.textContent = 'What moves, and how it swims'
            moves.textContent = s.caption
            swims.textContent = `In the water: ${s.physics}`
          }
          const p = Math.round(morph * 100)
          if (p !== percent) { percent = p; range.value = String(p); out.textContent = p === 0 ? 'Hover' : p === 100 ? 'Sub' : `${p}%` }
          const heading = target ?? (morph >= .5 ? 1 : 0)
          hover.setAttribute('aria-pressed', String(heading === 0))
          sub.setAttribute('aria-pressed', String(heading === 1))
          loop.setAttribute('aria-pressed', String(auto))
          water.set(underwater ? 1 : 0)
        },
      }
      one.sync()
      return one
    }
    const overlay = panel(true)
    panels.push(overlay)
    if (auto) target = morph >= 1 ? 0 : 1
    rig.pose(scheme, morph)

    const eye = new THREE.Vector3()
    return {
      object,
      groundY: 0,
      overlay: overlay.root,
      setColors(body, accent) { rig.setColors(body, accent) },
      resetColors() { rig.resetColors() },
      update(dt, state) {
        if (target !== null) {
          if (morph !== target) {
            const step = dt / SECONDS
            morph = target > morph ? Math.min(target, morph + step) : Math.max(target, morph - step)
            for (const p of panels) p.sync()
          } else if (auto) {
            rest += dt
            if (rest >= REST) { rest = 0; target = target ? 0 : 1; for (const p of panels) p.sync() }
          } else { target = null; for (const p of panels) p.sync(); remember() }
        }
        clock += dt
        const f = morph, s = smooth(f), moving = state.animate
        // It rides its cushion as a hovercraft and hangs in the water as a submarine: higher,
        // slower, and free to bank and pitch as the swimming model would let it.
        const bob = moving ? Math.sin(state.time * 1.7) * .035 * (1 - s) + Math.sin(state.time * .6) * .07 * s : 0
        craft.position.y = GAP.hover + (GAP.sub - GAP.hover) * s + bob
        rig.setLights(state.headlights, state.braking)
        rig.setHeight(craft.position.y)
        rig.setHelm(moving ? state.steer : 0)
        rig.pose(scheme, f, clock)
        rig.spin(dt, moving ? Math.max(.35, state.throttle) : .6)
        // The water's light comes and goes over half a second.
        wet += Math.sign((underwater ? 1 : 0) - wet) * Math.min(Math.abs((underwater ? 1 : 0) - wet), dt * 2)
        rig.materials.water.value = wet
        craft.rotation.z = moving ? -state.steer * (12 + 16 * s) * DEG : 0
        craft.rotation.x = moving ? state.throttle * .04 * (1 - s) - state.pitch * .22 * s : 0
        eye.copy(rig.eye).y += craft.position.y
      },
      get cockpit() { return { eye, hide: [rig.glass] } },
      controls: [
        {
          kind: 'custom', id: 'sub.scheme', label: 'Scheme', group: 'Submarine',
          // The sidebar is rebuilt on every selection: the newest panel replaces the last one.
          build() { const p = panel(false); panels.length = 1; panels.push(p); return p.root },
          set(value) { setScheme(Number(value)) },
        },
        { kind: 'custom', id: 'sub.morph', label: 'Morph', group: 'Submarine', set(value) { setMorph(Number(value) / 100) } },
        { kind: 'custom', id: 'sub.sub', label: 'Sub', group: 'Submarine', set(value) { play(value ? 1 : 0) } },
        { kind: 'custom', id: 'sub.auto', label: 'Auto', group: 'Submarine', set(value) { setAuto(Boolean(value)) } },
        { kind: 'custom', id: 'sub.underwater', label: 'Underwater', group: 'Submarine', set(value) { setUnderwater(Boolean(value)) } },
      ],
      dispose() { live = false; releaseFold?.(); releaseFold = undefined; panels.length = 0; ctx.setUnderwater?.(false); rig.dispose() },
    }
  },
}
