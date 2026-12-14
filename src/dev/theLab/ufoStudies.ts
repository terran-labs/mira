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
  CRAFT_CLASS_IDS, CRAFT_FORMS, CRAFT_SCALE_RANGE, CRAFT_STYLE_IDS, CRAFT_TRIANGLE_BUDGET, STYLE_INFO, UFO_PARAM_IDS,
  HullMist, craftChoices, disposeCraftMaterials, generateCraft,
  type Craft, type CraftClassId, type CraftLod, type CraftStyleId,
} from '../../world/ufo/craft'
import { disposeMistMaterial } from '../../world/ufo/craft/mist'
import { waitForLabRelease } from './lifetime'
import { SPECIMENS, type Specimen } from './ufoStudiesBoard'
import { UFO_LAB_SLOTS, type UfoLabContext, type UfoLabStudy } from './ufoStudiesMounts'
import { UfoViews, formatMetres, heightBar, leviathanSilhouette, type View } from './ufoStudiesViews'

const CLASS_LABEL: Record<CraftClassId, string> = {
  orb: 'Orbs and lights', saucer: 'Saucer', lens: 'Lens', pyramid: 'Pyramid', monolith: 'Monolith shell', capsule: 'Capsule',
  triangle: 'Triangle', cigar: 'Cigar', jellyfish: 'Jellyfish', 'cube-sphere': 'Cube in sphere', cloudship: 'Cloud ship', corona: 'Corona',
}
const FORM_LABEL = (f: string) => f.replace(/-/g, ' ').replace(/^./, c => c.toUpperCase())

/** Optional studies from the motion and sound branches. Missing files resolve to nothing. */
const STUDY_MODULES = import.meta.glob<{ studies?: readonly UfoLabStudy[] }>(['../../world/ufo/motion/labStudies.ts', '../../audio/ufo/labStudies.ts'])

const esc = (s: string) => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

