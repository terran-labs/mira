/**
 * Buggy headlights study (issue #407): the game's own buggy, with its second lamp pair gone and
 * a choice of housings lofted onto its nose, to choose between before the game's buggy is
 * changed. The work is in buggyLamps/study.ts; this is the lab's side of it.
 *
 *   vehicle-lab.html?vehicle=buggy-headlights&variant=nacelle|slit|twin|nacelle-2&lights=0|1&env=day|dusk|deep&view=nose|front|side|pair&beam=cool|warm
 *
 * For scripted frames: vehicleLab.control('lamps.variant', 0..3), control('lamps.lights', true),
 * control('lamps.env', 0..2), control('lamps.view', 0..3), control('lamps.beam', 0..1).
 */
import * as THREE from 'three/webgpu'
import { BEAM_TINT, type BodySurface, HOUSINGS, NOSE_LAMP, SHACKLE_LAMP, buildHousing, graftSheets, lampMaterials, lampTrianglesNear, stripLamps } from '../buggyLamps/study'
import type { LabExhibit } from '../types'
import * as ui from '../ui'
import { gameVehicles } from './gameVehicles'

const ENVS = [{ id: 'day', name: 'Day' }, { id: 'dusk', name: 'Dusk' }, { id: 'deep', name: 'Deep water, 51 m' }] as const
const VIEWS = [{ id: 'nose', name: 'Nose 3/4' }, { id: 'front', name: 'Front close-up' }, { id: 'side', name: 'Side profile' }, { id: 'pair', name: 'Both lamps' }] as const
const BEAMS = [{ id: 'cool', name: 'Cool' }, { id: 'warm', name: 'Warm' }] as const

