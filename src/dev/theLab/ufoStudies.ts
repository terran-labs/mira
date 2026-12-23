/**
 * UFO Studies, a section of the Forge (#630).
 *
 * Everything on the page is generated at run time: craft by `src/world/ufo/craft/`, skies,
 * ground and scale references by `ufoStudiesViews.ts`. The page requests no image, audio or
 * model file. Motion, behaviour, tractor beam and sound studies are built on another branch
 * and mount into the reserved cards through `ufoStudiesMounts.ts`; this page builds without
 * them.
 */
import './ufoStudies.css'
import * as THREE from 'three/webgpu'
import { params } from '../../../shared/params'
import {
  CRAFT_FORMS, CRAFT_SCALE_RANGE, CRAFT_TRIANGLE_BUDGET, STYLE_INFO, UFO_PARAM_IDS,
  HullMist, craftChoices, disposeCraftMaterials, generateCraft,
  type Craft, type CraftLod, type CraftStyleId,
} from '../../world/ufo/craft'
import { disposeMistMaterial } from '../../world/ufo/craft/mist'
import { retire } from '../../core/retire'
import { waitForLabRelease } from './lifetime'
import { SPECIMENS, type Specimen, type StudyClassId } from './ufoStudiesBoard'
import { OPAL_FINISHES, OPAL_SHAPES, type OpalShape } from '../../world/ufo/motion/opalVisitSwitch'
import { wireUfoVisitLink } from './ufoStudiesVisit'
import { UFO_LAB_SLOTS, type UfoLabContext, type UfoLabStudy } from './ufoStudiesMounts'
import { hullAngle, observatoryScenery } from './ufoStudiesObservatory'
import { UfoViews, formatMetres, heightBar, leviathanSilhouette, type View } from './ufoStudiesViews'

const CLASS_LABEL: Record<StudyClassId, string> = {
  orb: 'Orbs and lights', saucer: 'Saucer', lens: 'Lens', pyramid: 'Pyramid', monolith: 'Monolith shell', capsule: 'Capsule',
  triangle: 'Triangle', cigar: 'Cigar', jellyfish: 'Jellyfish', cloudship: 'Cloud ship', corona: 'Corona',
}
/**
 * The studies offer three shapes now (#630). The owner, 16 December 2026: "The black triangle, the
 * pyramid and the boomerang are all super fun shapes. Throw out the rest for now." The other
 * classes, forms and finishes stay in the generator and the board's records, so earlier links still
 * build; a link naming one opens on the triangle instead.
 */
const STUDY_CLASSES: StudyClassId[] = ['triangle', 'pyramid']
const STUDY_FORMS: Partial<Record<StudyClassId, readonly string[]>> = { triangle: ['black-triangle', 'boomerang'], pyramid: ['square'] }
const INITIAL_CLASS: StudyClassId = 'triangle'
/** The board's record for each of the three shapes, kept for its sources. */
const SPECIMEN_OF: Record<OpalShape['id'], string> = { triangle: 'black-triangle', pyramid: 'pyramid', boomerang: 'boomerang' }
const FORM_LABEL = (f: string) => f === 'stepped' ? 'Split pyramid' : f.replace(/-/g, ' ').replace(/^./, c => c.toUpperCase())

/** Optional studies from the motion and sound branches. Missing files resolve to nothing. */
const STUDY_MODULES = import.meta.glob<{ studies?: readonly UfoLabStudy[] }>(['../../world/ufo/motion/labStudies.ts', '../../audio/ufo/labStudies.ts'])

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