export async function mountUfoStudies(panel: HTMLElement, query: URLSearchParams, signal: AbortSignal, portal: boolean): Promise<void> {
  const state = document.querySelector<HTMLElement>('#state')!
  const save = (key: string, value: string | undefined) => {
    const url = new URL(location.href)
    if (value === undefined || value === '') url.searchParams.delete(key)
    else url.searchParams.set(key, value)
    history.replaceState(null, '', url)
  }
  panel.innerHTML = PAGE
  const $ = <T extends HTMLElement>(sel: string) => panel.querySelector<T>(sel)!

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

  const crafts = new Set<Craft>()
  releases.push(() => {
    for (const c of crafts) c.dispose()
    crafts.clear()
    disposeCraftMaterials()
    disposeMistMaterial()
  })
  const make = (o: Parameters<typeof generateCraft>[0]) => { const c = generateCraft(o); crafts.add(c); return c }
  const drop = (c: Craft | undefined) => { if (c) { c.dispose(); crafts.delete(c) } }

  /** Place a craft in a view: hovering with its lowest point at `clearance` above the ground. */
  function seat(c: Craft, clearance: number) {
    c.object.position.set(0, clearance - c.anchors.hullEnvelope.bottomY, 0)
  }

  /** A slowly turning camera, or one the reader drags, aimed at a craft. */
  function orbit(view: { camera: THREE.PerspectiveCamera }, canvas: HTMLCanvasElement, opts: { yaw?: number; pitch?: number; spin?: number; drag?: boolean }) {
    const o = { yaw: opts.yaw ?? -0.6, pitch: opts.pitch ?? 0.14, zoom: 1, radius: 10, target: new THREE.Vector3(), spin: opts.spin ?? 0.08 }
    if (opts.drag) {
      let drag: { x: number; y: number; id: number } | undefined
      canvas.addEventListener('pointerdown', e => { drag = { x: e.clientX, y: e.clientY, id: e.pointerId }; canvas.setPointerCapture(e.pointerId); o.spin = 0 }, { signal })
      canvas.addEventListener('pointermove', e => {
        if (drag?.id !== e.pointerId) return
        o.yaw -= (e.clientX - drag.x) * 0.012
        o.pitch = THREE.MathUtils.clamp(o.pitch + (e.clientY - drag.y) * 0.008, -0.25, 1.35)
        drag = { x: e.clientX, y: e.clientY, id: e.pointerId }
      }, { signal })
      canvas.addEventListener('lostpointercapture', () => { drag = undefined }, { signal })
      canvas.addEventListener('wheel', e => { e.preventDefault(); o.zoom = THREE.MathUtils.clamp(o.zoom * Math.exp(e.deltaY * 0.001), 0.35, 3) }, { passive: false, signal })
    }
    const step = (dt: number) => {
      o.yaw += o.spin * dt
      const cam = view.camera
      // Fit the narrower of the two fields of view, so a phone in portrait sees the whole craft.
      const half = Math.min(THREE.MathUtils.degToRad(cam.fov / 2), Math.atan(Math.tan(THREE.MathUtils.degToRad(cam.fov / 2)) * cam.aspect))
      const d = (o.radius / Math.sin(half)) * o.zoom * 1.08
      cam.position.set(Math.cos(o.pitch) * Math.sin(o.yaw) * d, Math.sin(o.pitch) * d, Math.cos(o.pitch) * Math.cos(o.yaw) * d).add(o.target)
      cam.near = Math.max(0.01, d * 0.01)
      cam.far = d * 900
      cam.lookAt(o.target)
      cam.updateProjectionMatrix()
    }
    return { o, step }
  }

  // --------------------------------------------------------------------------------------
  // Inspiration board.
  const board = $<HTMLElement>('.ufo-board')
  const boardViews: View[] = []
  for (const s of SPECIMENS) {
    const card = document.createElement('article')
    card.className = 'ufo-card'
    card.dataset.basis = s.basis
    card.innerHTML = `<div class="ufo-tile"><canvas aria-label="${esc(s.name)}, drawn by the generator"></canvas></div>
      <div class="ufo-card-body"><div class="ufo-card-meta"><span class="ufo-basis">${s.basis}</span><button type="button" class="ufo-open" title="Open in the workbench">Workbench</button></div>
      <h4>${esc(s.name)}</h4><p>${esc(s.line)}</p>
      <p class="ufo-sources">${s.sources.length ? s.sources.map(x => `<a href="${esc(x.href)}" target="_blank" rel="noopener noreferrer">${esc(x.label)}</a>`).join(' · ') : '<span>No source: ' + (s.basis === 'Fiction' ? 'fiction, used for mood.' : 'designed here.') + '</span>'}</p></div>`
    board.append(card)
    card.querySelector('.ufo-open')!.addEventListener('click', () => {
      bench.classId = s.classId; bench.form = s.form; bench.seed = s.seed; bench.style = s.style; bench.scale = 0
      syncBench()
      void rebuild()
      $('#ufo-workbench').scrollIntoView({ block: 'start' })
    }, { signal })
  }

  async function mountSpecimen(s: Specimen, canvas: HTMLCanvasElement) {
    const { scene, fit } = views.makeScene()
    const camera = new THREE.PerspectiveCamera(30, 1.6, 0.1, 1000)
    const craft = make({ classId: s.classId, form: s.form, seed: s.seed, style: s.style, lod: 0 })
    const R = craft.anchors.hullEnvelope.boundingRadius
    fit(R)
    seat(craft, R * 0.5)
    const cam = orbit({ camera }, canvas, { yaw: -0.5 + (s.seed % 5) * 0.3, pitch: 0.1, spin: 0.12 })
    cam.o.radius = R * 1.05
    cam.o.target.set(0, craft.object.position.y + craft.anchors.centreOfLift[1], 0)
    const view = views.add(canvas, scene, camera, false, dt => { craft.update(dt); cam.step(dt) })
    cam.step(0)
    await views.prepare(craft.object, view)
    scene.add(craft.object)
    boardViews.push(view)
  }

  // --------------------------------------------------------------------------------------
  // Generator workbench.
  const bench = {
    classId: (CRAFT_CLASS_IDS as readonly string[]).includes(query.get('u.class') ?? '') ? query.get('u.class') as CraftClassId : 'monolith' as CraftClassId,
    form: query.get('u.form') ?? '',
    // `u.wseed`: the arrivals study owns `u.seed`.
    seed: Number.isFinite(Number(query.get('u.wseed'))) && query.get('u.wseed') ? Math.trunc(Number(query.get('u.wseed'))) : 17,
    scale: Math.max(0, Number(query.get('u.scale')) || 0),
    style: (CRAFT_STYLE_IDS as readonly string[]).includes(query.get('u.style') ?? '') ? query.get('u.style') as CraftStyleId : 'weathered-stone' as CraftStyleId,
    lod: (['0', '1', '2'].includes(query.get('u.lod') ?? '') ? Number(query.get('u.lod')) : 0) as CraftLod,
  }
  const classBox = $<HTMLElement>('.ufo-classes')
  for (const id of CRAFT_CLASS_IDS) {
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
  for (const id of CRAFT_STYLE_IDS) styleSelect.add(new Option(STYLE_INFO[id].label, id))
  for (const [v, l] of [['0', 'Close (level 0)'], ['1', 'Middle (level 1)'], ['2', 'Far (level 2)']]) lodSelect.add(new Option(l, v))

  function syncBench() {
    for (const b of classBox.querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-pressed', String(b.dataset.class === bench.classId))
    formSelect.replaceChildren(new Option('From the seed', ''), ...CRAFT_FORMS[bench.classId].map(f => new Option(FORM_LABEL(f), f)))
    formSelect.value = CRAFT_FORMS[bench.classId].includes(bench.form) ? bench.form : ''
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
  const benchScene = views.makeScene()
  const benchCamera = new THREE.PerspectiveCamera(34, 1.6, 0.1, 1000)
  const benchCam = orbit({ camera: benchCamera }, benchCanvas, { yaw: -0.7, pitch: 0.12, spin: 0.03, drag: true })
  let benchCraft: Craft | undefined
  const benchExtras = new THREE.Group()
  benchScene.scene.add(benchExtras)
  let gpuMs = 0
  const benchView = views.add(benchCanvas, benchScene.scene, benchCamera, true, dt => {
    benchCraft?.update(dt)
    benchCam.step(dt)
  })
  let version = 0
  async function rebuild() {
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
    disposeGroup(benchExtras)
    benchExtras.clear()
    benchExtras.add(...extras.children)
    benchCraft = next
    benchScene.scene.add(next.object)
    // Frame everything from the ground to the craft's top, and the bar beside it.
    const R = Math.max(env.boundingRadius, (hover + env.topY - env.bottomY) * 0.55, (side + next.scale * 0.1) * 0.8)
    benchScene.fit(R)
    benchCam.o.radius = R * 1.15
    benchCam.o.target.set(-side * 0.25, (hover + env.topY - env.bottomY) * 0.5, 0)
    $('#ufo-bench-title').textContent = next.variant
    $('#ufo-bench-eyebrow').textContent = `${CLASS_LABEL[next.classId]} · seed ${next.seed}`
    $('#ufo-scale-note').textContent = `Greatest extent ${formatMetres(next.scale)}. The bar beside it is as tall as the craft is long, ticked every ${formatMetres(10 ** Math.floor(Math.log10(next.scale)))}; the vehicle at its foot is a ${formatMetres(6.3)} Leviathan.`
    $('#ufo-readout').textContent = [
      `Form: ${FORM_LABEL(next.form)}`,
      `Triangles: ${next.triangles.toLocaleString()} of ${CRAFT_TRIANGLE_BUDGET[next.lod].toLocaleString()} at level ${next.lod}`,
      `Lights: ${next.anchors.lights.length}`,
      `Hull height: ${formatMetres(env.topY - env.bottomY)}`,
    ].join('\n')
    syncBench()
    scheduleStyles()
    if (mist.useBench) void rebuildMist()
  }

  formSelect.addEventListener('change', () => { bench.form = formSelect.value; void rebuild() }, { signal })
  seedInput.addEventListener('change', () => { bench.seed = Math.trunc(seedInput.valueAsNumber) || 0; void rebuild() }, { signal })
  $('#ufo-another').addEventListener('click', () => { bench.seed = Math.floor(Math.random() * 99999); void rebuild() }, { signal })
  scaleInput.addEventListener('input', () => { scaleOut.value = formatMetres(10 ** scaleInput.valueAsNumber) }, { signal })
  scaleInput.addEventListener('change', () => { bench.scale = 10 ** scaleInput.valueAsNumber; void rebuild() }, { signal })
  naturalInput.addEventListener('change', () => { if (naturalInput.checked) { bench.scale = 0; void rebuild() } }, { signal })
  styleSelect.addEventListener('change', () => {
    bench.style = styleSelect.value as CraftStyleId
    const craft = benchCraft
    if (!craft) { syncBench(); return }
    // Hold the bench's last frame while the new style's pipelines are built, then show it.
    benchView.paused = true
    craft.setStyle(bench.style)
    void views.prepare(craft.object, benchView).finally(() => { benchView.paused = false; syncBench() })
  }, { signal })
  lodSelect.addEventListener('change', () => { bench.lod = Number(lodSelect.value) as CraftLod; void rebuild() }, { signal })

  // --------------------------------------------------------------------------------------
  // Art style studies: the workbench craft in every style.
  const styleGrid = $<HTMLElement>('.ufo-styles')
  const styleSlots = CRAFT_STYLE_IDS.map(id => {
    const fig = document.createElement('figure')
    fig.className = 'ufo-style'
    fig.innerHTML = `<div class="ufo-tile"><canvas aria-label="${esc(STYLE_INFO[id].label)}"></canvas></div><figcaption><strong>${esc(STYLE_INFO[id].label)}</strong><span>${esc(STYLE_INFO[id].summary)}</span></figcaption>`
    styleGrid.append(fig)
    const canvas = fig.querySelector('canvas')!
    const s = views.makeScene()
    const camera = new THREE.PerspectiveCamera(30, 1.4, 0.1, 1000)
    const cam = orbit({ camera }, canvas, { yaw: -0.65, pitch: 0.12, spin: 0.1 })
    const slot = { id, canvas, s, camera, cam, craft: undefined as Craft | undefined, view: undefined as View | undefined }
    slot.view = views.add(canvas, s.scene, camera, false, dt => { slot.craft?.update(dt); cam.step(dt) })
    return slot
  })
  let styleTimer = 0
  let styleVersion = 0
  function scheduleStyles() {
    clearTimeout(styleTimer)
    styleTimer = window.setTimeout(() => void rebuildStyles(), 250)
  }
  async function rebuildStyles() {
    const v = ++styleVersion
    for (const slot of styleSlots) {
      const next = make({ classId: bench.classId, form: bench.form || undefined, seed: bench.seed, scale: bench.scale || undefined, style: slot.id, lod: 0 })
      const R = next.anchors.hullEnvelope.boundingRadius
      seat(next, R * 0.45)
      await views.prepare(next.object, slot.view!)
      if (v !== styleVersion || signal.aborted) { drop(next); return }
      drop(slot.craft)
      slot.craft = next
      slot.s.scene.add(next.object)
      slot.s.fit(R)
      slot.cam.o.radius = R * 1.02
      slot.cam.o.target.set(0, next.object.position.y + next.anchors.centreOfLift[1], 0)
    }
  }
  signal.addEventListener('abort', () => clearTimeout(styleTimer), { once: true })

  // --------------------------------------------------------------------------------------
  // Hull mist study.
  const MIST_CHOICES: { id: string; label: string; classId: CraftClassId; form: string; seed: number; style: CraftStyleId }[] = [
    { id: 'lantern', label: 'Lantern', classId: 'monolith', form: 'lantern', seed: 17, style: 'weathered-stone' },
    { id: 'pair', label: 'Pair', classId: 'monolith', form: 'pair', seed: 17, style: 'weathered-stone' },
    { id: 'tide', label: 'Tide column', classId: 'monolith', form: 'tide-column', seed: 31, style: 'obsidian-mirror' },
    { id: 'leaf', label: 'Folded leaf', classId: 'monolith', form: 'folded-leaf', seed: 5, style: 'weathered-stone' },
    { id: 'saucer', label: 'Domed saucer', classId: 'saucer', form: 'domed', seed: 21, style: 'pearl-liquid-metal' },
    { id: 'pyramid', label: 'Great pyramid', classId: 'pyramid', form: 'square', seed: 6, style: 'weathered-stone' },
    { id: 'bench', label: 'The workbench craft', classId: 'monolith', form: '', seed: 0, style: 'weathered-stone' },
  ]
  const mistSelect = $<HTMLSelectElement>('#ufo-mist-craft')
  for (const c of MIST_CHOICES) mistSelect.add(new Option(c.label, c.id))
  mistSelect.value = MIST_CHOICES.some(c => c.id === query.get('u.mist')) ? query.get('u.mist')! : 'lantern'
  const mistCanvas = $<HTMLCanvasElement>('#ufo-mist-canvas')
  const mistScene = views.makeScene()
  const mistCamera = new THREE.PerspectiveCamera(34, 1.6, 0.1, 1000)
  const mistCam = orbit({ camera: mistCamera }, mistCanvas, { yaw: -0.4, pitch: 0.06, spin: 0.015, drag: true })
  const mist = { craft: undefined as Craft | undefined, haze: undefined as HullMist | undefined, useBench: false, version: 0 }
  const mistView = views.add(mistCanvas, mistScene.scene, mistCamera, true, dt => {
    mist.craft?.update(dt)
    mist.haze?.update(dt)
    mistCam.step(dt)
  })
  async function rebuildMist() {
    const v = ++mist.version
    const choice = MIST_CHOICES.find(c => c.id === mistSelect.value)!
    mist.useBench = choice.id === 'bench'
    const o = mist.useBench
      ? { classId: bench.classId, form: bench.form || undefined, seed: bench.seed, scale: bench.scale || undefined, style: bench.style, lod: 0 as CraftLod }
      : { classId: choice.classId, form: choice.form, seed: choice.seed, style: choice.style, lod: 0 as CraftLod, scale: choice.classId === 'saucer' ? 160 : choice.classId === 'pyramid' ? 600 : 900 }
    const next = make(o)
    const env = next.anchors.hullEnvelope
    const H = env.topY - env.bottomY
    seat(next, Math.max(H * 0.18, 3))
    const haze = new HullMist(env, next.seed)
    next.object.add(haze.mesh)
    await views.prepare(next.object, mistView)
    if (v !== mist.version || signal.aborted) { haze.dispose(); drop(next); return }
    mist.haze?.dispose()
    drop(mist.craft)
    mist.craft = next
    mist.haze = haze
    mistScene.scene.add(next.object)
    const R = env.boundingRadius
    mistScene.fit(R)
    mistCam.o.radius = R * 1.05
    mistCam.o.target.set(0, next.object.position.y + env.bottomY + H * 0.45, 0)
    save('u.mist', choice.id)
  }
  mistSelect.addEventListener('change', () => void rebuildMist(), { signal })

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
      params.set(id, input.valueAsNumber)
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
    card.innerHTML = `<h4>${esc(s.title)}</h4><div class="ufo-mount-body"><p class="ufo-empty">Reserved for the ${s.owner === 'audio' ? 'sound' : 'motion'} studies, built on their own branch. They appear here once the branches are joined.</p></div>`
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
          body.closest('.ufo-mount')!.setAttribute('data-filled', 'true')
          disposers.push(study.mount(body, ctx))
        }
      } catch (error) {
        console.error('A UFO study could not mount', error)
      }
    }
  })()

  // --------------------------------------------------------------------------------------
  // Build in order: the workbench first (it is what the reader came to use), then the mist,
  // the styles and the board. Each specimen is compiled before it joins its scene.
  syncBench()
  try {
    await rebuild()
    if (signal.aborted) return
    state.textContent = 'Preparing the mist study…'
    await rebuildMist()
    if (signal.aborted) return
    state.textContent = 'Preparing style studies…'
    clearTimeout(styleTimer)
    await rebuildStyles()
    if (signal.aborted) return
    state.textContent = 'Preparing the inspiration board…'
    const canvases = [...board.querySelectorAll<HTMLCanvasElement>('canvas')]
    for (let i = 0; i < SPECIMENS.length; i++) {
      await mountSpecimen(SPECIMENS[i], canvases[i])
      if (signal.aborted) return
    }
    state.textContent = ''
    panel.dataset.ready = 'true'
  } catch (error) {
    state.textContent = 'A study could not open. ' + String(error)
    console.error(error)
  }

  // Lab diagnostics for the frame cost probe: the workbench alone, with timestamps.
  if (gpuTiming) {
    views.sharedDraws = 0
    mistView.live = false
    const exposed = window as unknown as { __ufoFrame?: () => { cpuMs: number; gpuMs: number; triangles: number; variant: string } }
    exposed.__ufoFrame = () => ({ cpuMs: views.frameMs, gpuMs, triangles: benchCraft?.triangles ?? 0, variant: benchCraft?.variant ?? '' })
    const r = views.renderer as unknown as { resolveTimestampsAsync?: (t: string) => Promise<number | undefined>; info: { render: { timestamp?: number } } }
    const poll = async () => {
      while (!signal.aborted) {
        await new Promise(res => setTimeout(res, 250))
        const ms = await r.resolveTimestampsAsync?.('render')
        if (typeof ms === 'number') gpuMs = ms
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

const PAGE = `
<div class="ufo">
  <header class="ufo-head">
    <p>The Forge</p><h2>UFO Studies</h2>
    <p class="ufo-lede">Craft that arrive from somewhere else, hang in the air a while and leave. Every craft on this page is drawn live by a seeded generator: no pictures, no models, no recordings. Choose the looks here before any of them visits a world.</p>
    <div class="ufo-toc"><a href="#ufo-board-title">Inspiration board</a><a href="#ufo-workbench-title">Generator workbench</a><a href="#ufo-styles-title">Art styles</a><a href="#ufo-mist-title">Hull mist</a><a href="#ufo-motion-title">Motion and sound</a><a href="#ufo-notes-title">Notes</a><a href="#ufo-params-title">Settings</a></div>
  </header>

  <section class="ufo-section" aria-labelledby="ufo-board-title">
    <h3 id="ufo-board-title">Inspiration board</h3>
    <p class="ufo-intro">Craft classes from the public record and from film mood, each drawn by our generator. <strong>Documented</strong> means an official record says the report exists and what it described, never that anyone confirmed an exotic craft; AARO's 2024 report found no evidence of one, and most cases it resolved were balloons, birds, drones, satellites and aircraft. <strong>Witness report</strong> is what observers said. <strong>Fiction</strong> is mood only. <strong>Mira original</strong> is ours.</p>
    <div class="ufo-board"></div>
  </section>

  <section class="ufo-section" id="ufo-workbench" aria-labelledby="ufo-workbench-title">
    <h3 id="ufo-workbench-title">Generator workbench</h3>
    <div class="ufo-split">
      <article class="landscape ufo-stage">
        <canvas id="ufo-bench-canvas" aria-label="The generated craft. Drag to turn, scroll to zoom."></canvas>
        <div class="scene-title"><small id="ufo-bench-eyebrow"></small><h2 id="ufo-bench-title"></h2></div>
        <p class="ufo-scale-note" id="ufo-scale-note"></p>
      </article>
      <aside class="bench">
        <h2>Craft</h2>
        <fieldset><legend>Class</legend><div class="ufo-classes" role="group" aria-label="Craft class"></div></fieldset>
        <fieldset><legend>This craft</legend>
          <label>Form<select id="ufo-form"></select></label>
          <div class="seed-row"><label>Seed<input type="number" id="ufo-seed" step="1"></label><button type="button" id="ufo-another">Another one</button></div>
          <label class="dial">Size<output id="ufo-scale-out"></output><input type="range" id="ufo-scale"></label>
          <label class="check"><input type="checkbox" id="ufo-natural">Size from the seed</label>
          <label>Style<select id="ufo-style"></select></label>
          <label>Level of detail<select id="ufo-lod"></select></label>
        </fieldset>
        <pre class="ufo-readout" id="ufo-readout"></pre>
      </aside>
    </div>
  </section>

  <section class="ufo-section" aria-labelledby="ufo-styles-title">
    <h3 id="ufo-styles-title">Art style studies</h3>
    <p class="ufo-intro">The workbench craft in each treatment, side by side. All are shaders with no textures; each line says roughly what it costs.</p>
    <div class="ufo-styles"></div>
  </section>

  <section class="ufo-section" aria-labelledby="ufo-mist-title">
    <h3 id="ufo-mist-title">Hull mist</h3>
    <div class="ufo-split">
      <article class="landscape ufo-stage">
        <canvas id="ufo-mist-canvas" aria-label="Mist spilling over a hovering hull. Drag to turn, scroll to zoom."></canvas>
        <div class="scene-title"><small>Study</small><h2>Mist over a still hull</h2></div>
      </article>
      <aside class="bench">
        <h2>Mist</h2>
        <label>Hull<select id="ufo-mist-craft"></select></label>
        <div class="ufo-mist-dials"></div>
        <p class="ufo-hint">Cold mist gathers on the crest, creeps over the hull and falls from its widest edge as a slow curtain that spreads and thins below. It reads only the craft's hull envelope, so any craft can wear it, and the hover study can use the same envelope.</p>
      </aside>
    </div>
  </section>

  <section class="ufo-section" aria-labelledby="ufo-motion-title">
    <h3 id="ufo-motion-title">Motion and sound</h3>
    <div class="ufo-mounts"></div>
  </section>

  <section class="ufo-section ufo-notes" aria-labelledby="ufo-notes-title">
    <h3 id="ufo-notes-title">Implementation notes</h3>
    ${NOTES()}
  </section>

  <section class="ufo-section" aria-labelledby="ufo-params-title">
    <h3 id="ufo-params-title">Settings</h3>
    <div class="bench ufo-params"></div>
  </section>
</div>`

function NOTES(): string {
  return `
<div class="ufo-note-grid">
  <article><h4>How the generator works</h4>
  <p>A craft is a class, a seed and four choices: form, size, style and level of detail. The seed decides everything else: proportions, how many lights and where, which way a pyramid points, whether a saucer carries a rim of running lights. The same seed always builds the same craft, so a world can name a craft with a handful of numbers.</p>
  <p>Most hulls are stacks of rings: a lathe spun from a profile (saucers, cigars, the jellyfish bell), a loft of changing sections (the monolith shells), or a planform lens (triangles). One builder welds every ring so the surface is smooth everywhere, and splits it only where an edge is part of the design, like a saucer's rim. Faceted solids keep flat faces and get narrow rounded edges, the way the architecture's monoliths do.</p>
  <p>It shares the procedural architecture's seeded generator, its material roles and its onion dome curve (the temple saucer wears one), and it measures size against the same Leviathan envelope the architecture audits its clearances with. The architecture's own mesh builder makes flat facets, right for decks and geodesic domes and wrong for a smooth hull, so the smooth builder is new.</p></article>
  <article><h4>How each class is built</h4>
  <ul>
  <li><b>Orbs and lights</b>: no hull, only light. One orb, a pair, or a formation in a line, V, arc, ring or loose cluster.</li>
  <li><b>Saucer</b>: five profiles: lenticular, domed, bell, flanged hub and temple.</li>
  <li><b>Lens</b>: a flattened lens with small bumps above and below, wrapped in its own aura.</li>
  <li><b>Pyramid</b>: tetrahedron, square pyramid, bipyramid or stepped; sometimes upside down; sometimes with lit edges.</li>
  <li><b>Monolith shell</b>: our own family. Lantern (a long low body along the horizon, lit from inside through one slot), pair (two blades of unequal height leaning together with a thread of light between them), tide column (a slowly twisting pillar) and folded leaf (two curved faces meeting in a lit seam).</li>
  <li><b>Capsule</b>: a smooth pill or a tapered lozenge, deliberately featureless.</li>
  <li><b>Triangle</b>: a rounded triangle, a chevron or a boomerang, lifted into a smooth lens with lights at the corners.</li>
  <li><b>Cigar</b>: a tapered cigar, a blunt cylinder or a cylinder with lit bands.</li>
  <li><b>Jellyfish</b>: a bell lit from inside with tendrils that sway.</li>
  <li><b>Cube in sphere</b>: a dark cube turning slowly inside a clear shell.</li>
  <li><b>Cloud ship</b>: a vast underside with lit apertures, its rim lost in a cloud bank that turns with it.</li>
  <li><b>Corona</b>: a ring standing on end or lying flat, its opening filled with a slow soft light.</li>
  </ul></article>
  <article><h4>What each style costs</h4>
  <p>Every style is one material shared by every craft wearing it; changing style swaps a material and never rebuilds geometry. Obsidian mirror is the cheapest lit look (no noise, a clear coat). Weathered stone and pearl liquid metal read noise two or three times per pixel and bend the normal from screen derivatives. Pure light is unlit and additive: cheap per pixel, but it stacks where it overlaps. Veiled glass is transparent and sorted with no refraction pass, so it costs blending, not a second render of the scene.</p>
  <p>A craft at its close level is at most 32,000 triangles, then 4,000 and 800 at the two far levels: separate meshes, never one mesh thinned. Halos are one instanced draw per craft. Hull mist is one instanced draw of at most 640 soft sprites stepped on the main thread.</p>
  <p>Frame costs measured for this page are on the issue, with the device and tool. None has been measured on the reference phone.</p></article>
  <article><h4>How craft could enter a world (proposal)</h4>
  <p>These are proposals for the owner, not decisions.</p>
  <ul>
  <li><b>Choosing a craft.</b> A world rolls a class, seed and size from its own seed, so every visit to a planet can meet its own visitors, and a shared room sees the same one.</li>
  <li><b>Arriving.</b> Materialising in view, dropping from very high, or rising over the horizon after being placed on the far side of the planet. The motion studies show each.</li>
  <li><b>Distance.</b> Huge craft hang far off where haze washes them out; that sells their size better than detail does. The far levels of detail exist for exactly this.</li>
  <li><b>Graphics levels.</b> Halos and the hull at every level; hull mist and cloud banks from Medium; the reflective and iridescent styles fall back to obsidian or stone at Minimal and Low. Each would be a setting on the registry and a row in the quality table, never a branch on the level.</li>
  <li><b>Water.</b> Transparent parts (glass, aura, mist) would join the water draw order before any craft hovers over the sea.</li>
  </ul></article>
  <article><h4>Open choices for the owner</h4>
  <ul>
  <li>Which classes and styles to keep, and which to drop.</li>
  <li>Whether craft ever cast shadows on the ground. A kilometre shadow sliding over the land is dramatic and costs a shadow pass over a very large area.</li>
  <li>The tractor beam: a real force the player can fight or wait out keeps to the rule that nothing but physics moves a player; one that takes the controls away is new ground. The tractor beam study will show both.</li>
  <li>How often a visit happens, and whether the enormous ones are rare events.</li>
  </ul></article>
</div>`
}