export const buggyHeadlights: LabExhibit = {
  section: 'Optical studies',
  id: 'buggy-headlights',
  aliases: ['buggy-lamps'],
  title: 'Buggy headlights',
  family: 'buggy',
  paramGroups: [],
  async designs() {
    return [{
      id: 'lofted', name: 'Buggy: one lofted pair of nose headlights',
      notes: ['The game’s buggy with the lamp pair beside the front shocks removed and a choice of housings lofted onto its nose. Pick a housing over the view, switch the lamps on, and try it at dusk and in deep water.', 'Lab study for issue #407. The game’s buggy is unchanged.'],
    }, {
      id: 'nacelle-2', name: 'Buggy: fender-faired nacelles',
      notes: ['A broader painted shoulder carries both lenses into the fenders.'],
    }]
  },
  async build(info, ctx) {
    // The real thing: the same exhibit that shows the game's buggy builds this one's.
    const base = await gameVehicles.find(e => e.id === 'game-buggy')!.build({ id: 'game', name: 'Buggy', notes: [] }, ctx)
    base.setLod?.(0)
    const car = base.object.children[0] ?? base.object
    car.updateMatrixWorld(true)

    // The body: the near level's one packed mesh. A housing becomes part of it (graftSheets), so
    // it wears the body's own paint in the body's own draw, however the lab repaints the car.
    let bodyMesh: THREE.Mesh | undefined
    car.traverseVisible(o => {
      if (!(o instanceof THREE.Mesh) || o instanceof THREE.InstancedMesh || !o.geometry.getAttribute('surfaceId')) return
      if (!bodyMesh || o.geometry.getAttribute('position').count > bodyMesh.geometry.getAttribute('position').count) bodyMesh = o
    })
    if (!bodyMesh) throw new Error('The buggy has no packed body mesh to work on')
    const solid: THREE.Mesh[] = [bodyMesh]
    // This copy of the buggy is the study's to cut: the game shares geometry between buggies.
    bodyMesh.geometry = bodyMesh.geometry.clone()
    const stripped = stripLamps(car)
    const left = [1, -1].reduce((n, side) => n + lampTrianglesNear(car, new THREE.Vector3(SHACKLE_LAMP.centre.x * side, SHACKLE_LAMP.centre.y, SHACKLE_LAMP.centre.z), SHACKLE_LAMP.reach), 0)

    // The body as a surface to lay a housing on: rays against its solid meshes, in the car's frame.
    const ray = new THREE.Raycaster(), toWorld = car.matrixWorld.clone(), toCar = toWorld.clone().invert()
    const origin = new THREE.Vector3(), direction = new THREE.Vector3()
    const body: BodySurface = {
      cast(from, along, reach) {
        ray.set(origin.copy(from).applyMatrix4(toWorld), direction.copy(along).transformDirection(toWorld))
        ray.far = reach
        const hit = ray.intersectObjects(solid, false)[0]
        return hit ? hit.point.clone().applyMatrix4(toCar) : null
      },
    }

    const m = lampMaterials()
    const cone = new THREE.CylinderGeometry(.5, .04, 3.2, 28, 1, true).translate(0, 1.6, 0)
    const sheets: THREE.BufferGeometry[][] = []
    const beams: THREE.Mesh[] = []
    const sets = HOUSINGS.map(h => {
      const group = new THREE.Group()
      group.name = `headlight-${h.id}`
      let step = 0
      const mine: THREE.BufferGeometry[] = []
      sheets.push(mine)
      for (const side of [1, -1]) {
        const built = buildHousing(h, side, body)
        step = Math.max(step, built.edgeStep)
        const add = (geometry: THREE.BufferGeometry, material: THREE.Material, name: string, shadow: boolean) => {
          const mesh = new THREE.Mesh(geometry, material)
          mesh.name = name; mesh.castShadow = mesh.receiveShadow = shadow
          group.add(mesh)
        }
        mine.push(built.skin)
        add(built.reflector, m.reflector, 'headlight-reflector', false)
        add(built.core, m.core, 'headlight-emitter', false)
        add(built.glass, m.glass, 'headlight-glass', false)
        // One beam a housing side, from the middle of its lamps, a little down the road.
        const from = built.origins.reduce((sum, p) => sum.add(p), new THREE.Vector3()).multiplyScalar(1 / built.origins.length)
        const beam = new THREE.Mesh(cone, m.beam)
        beam.name = 'Headlight beam'; beam.frustumCulled = false
        beam.position.copy(from)
        beam.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(built.aim.x * .25, -.1, -1).normalize())
        // Out of sight until lit, so the lab frames the car and not three metres of light.
        beam.visible = false
        beams.push(beam)
        group.add(beam)
      }
      group.visible = false
      car.add(group)
      return { housing: h, group, edgeStep: step }
    })
    // Every housing's sheet goes into the body's own mesh; one is drawn at a time.
    const showSheet = graftSheets(bodyMesh, car, sheets)
    for (const set of sheets) for (const g of set) g.dispose()
    // Light on the road: two spots that are always there, at zero until the lamps are lit.
    const spots = [1, -1].map(side => {
      const spot = new THREE.SpotLight(0xffffff, 0, 34, .5, .6, 1.3)
      spot.name = 'Headlight beam'
      spot.position.set(NOSE_LAMP.centre.x * side, NOSE_LAMP.centre.y, NOSE_LAMP.centre.z - .1)
      spot.target.position.set(NOSE_LAMP.centre.x * side * 1.3, NOSE_LAMP.centre.y - .9, NOSE_LAMP.centre.z - 7)
      car.add(spot, spot.target)
      return spot
    })

    const query = new URLSearchParams(location.search)
    const pick = (list: readonly { id: string }[], key: string, fallback?: string) => {
      const selected = list.findIndex(item => item.id === query.get(key))
      return selected >= 0 ? selected : Math.max(0, list.findIndex(item => item.id === fallback))
    }
    let variant = pick(HOUSINGS, 'variant', info.id)
    let view = pick(VIEWS, 'view', info.id === 'nacelle-2' ? 'pair' : undefined)
    let env = pick(ENVS, 'env'), beam = pick(BEAMS, 'beam')
    let lights = query.get('lights') === '1'
    let live = true

    const remember = () => {
      if (!live) return
      const q = new URLSearchParams(location.search)
      q.set('variant', HOUSINGS[variant].id); q.set('lights', lights ? '1' : '0'); q.set('env', ENVS[env].id); q.set('view', VIEWS[view].id); q.set('beam', BEAMS[beam].id)
      ui.replaceViewUrl(`?${q}`)
    }
    const panels: { root: HTMLElement; sync(): void }[] = []
    const sync = () => { for (const p of panels) p.sync() }
    const show = () => { sets.forEach((s, i) => { s.group.visible = i === variant }); showSheet(variant) }
    const applyEnv = () => { ctx.setNight?.(env === 1); ctx.setUnderwater?.(env === 2) }
    const applyView = () => {
      // Keep the original right-hand close-up and offer a centered view of the complete pair.
      const lamp = car.localToWorld(NOSE_LAMP.centre.clone())
      if (view === 0) ctx.orbit?.(38, 13)
      else if (view === 2) ctx.orbit?.(90, 5)
      else if (view === 3) {
        const [x, y, z] = NOSE_LAMP.centre
        const eye = car.localToWorld(new THREE.Vector3(0, y + .21, z - (x * 4.1)))
        const target = car.localToWorld(new THREE.Vector3(0, y, z))
        ctx.look?.(eye.toArray(), target.toArray())
      } else ctx.look?.([lamp.x + .55, lamp.y + .22, lamp.z - 1.35], [lamp.x - .12, lamp.y - .02, lamp.z])
    }
    const set = {
      variant(i: number) { variant = Math.min(HOUSINGS.length - 1, Math.max(0, Math.round(i) || 0)); show(); sync(); remember() },
      lights(on: boolean) { lights = on; sync(); remember() },
      env(i: number) { env = Math.min(ENVS.length - 1, Math.max(0, Math.round(i) || 0)); applyEnv(); sync(); remember() },
      view(i: number) { view = Math.min(VIEWS.length - 1, Math.max(0, Math.round(i) || 0)); applyView(); sync(); remember() },
      beam(i: number) { beam = i ? 1 : 0; sync(); remember() },
    }

    const panel = (compact: boolean) => {
      const root = ui.el('div', 'submorph')
      const housing = ui.segmented('Headlight housing', HOUSINGS.map(h => h.short), variant, set.variant)
      const note = ui.el('div', 'note submorph-tagline')
      const lamps = ui.segmented('Lamps', ['Off', 'On'], lights ? 1 : 0, i => set.lights(i === 1))
      const where = ui.segmented('Environment', ENVS.map(e => e.name), env, set.env)
      const camera = ui.segmented('Camera', VIEWS.map(v => v.name), view, set.view)
      const colour = ui.segmented('Beam', BEAMS.map(b => b.name), beam, set.beam)
      for (const s of [lamps, where, camera, colour]) s.root.classList.add('inline')
      const about = ui.el('details', 'submorph-about')
      about.open = !compact
      about.append(ui.el('summary', '', 'What changed on the buggy'), ui.el('p', '', `The lamp pair beside the front shocks is gone (${stripped.removed} faces cut from this copy; ${left} left). Each housing is one sheet laid on the body’s own surface and raised from nothing at its edge, so the paint runs into the lamp without a step. The reflector and glass return light of their own, so a lamp that is off still reads as silver and glass.`))
      root.append(housing.root, note, lamps.root, where.root, camera.root, colour.root, about)
      const one = {
        root,
        sync() {
          housing.set(variant); lamps.set(lights ? 1 : 0); where.set(env); camera.set(view); colour.set(beam)
          note.textContent = `${HOUSINGS[variant].name}. ${HOUSINGS[variant].notes}`
        },
      }
      one.sync()
      return one
    }
    const overlay = panel(true)
    panels.push(overlay)
    show(); applyEnv()
    // The lab frames a new model itself; ask for this study's view once it has.
    requestAnimationFrame(() => { if (live) applyView() })

    let level = lights ? 1 : 0
    return {
      // The near level only: the housings are part of its body.
      object: base.object,
      groundY: base.groundY,
      cockpit: base.cockpit,
      overlay: overlay.root,
      inspectionTarget: NOSE_LAMP.centre.clone(),
      setColors: base.setColors,
      resetColors: base.resetColors,
      update(dt, state) {
        base.update?.(dt, state)
        // The lamps come up and go down over a fifth of a second, as a filament does.
        const want = lights ? 1 : 0
        level += Math.sign(want - level) * Math.min(Math.abs(want - level), dt * 5)
        m.lit.value = level
        m.tint.copy(beam ? BEAM_TINT.warm : BEAM_TINT.cool)
        for (const spot of spots) { spot.intensity = 320 * level; spot.color.copy(m.tint) }
        for (const b of beams) b.visible = level > .01
      },
      controls: [
        { kind: 'custom', id: 'lamps.variant', label: 'Housing', group: 'Headlights', build() { const p = panel(false); panels.length = 1; panels.push(p); return p.root }, set(value) { set.variant(Number(value)) } },
        { kind: 'custom', id: 'lamps.lights', label: 'Lamps', group: 'Headlights', set(value) { set.lights(Boolean(value)) } },
        { kind: 'custom', id: 'lamps.env', label: 'Environment', group: 'Headlights', set(value) { set.env(Number(value)) } },
        { kind: 'custom', id: 'lamps.view', label: 'Camera', group: 'Headlights', set(value) { set.view(Number(value)) } },
        { kind: 'custom', id: 'lamps.beam', label: 'Beam', group: 'Headlights', set(value) { set.beam(Number(value)) } },
      ],
      dispose() {
        live = false; panels.length = 0
        ctx.setNight?.(false); ctx.setUnderwater?.(false)
        for (const s of sets) s.group.traverse(o => { if (o instanceof THREE.Mesh && o.geometry !== cone) o.geometry.dispose() })
        cone.dispose()
        for (const spot of spots) { spot.removeFromParent(); spot.target.removeFromParent(); spot.dispose() }
        m.dispose()
        base.dispose?.()
      },
    }
  },
}