export async function mountUfoStudies(panel: HTMLElement, query: URLSearchParams, signal: AbortSignal, portal: boolean): Promise<void> {
  const state = document.querySelector<HTMLElement>('#state')!
  const initialHash = location.hash
  const save = (key: string, value: string | undefined) => {
    const url = new URL(location.href)
    if (value === undefined || value === '') url.searchParams.delete(key)
    else url.searchParams.set(key, value)
    history.replaceState(null, '', url)
  }
  // The deleted study can still appear in a previously copied URL.
  query = new URLSearchParams(query)
  for (const key of ['u.class', 'u.craft', 'u.bcraft']) {
    if (query.get(key) !== 'cube-sphere') continue
    query.delete(key)
    save(key, undefined)
    if (key === 'u.class' && query.get('u.form') === 'cube-sphere') {
      query.delete('u.form')
      save('u.form', undefined)
    }
  }
  panel.innerHTML = PAGE
  const $ = <T extends HTMLElement>(sel: string) => panel.querySelector<T>(sel)!

  const mistDetails = $<HTMLDetailsElement>('.ufo-mist-settings')
  const mistTitle = $<HTMLElement>('#ufo-mist-title')
  const mistHash = '#ufo-mist-title'
  function openLinkedMist() {
    if (location.hash !== mistHash) return
    mistDetails.open = true
    mistTitle.scrollIntoView({ block: 'start' })
  }
  openLinkedMist()
  $<HTMLAnchorElement>('.ufo-toc a[href="#ufo-mist-title"]').addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    // This is an in-page anchor. The Forge shell handles section navigation at document level.
    event.stopPropagation()
    mistDetails.open = true
  }, { signal })
  window.addEventListener('hashchange', openLinkedMist, { signal })

  // Settings from the address bar first, so specimens are built with them.
  for (const id of UFO_PARAM_IDS) {
    const raw = query.get('p.' + id)
    if (raw !== null && raw.trim() && Number.isFinite(Number(raw))) params.set(id, Number(raw))
  }

  state.textContent = 'Preparing craft…'
  const gpuTiming = query.get('u.gpu') === '1'
  const views = new UfoViews(query.has('webgl'), signal, gpuTiming)
  // Released in reverse order of creation when the page closes: the studies, then craft and
  // their materials, and the renderer they were drawn with last.
  const releases: (() => void)[] = []
  signal.addEventListener('abort', () => {
    for (const release of releases.splice(0).reverse()) { try { release() } catch (e) { console.error(e) } }
    waitForLabRelease(signal, views.dispose())
  }, { once: true })
  await views.ready
  if (signal.aborted) return
  panel.dataset.backend = views.renderer.backend.constructor.name

  const scenery = observatoryScenery()
  releases.push(scenery.dispose)

  const crafts = new Set<Craft>()
  releases.push(() => {
    for (const c of crafts) c.dispose()
    crafts.clear()
    disposeCraftMaterials()
    disposeMistMaterial()
  })
  const make = (o: Parameters<typeof generateCraft>[0]) => { const c = generateCraft(o); crafts.add(c); return c }
  const drop = (c: Craft | undefined) => {
    if (!c) return
    const dropped: THREE.Object3D[] = []
    c.object.traverse(o => { dropped.push(o) })
    c.object.removeFromParent()
    c.dispose()
    retire(...dropped)
    crafts.delete(c)
  }

  /** Place a craft in a view: hovering with its lowest point at `clearance` above the ground. */
  function seat(c: Craft, clearance: number) {
    c.object.position.set(0, clearance - c.anchors.hullEnvelope.bottomY, 0)
  }

  /** A slowly turning camera, or one the reader drags, aimed at a craft. */
  function orbit(view: { camera: THREE.PerspectiveCamera }, canvas: HTMLCanvasElement, opts: { yaw?: number; pitch?: number; drag?: boolean }) {
    const o = { yaw: opts.yaw ?? -0.6, pitch: opts.pitch ?? 0.14, zoom: 1, radius: 10, target: new THREE.Vector3() }
    const direction = new THREE.Vector3()
    const right = new THREE.Vector3()
    const up = new THREE.Vector3()
    const corner = new THREE.Vector3()
    const bounds: THREE.Vector3[] = []
    let framingMargin = 1.2
    let onManualView: (() => void) | undefined
    if (opts.drag) {
      let drag: { x: number; y: number; id: number } | undefined
      canvas.addEventListener('pointerdown', e => {
        if (drag || e.button !== 0) return
        drag = { x: e.clientX, y: e.clientY, id: e.pointerId }
        canvas.setPointerCapture(e.pointerId)
      }, { signal })
      canvas.addEventListener('pointermove', e => {
        if (drag?.id !== e.pointerId) return
        onManualView?.()
        o.yaw -= (e.clientX - drag.x) * 0.012
        o.pitch = THREE.MathUtils.clamp(o.pitch + (e.clientY - drag.y) * 0.008, -1.35, 1.35)
        drag = { x: e.clientX, y: e.clientY, id: e.pointerId }
      }, { signal })
      canvas.addEventListener('lostpointercapture', () => { drag = undefined }, { signal })
      // Leave ordinary wheel scrolling available across the full-bleed canvas.
      const zoom = (e: WheelEvent) => {
        if (!e.altKey) return
        e.preventDefault()
        onManualView?.()
        o.zoom = THREE.MathUtils.clamp(o.zoom * Math.exp(e.deltaY * 0.001), 0.45, 2)
      }
      canvas.addEventListener('wheel', zoom, { passive: false, signal })
    }
    const step = () => {
      const cam = view.camera
      const cos = Math.cos(o.pitch)
      direction.set(cos * Math.sin(o.yaw), Math.sin(o.pitch), cos * Math.cos(o.yaw))
      const vertical = Math.tan(THREE.MathUtils.degToRad(cam.fov / 2))
      const horizontal = vertical * cam.aspect
      let distance: number
      if (bounds.length) {
        right.set(Math.cos(o.yaw), 0, -Math.sin(o.yaw))
        up.crossVectors(direction, right)
        distance = 0
        for (const point of bounds) {
          corner.copy(point).sub(o.target)
          const screen = Math.max(Math.abs(corner.dot(right)) / horizontal, Math.abs(corner.dot(up)) / vertical)
          distance = Math.max(distance, corner.dot(direction) + screen * framingMargin)
        }
      } else {
        const half = Math.atan(Math.min(vertical, horizontal))
        distance = o.radius / Math.sin(half) * 1.08
      }
      const d = Math.max(o.radius * 0.5, distance * o.zoom)
      cam.position.copy(o.target).addScaledVector(direction, d)
      cam.near = Math.max(0.01, d * 0.01)
      cam.far = d * 900
      cam.lookAt(o.target)
      cam.updateProjectionMatrix()
    }
    function frame(craft: Craft, mist = false, scaleMarker?: { x: number; height: number }) {
      const env = craft.anchors.hullEnvelope
      const R = Math.max(0.5, env.boundingRadius)
      const H = env.topY - env.bottomY
      o.radius = R
      framingMargin = craft.form === 'black-triangle' ? 1.13 : 1.2
      o.target.set(0, craft.object.position.y + (env.topY + env.bottomY) * 0.5 - (mist ? H * 0.24 : 0), 0)
      bounds.length = 0
      // The full radius also covers tendrils and halos outside the solid envelope.
      if (!env.sections.length || H <= R * 0.035 || craft.classId === 'jellyfish' || craft.classId === 'lens') {
        o.target.copy(craft.object.position)
        return
      }
      const spread = mist ? Math.min(R * 0.15, H * 0.36) : R * 0.06
      const rx = Math.max(...env.sections.map(s => s.rx), R * 0.07) + spread
      const rz = Math.max(...env.sections.map(s => s.rz), R * 0.07) + spread
      const bottom = craft.object.position.y + env.bottomY - (mist ? H * 0.84 : R * 0.08)
      const top = craft.object.position.y + env.topY + R * 0.08
      for (const x of [-rx, rx]) for (const z of [-rz, rz]) for (const y of [bottom, top]) {
        bounds.push(new THREE.Vector3(x, y, z))
      }
      if (scaleMarker) {
        bounds.push(new THREE.Vector3(scaleMarker.x, 0, 0), new THREE.Vector3(scaleMarker.x, scaleMarker.height, 0))
      }
    }
    function presets(container: HTMLElement, profile: () => { yaw: number; pitch: number }) {
      const buttons = [...container.querySelectorAll<HTMLButtonElement>('button')]
      const select = (mode: string) => {
        for (const button of buttons) button.setAttribute('aria-pressed', String(button.dataset.view === mode))
      }
      const aim = (mode: string) => {
        const angle = profile()
        o.yaw = angle.yaw
        const undersidePitch = angle.pitch < -0.67 ? angle.pitch - 0.22 : -0.67
        o.pitch = mode === 'underside' ? undersidePitch : angle.pitch
        o.zoom = mode === 'close' ? 0.68 : 1
        select(mode)
      }
      for (const button of buttons) button.addEventListener('click', () => aim(button.dataset.view!), { signal })
      onManualView = () => select('')
      return aim
    }
    return { o, step, frame, presets }
  }

  // --------------------------------------------------------------------------------------
  // Inspiration board.
  const board = $<HTMLElement>('.ufo-board')
  const boardCraft = new Map<string, Craft>()
  const studySpecimens: (Specimen & { shape: OpalShape })[] = OPAL_SHAPES.map(shape => {
    const record = SPECIMENS.find(x => x.id === SPECIMEN_OF[shape.id])!
    return { ...record, id: shape.id, name: shape.label, classId: shape.classId as StudyClassId, form: shape.form, seed: shape.seed, style: shape.finish, shape }
  })
  for (const s of studySpecimens) {
    const card = document.createElement('article')
    card.className = 'ufo-card'
    card.dataset.basis = s.basis
    card.id = `ufo-specimen-${s.id}`
    card.innerHTML = `<div class="ufo-tile"><canvas aria-label="${esc(s.name)}, drawn by the generator"></canvas></div>
      <div class="ufo-card-body"><div class="ufo-card-meta"><span class="ufo-basis">${s.basis}</span><button type="button" class="ufo-open" title="Open in the workbench">Workbench</button></div>
      <h4>${esc(s.name)}</h4><p>${esc(s.line)}</p>
      <div class="ufo-finishes" role="radiogroup" aria-label="${esc(s.name)} finish">${OPAL_FINISHES.map(f => `<button type="button" role="radio" data-finish="${f}" aria-checked="${f === s.style}">${esc(STYLE_INFO[f].label)}</button>`).join('')}</div>
      <a class="ufo-visit" href="#">See on a world</a>
      <p class="ufo-sources">${s.sources.length ? s.sources.map(x => `<a href="${esc(x.href)}" target="_blank" rel="noopener noreferrer">${esc(x.label)}</a>`).join(' · ') : ''}</p></div>`
    board.append(card)
    let finish: CraftStyleId = s.style
    for (const b of card.querySelectorAll<HTMLButtonElement>('.ufo-finishes button')) {
      b.addEventListener('click', () => {
        finish = b.dataset.finish as CraftStyleId
        for (const o of card.querySelectorAll<HTMLButtonElement>('.ufo-finishes button')) o.setAttribute('aria-checked', String(o === b))
        // A finish swaps the material pair only; the geometry stays.
        boardCraft.get(s.id)?.setStyle(finish)
      }, { signal })
    }
    wireUfoVisitLink(card.querySelector<HTMLAnchorElement>('.ufo-visit')!, () => ({ shape: s.shape.id, finish }), portal, signal)
    card.querySelector('.ufo-open')!.addEventListener('click', () => {
      bench.classId = s.classId; bench.form = s.form; bench.seed = s.seed; bench.style = finish; bench.scale = 0
      syncBench()
      void rebuild()
      $('#ufo-workbench').scrollIntoView({ block: 'start' })
    }, { signal })
  }

  async function mountSpecimen(s: Specimen, canvas: HTMLCanvasElement) {
    const { scene, floor, fit } = scenery.makeScene(views)
    const camera = new THREE.PerspectiveCamera(30, 1.6, 0.1, 1000)
    const craft = make({ classId: s.classId, form: s.form, seed: s.seed, style: s.style, lod: 0 })
    boardCraft.set(s.id, craft)
    const R = craft.anchors.hullEnvelope.boundingRadius
    fit(R)
    seat(craft, R * 0.55)
    floor.position.y = -R * 1.8
    const cam = orbit({ camera }, canvas, { ...hullAngle(s.classId, s.form) })
    cam.frame(craft)
    const view = views.add(canvas, scene, camera, false, dt => { craft.update(dt); cam.step() })
    cam.step()
    await views.prepare(craft.object, view)
    scene.add(craft.object)
  }

  // --------------------------------------------------------------------------------------
  // Generator workbench.
  const requestedClass = query.get('u.class') as StudyClassId
  const bench = {
    classId: STUDY_CLASSES.includes(requestedClass) ? requestedClass : INITIAL_CLASS,
    form: query.get('u.form') ?? '',
    // `u.wseed`: the arrivals study owns `u.seed`.
    seed: Number.isFinite(Number(query.get('u.wseed'))) && query.get('u.wseed') ? Math.trunc(Number(query.get('u.wseed'))) : 17,
    scale: Math.max(0, Number(query.get('u.scale')) || 0),
    style: (OPAL_FINISHES as readonly string[]).includes(query.get('u.style') ?? '') ? query.get('u.style') as CraftStyleId : 'opal-pearl-shell' as CraftStyleId,
    lod: (['0', '1', '2'].includes(query.get('u.lod') ?? '') ? Number(query.get('u.lod')) : 0) as CraftLod,
  }
  const classBox = $<HTMLElement>('.ufo-classes')
  for (const id of STUDY_CLASSES) {
    const b = document.createElement('button')
    b.type = 'button'
    b.dataset.class = id
    b.textContent = CLASS_LABEL[id]
    b.addEventListener('click', () => { bench.classId = id; bench.form = ''; bench.scale = 0; syncBench(); void rebuild() }, { signal })
    classBox.append(b)
  }
  const formSelect = $<HTMLSelectElement>('#ufo-form')
  const seedInput = $<HTMLInputElement>('#ufo-seed')
  const scaleInput = $<HTMLInputElement>('#ufo-scale')
  const scaleOut = $<HTMLOutputElement>('#ufo-scale-out')
  const naturalInput = $<HTMLInputElement>('#ufo-natural')
  const styleSelect = $<HTMLSelectElement>('#ufo-style')
  const lodSelect = $<HTMLSelectElement>('#ufo-lod')
  for (const id of OPAL_FINISHES) styleSelect.add(new Option(STYLE_INFO[id].label, id))
  for (const [v, l] of [['0', 'Close (level 0)'], ['1', 'Middle (level 1)'], ['2', 'Far (level 2)']]) lodSelect.add(new Option(l, v))

  function syncBench() {
    for (const b of classBox.querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-pressed', String(b.dataset.class === bench.classId))
    const forms = STUDY_FORMS[bench.classId] ?? CRAFT_FORMS[bench.classId]
    formSelect.replaceChildren(...forms.map(f => new Option(f === 'black-triangle' ? 'Triangle' : FORM_LABEL(f), f)))
    if (!forms.includes(bench.form)) bench.form = forms[0]
    formSelect.value = bench.form
    seedInput.value = String(bench.seed)
    const [lo, hi] = [Math.min(CRAFT_SCALE_RANGE[bench.classId][0], 1), Math.max(CRAFT_SCALE_RANGE[bench.classId][1], 1200)]
    scaleInput.min = String(Math.log10(lo)); scaleInput.max = String(Math.log10(hi)); scaleInput.step = '0.01'
    const shown = bench.scale || craftChoices({ ...bench, form: bench.form || undefined, scale: undefined }).scale
    scaleInput.value = String(Math.log10(shown))
    scaleOut.value = formatMetres(shown)
    naturalInput.checked = !bench.scale
    styleSelect.value = bench.style
    lodSelect.value = String(bench.lod)
    save('u.class', bench.classId); save('u.form', bench.form); save('u.wseed', String(bench.seed))
    save('u.scale', bench.scale ? bench.scale.toPrecision(4) : undefined); save('u.style', bench.style); save('u.lod', String(bench.lod))
  }

  const benchCanvas = $<HTMLCanvasElement>('#ufo-bench-canvas')
  const benchScene = scenery.makeScene(views)
  const benchCamera = new THREE.PerspectiveCamera(34, 1.6, 0.1, 1000)
  const benchCam = orbit({ camera: benchCamera }, benchCanvas, { ...hullAngle(bench.classId, bench.form), drag: true })
  let benchCraft: Craft | undefined
  let benchShot = ''
  const aimBench = benchCam.presets($('.ufo-bench-views'), () => hullAngle(bench.classId, benchCraft?.form))
  const benchExtras = new THREE.Group()
  benchScene.scene.add(benchExtras)
  let gpuMs = 0
  const benchView = views.add(benchCanvas, benchScene.scene, benchCamera, true, dt => {
    benchCraft?.update(dt)
    benchCam.step()
  })
  let version = 0
  async function rebuild(refreshStyles = true) {
    const v = ++version
    const next = make({ classId: bench.classId, form: bench.form || undefined, seed: bench.seed, scale: bench.scale || undefined, style: bench.style, lod: bench.lod })
    const env = next.anchors.hullEnvelope
    const hover = Math.max(next.scale * 0.35, 3)
    seat(next, hover)
    // The scale reference stands beside the craft: a bar as tall as the craft is long, and
    // a Leviathan at its foot.
    const extras = new THREE.Group()
    const bar = heightBar(next.scale)
    const side = Math.max(...env.sections.map(s => s.rx), env.boundingRadius * 0.5) * 1.25 + next.scale * 0.05
    bar.position.set(-side, 0, 0)
    const lev = leviathanSilhouette()
    lev.position.set(-side + 4.5, 0, 3)
    lev.rotation.y = 0.5
    extras.add(bar, lev)
    await views.prepare(next.object, benchView)
    await views.prepare(extras, benchView)
    if (v !== version || signal.aborted) { drop(next); disposeGroup(extras); return }
    drop(benchCraft)
    const oldExtras = benchExtras.children.slice()
    benchExtras.clear()
    for (const child of oldExtras) {
      disposeGroup(child)
      retire(child)
    }
    benchExtras.add(...extras.children)
    benchCraft = next
    benchScene.scene.add(next.object)
    const R = Math.max(0.5, env.boundingRadius)
    benchScene.fit(R)
    benchCam.frame(next, false, { x: -side, height: next.scale })
    const shot = next.form === 'black-triangle' ? next.form : bench.classId
    if (benchShot !== shot) {
      benchShot = shot
      aimBench('profile')
    }
    $('#ufo-bench-title').textContent = next.variant
    $('#ufo-bench-eyebrow').textContent = `${CLASS_LABEL[bench.classId]} · seed ${next.seed}`
    $('#ufo-scale-note').textContent = `${formatMetres(next.scale)} hull · 6.3 m Leviathan at the scale marker`
    $('#ufo-readout').textContent = [
      `Form: ${FORM_LABEL(next.form)}`,
      `Triangles: ${next.triangles.toLocaleString()} of ${CRAFT_TRIANGLE_BUDGET[next.lod].toLocaleString()} at level ${next.lod}`,
      `Lights: ${next.anchors.lights.length}`,
      `Hull height: ${formatMetres(env.topY - env.bottomY)}`,
    ].join('\n')
    syncBench()
    if (refreshStyles) scheduleStyles()
    if (mist.useBench && mist.craft) void rebuildMist(mist.craft.classId !== bench.classId).catch(showStudyError)
  }

  formSelect.addEventListener('change', () => { bench.form = formSelect.value; void rebuild() }, { signal })
  seedInput.addEventListener('change', () => { bench.seed = Math.trunc(seedInput.valueAsNumber) || 0; void rebuild() }, { signal })
  $('#ufo-another').addEventListener('click', () => { bench.seed = Math.floor(Math.random() * 99999); void rebuild() }, { signal })
  scaleInput.addEventListener('input', () => {
    const exp = scaleInput.valueAsNumber
    if (Number.isFinite(exp)) scaleOut.value = formatMetres(10 ** exp)
  }, { signal })
  scaleInput.addEventListener('change', () => {
    const exp = scaleInput.valueAsNumber
    if (!Number.isFinite(exp)) return
    bench.scale = 10 ** exp
    void rebuild()
  }, { signal })
  naturalInput.addEventListener('change', () => { if (naturalInput.checked) { bench.scale = 0; void rebuild() } }, { signal })
  styleSelect.addEventListener('change', () => {
    bench.style = styleSelect.value as CraftStyleId
    const craft = benchCraft
    if (!craft) { syncBench(); return }
    // Hold the bench's last frame while the new style's pipelines are built, then show it.
    benchView.paused = true
    craft.setStyle(bench.style)
    void views.prepare(craft.object, benchView).then(() => {
      if (!signal.aborted && mist.useBench && mist.craft) return rebuildMist(false)
    }).catch(showStudyError).finally(() => {
      if (signal.aborted) return
      benchView.paused = false
      syncBench()
    })
  }, { signal })
  lodSelect.addEventListener('change', () => { bench.lod = Number(lodSelect.value) as CraftLod; void rebuild() }, { signal })

  // --------------------------------------------------------------------------------------
  // Art style studies: the workbench craft in every style.
  const styleGrid = $<HTMLElement>('.ufo-styles')
  const styleSlots = OPAL_FINISHES.map(id => {
    const fig = document.createElement('figure')
    fig.className = 'ufo-style'
    fig.innerHTML = `<div class="ufo-tile"><canvas aria-label="${esc(STYLE_INFO[id].label)}"></canvas></div><figcaption><strong>${esc(STYLE_INFO[id].label)}</strong><span>${esc(STYLE_INFO[id].summary)}</span></figcaption>`
    styleGrid.append(fig)
    const canvas = fig.querySelector('canvas')!
    const s = scenery.makeScene(views)
    const camera = new THREE.PerspectiveCamera(30, 1.4, 0.1, 1000)
    const cam = orbit({ camera }, canvas, { ...hullAngle(bench.classId) })
    const slot = { id, canvas, s, camera, cam, craft: undefined as Craft | undefined, view: undefined as View | undefined }
    slot.view = views.add(canvas, s.scene, camera, false, dt => { slot.craft?.update(dt); cam.step() })
    return slot
  })
  let styleTimer = 0
  let styleVersion = 0
  function scheduleStyles() {
    clearTimeout(styleTimer)
    styleVersion++
    styleTimer = window.setTimeout(() => void rebuildStyles().catch(showStudyError), 250)
  }
  async function rebuildStyles() {
    const v = ++styleVersion
    const { classId, form, seed, scale } = bench
    for (const slot of styleSlots) {
      const next = make({ classId, form: form || undefined, seed, scale: scale || undefined, style: slot.id, lod: 0 })
      const R = next.anchors.hullEnvelope.boundingRadius
      seat(next, R * 0.45)
      await views.prepare(next.object, slot.view!)
      if (v !== styleVersion || signal.aborted) { drop(next); return }
      drop(slot.craft)
      slot.craft = next
      slot.s.scene.add(next.object)
      slot.s.fit(R)
      slot.s.floor.position.y = -R * 1.8
      slot.cam.frame(next)
      Object.assign(slot.cam.o, hullAngle(classId, next.form))
    }
  }
  signal.addEventListener('abort', () => clearTimeout(styleTimer), { once: true })

  // --------------------------------------------------------------------------------------
  // Hull mist study.
  const MIST_CHOICES: { id: string; label: string; classId: StudyClassId; form: string; seed: number; style: CraftStyleId; scale?: number }[] = [
    ...OPAL_SHAPES.map(shape => ({ id: shape.id, label: shape.label, classId: shape.classId as StudyClassId, form: shape.form, seed: shape.seed, style: shape.finish, scale: 60 })),
    { id: 'bench', label: 'The workbench craft', classId: 'triangle', form: 'black-triangle', seed: 0, style: 'opal-pearl-shell' },
  ]
  const mistSelect = $<HTMLSelectElement>('#ufo-mist-craft')
  for (const c of MIST_CHOICES) mistSelect.add(new Option(c.label, c.id))
  mistSelect.value = MIST_CHOICES.some(c => c.id === query.get('u.mist')) ? query.get('u.mist')! : 'triangle'
  const mistCanvas = $<HTMLCanvasElement>('#ufo-mist-canvas')
  const mistScene = scenery.makeScene(views)
  const mistCamera = new THREE.PerspectiveCamera(34, 1.6, 0.1, 1000)
  const mist = { craft: undefined as Craft | undefined, haze: undefined as HullMist | undefined, useBench: false, version: 0 }
  const mistCam = orbit({ camera: mistCamera }, mistCanvas, { yaw: -0.57, pitch: 0.15, drag: true })
  const aimMist = mistCam.presets($('.ufo-hero-views'), () => hullAngle(mist.craft?.classId ?? 'monolith', mist.craft?.form))
  const mistView = views.add(mistCanvas, mistScene.scene, mistCamera, !gpuTiming, dt => {
    mist.craft?.update(dt)
    mist.haze?.update(dt)
    mistCam.step()
  })
  mistView.paused = true
  const mistDepth = gpuTiming ? undefined : views.enableOpaqueDepth(mistView)
  releases.push(() => {
    const oldExtras = benchExtras.children.slice()
    benchExtras.clear()
    for (const child of oldExtras) {
      disposeGroup(child)
      retire(child)
    }
    mist.haze?.dispose()
  })
  async function rebuildMist(resetView = true) {
    const v = ++mist.version
    const choice = MIST_CHOICES.find(c => c.id === mistSelect.value)!
    mist.useBench = choice.id === 'bench'
    const o = mist.useBench
      ? { classId: bench.classId, form: bench.form || undefined, seed: bench.seed, scale: bench.scale || undefined, style: bench.style, lod: 0 as CraftLod }
      : { classId: choice.classId, form: choice.form, seed: choice.seed, style: choice.style, lod: 0 as CraftLod, scale: choice.scale ?? 900 }
    const next = make(o)
    const env = next.anchors.hullEnvelope
    const H = env.topY - env.bottomY
    const R = Math.max(0.5, env.boundingRadius)
    seat(next, Math.max(H * 1.3, R * 1.25))
    const haze = !gpuTiming && H > 0 && env.crest.length ? new HullMist(env, next.seed, mistDepth) : undefined
    if (haze) next.object.add(haze.mesh)
    try {
      await views.prepare(next.object, mistView)
    } catch (error) {
      if (haze) { haze.dispose(); retire(haze.mesh) }
      drop(next)
      throw error
    }
    if (v !== mist.version || signal.aborted) { if (haze) { haze.dispose(); retire(haze.mesh) } drop(next); return }
    if (mist.haze) { mist.haze.dispose(); retire(mist.haze.mesh) }
    drop(mist.craft)
    mist.craft = next
    mist.haze = haze
    mistScene.scene.add(next.object)
    mistScene.fit(R)
    HullMist.setSun(mistScene.key.position)
    mistCam.frame(next, Boolean(haze))
    if (resetView) aimMist('profile')
    mistView.paused = false
    $('#ufo-observed-name').textContent = mist.useBench ? next.variant : choice.label
    $('#ufo-observed-span').textContent = formatMetres(next.scale)
    save('u.mist', choice.id)
  }
  mistSelect.addEventListener('change', () => void rebuildMist().catch(showStudyError), { signal })

  function showStudyError(error: unknown) {
    if (signal.aborted) return
    state.textContent = 'A study could not open. ' + String(error)
    console.error(error)
  }

  // --------------------------------------------------------------------------------------
  // Parameters: every UFO setting from the registry, saved in the address bar like the lab's.
  const paramBox = $<HTMLElement>('.ufo-params')
  for (const id of UFO_PARAM_IDS) {
    const p = params.get(id)!
    const label = document.createElement('label')
    label.className = 'dial'
    label.textContent = p.def.label
    const out = document.createElement('output')
    out.value = String(p.value)
    const input = document.createElement('input')
    input.type = 'range'
    input.min = String(p.def.min); input.max = String(p.def.max); input.step = String(p.def.step ?? 'any')
    input.value = String(p.value)
    input.addEventListener('input', () => {
      const value = input.valueAsNumber
      if (!Number.isFinite(value)) return
      params.set(id, value)
      out.value = String(p.value)
      save('p.' + id, String(p.value))
    }, { signal })
    label.append(out, input)
    // The mist sliders also sit beside the mist study.
    ;(id.startsWith('ufo.mist') ? $<HTMLElement>('.ufo-mist-dials') : paramBox).append(label)
  }

  // --------------------------------------------------------------------------------------
  // Reserved mounts for the motion and sound studies.
  const mountBox = $<HTMLElement>('.ufo-mounts')
  const bodies = new Map<string, HTMLElement>()
  for (const s of UFO_LAB_SLOTS) {
    const card = document.createElement('article')
    card.className = 'ufo-mount'
    card.dataset.slot = s.slot
    card.hidden = true
    card.innerHTML = `<h4>${esc(s.title)}</h4><div class="ufo-mount-body"></div>`
    mountBox.append(card)
    bodies.set(s.slot, card.querySelector<HTMLElement>('.ufo-mount-body')!)
  }
  const ctx: UfoLabContext = { signal, query, portal, views, save: (k, v) => save('u.' + k, v) }
  const disposers: (() => void)[] = []
  releases.push(() => { for (const d of disposers.splice(0).reverse()) { try { d() } catch (e) { console.error(e) } } })
  void (async () => {
    // The motion studies draw real generated craft, not their stand-ins.
    try { await (await import('./ufoStudiesCraft')).useRealCraftInStudies() } catch (error) { console.error('Real craft for the studies', error) }
    for (const load of Object.values(STUDY_MODULES)) {
      try {
        const mod = await load()
        if (signal.aborted) return
        for (const study of mod.studies ?? []) {
          const body = bodies.get(study.slot)
          if (!body) continue
          body.replaceChildren()
          const card = body.closest<HTMLElement>('.ufo-mount')!
          card.hidden = false
          disposers.push(study.mount(body, ctx))
        }
      } catch (error) {
        console.error('A UFO study could not mount', error)
      }
    }
  })()

  // --------------------------------------------------------------------------------------
  // Display the observatory first. A workbench link or GPU probe starts with its requested craft.
  syncBench()
  try {
    const benchFirst = gpuTiming || initialHash.startsWith('#ufo-workbench')
    if (!benchFirst) {
      state.textContent = 'Preparing the observatory…'
      await rebuildMist()
      if (signal.aborted) return
    }
    await rebuild(false)
    if (signal.aborted) return
    if (benchFirst && !gpuTiming) await rebuildMist()
    if (signal.aborted) return
    state.textContent = 'Preparing the fleet…'
    const canvases = [...board.querySelectorAll<HTMLCanvasElement>('canvas')]
    // The three studies, each into its own card's canvas (#630).
    for (let i = 0; i < studySpecimens.length; i++) {
      await mountSpecimen(studySpecimens[i], canvases[i])
      if (signal.aborted) return
    }
    clearTimeout(styleTimer)
    await rebuildStyles()
    if (signal.aborted) return
    state.textContent = ''
    panel.dataset.ready = 'true'
    if (initialHash !== mistHash && initialHash.startsWith('#ufo-') && initialHash === location.hash) {
      const anchor = document.getElementById(initialHash.slice(1))
      if (anchor && panel.contains(anchor)) anchor.scrollIntoView({ block: 'start' })
    }
  } catch (error) {
    showStudyError(error)
  }

  // Lab diagnostics for the frame cost probe: the workbench alone, with timestamps.
  if (gpuTiming) {
    views.sharedDraws = 0
    mistView.live = false
    const exposed = window as unknown as { __ufoFrame?: () => { cpuMs: number; gpuMs: number; triangles: number; variant: string } }
    exposed.__ufoFrame = () => ({ cpuMs: views.frameMs, gpuMs, triangles: benchCraft?.triangles ?? 0, variant: benchCraft?.variant ?? '' })
    signal.addEventListener('abort', () => { delete exposed.__ufoFrame }, { once: true })
    const r = views.renderer as unknown as { resolveTimestampsAsync?: (t: string) => Promise<number | undefined>; info: { render: { timestamp?: number } } }
    const poll = async () => {
      while (!signal.aborted) {
        await new Promise(res => setTimeout(res, 250))
        if (signal.aborted) break
        try {
          const ms = await r.resolveTimestampsAsync?.('render')
          if (!signal.aborted && typeof ms === 'number') gpuMs = ms
        } catch {
          break
        }
      }
    }
    void poll()
  }
}

function disposeGroup(g: THREE.Object3D) {
  g.traverse(o => {
    if (o instanceof THREE.Mesh) {
      o.geometry.dispose()
      const m = o.material as THREE.Material | THREE.Material[]
      for (const x of Array.isArray(m) ? m : [m]) x.dispose()
    }
  })
}

const VIEW_BUTTONS = `
  <button type="button" data-view="profile" aria-pressed="true">Profile</button>
  <button type="button" data-view="close" aria-pressed="false">Close-up</button>
  <button type="button" data-view="underside" aria-pressed="false">Underside</button>`

const PAGE = `
<div class="ufo">
  <header class="ufo-hero">
    <canvas id="ufo-mist-canvas" aria-label="Live study of a hovering hull. Drag to orbit."></canvas>
    <div class="ufo-hero-head">
      <h2>UFO Studies</h2>
      <nav class="ufo-toc" aria-label="Jump to a study">
        <a href="#ufo-board-title">Studies</a><a href="#ufo-workbench-title">Workbench</a>
        <a href="#ufo-motion-title">Motion &amp; sound</a><a href="#ufo-mist-title">Mist</a>
      </nav>
    </div>
    <div class="ufo-hero-foot">
      <div class="ufo-observed">
        <p id="ufo-observed-name"></p>
        <span id="ufo-observed-span"></span>
      </div>
      <div class="ufo-hero-controls">
        <label for="ufo-mist-craft">Hull<select id="ufo-mist-craft"></select></label>
        <div class="ufo-view-controls ufo-hero-views" role="group" aria-label="Observatory camera">${VIEW_BUTTONS}</div>
      </div>
    </div>
  </header>

  <details class="ufo-research ufo-mist-settings">
    <summary id="ufo-mist-title">Hull mist</summary>
    <div class="bench ufo-dials ufo-mist-dials"></div>
  </details>

  <div class="ufo-gallery">
    <section class="ufo-section" aria-labelledby="ufo-board-title">
      <div class="ufo-section-head">
        <h3 id="ufo-board-title">Three studies</h3>
        <p class="ufo-intro">The triangle, the pyramid and the boomerang in friendly opalescent whites, under the same lights. Choose a finish, then see one fly past you on a real world.</p>
      </div>
      <div class="ufo-board"></div>
      <details class="ufo-research">
        <summary>How to read the sources</summary>
        <p><b>Documented</b> means an official record describes the report. AARO’s 2024 report found no evidence of extraterrestrial craft. <b>Witness report</b> describes what people said they saw. <b>Fiction</b> informs the mood. <b>Mira original</b> marks designs made here.</p>
      </details>
    </section>

    <section class="ufo-section" id="ufo-workbench" aria-labelledby="ufo-workbench-title">
      <div class="ufo-section-head"><h3 id="ufo-workbench-title">Workbench</h3></div>
      <div class="ufo-split">
        <article class="ufo-stage">
          <canvas id="ufo-bench-canvas" aria-label="Generated craft and scale reference. Drag to orbit."></canvas>
          <div class="ufo-stage-caption"><small id="ufo-bench-eyebrow"></small><h4 id="ufo-bench-title"></h4></div>
          <div class="ufo-stage-foot">
            <p id="ufo-scale-note"></p>
            <div class="ufo-view-controls ufo-bench-views" role="group" aria-label="Workbench camera">${VIEW_BUTTONS}</div>
          </div>
        </article>
        <aside class="bench ufo-dials" aria-label="Craft generator">
          <fieldset><legend>Class</legend><div class="ufo-classes" role="group" aria-label="Craft class"></div></fieldset>
          <fieldset><legend>Variation</legend>
            <label>Form<select id="ufo-form"></select></label>
            <div class="seed-row"><label>Seed<input type="number" id="ufo-seed" step="1"></label><button type="button" id="ufo-another">Randomize</button></div>
            <label class="dial">Size<output id="ufo-scale-out"></output><input type="range" id="ufo-scale"></label>
            <label class="check"><input type="checkbox" id="ufo-natural">Size from seed</label>
            <label>Material<select id="ufo-style"></select></label>
            <label>Level of detail<select id="ufo-lod"></select></label>
          </fieldset>
          <details class="ufo-inspector">
            <summary>Hull data</summary>
            <pre class="ufo-readout" id="ufo-readout"></pre>
          </details>
        </aside>
      </div>
    </section>

    <section class="ufo-section" aria-labelledby="ufo-styles-title">
      <div class="ufo-section-head"><h3 id="ufo-styles-title">Material studies</h3><p class="ufo-intro">The workbench hull under the same lights in each opalescent finish.</p></div>
      <div class="ufo-styles"></div>
    </section>

    <section class="ufo-section" aria-labelledby="ufo-motion-title">
      <div class="ufo-section-head"><h3 id="ufo-motion-title">Motion &amp; sound</h3></div>
      <div class="ufo-mounts"></div>
    </section>

    <section class="ufo-section" aria-labelledby="ufo-params-title">
      <details class="ufo-research">
        <summary id="ufo-params-title">Generator settings</summary>
        <div class="bench ufo-dials ufo-params"></div>
      </details>
    </section>

    <section class="ufo-section" aria-labelledby="ufo-notes-title">
      <details class="ufo-research">
        <summary id="ufo-notes-title">Implementation notes</summary>
        <p>Each craft has a class, form, seed, size and material. The seed repeats its proportions and lights. Separate close, middle and far meshes have budgets of 32,000, 4,000 and 800 triangles. Halos and mist use instanced draws.</p>
        <p>The motion studies cover arrivals, distance haze, low hover and the tractor beam. The world integration proposal uses the world seed to choose visitors so people in a shared room meet the same craft.</p>
      </details>
    </section>
  </div>
</div>`
