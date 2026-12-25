/** Scenes: any home vignette opened up. The same set, light and models as its picture, moving, with the camera in your hands. */
import * as THREE from 'three/webgpu'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { resolvedQualityProfile } from '../../core/quality'
import { buildManifest } from './buildManifest'
import { waitForLabRelease } from './lifetime'
import { manifestSpecimen } from './manifestation'
import { loadVignette, vignetteIds } from './vignettes'
import { createStudio, type BuiltSet } from './vignettes/set'

export async function mountScene(panel: HTMLElement, query: URLSearchParams, signal: AbortSignal) {
  const id = vignetteIds.find(name => name === query.get('item')) ?? vignetteIds[0]
  const card = buildManifest.find(feature => feature.vignette === id)
  panel.innerHTML = `
    <div class="landscape">
      <div class="scene-title"><h2 id="scene-title"></h2><small role="status">Building the scene…</small></div>
      <nav class="view-bar scene-picker" aria-label="Scenes"></nav>
    </div>`
  panel.querySelector('#scene-title')!.textContent = card?.title ?? id
  const landscape = panel.querySelector<HTMLElement>('.landscape')!
  const status = panel.querySelector<HTMLElement>('[role=status]')!
  const picker = document.createElement('select')
  picker.setAttribute('aria-label', 'Scene')
  for (const feature of buildManifest) {
    if (feature.vignette) picker.add(new Option(feature.title, feature.vignette, false, feature.vignette === id))
  }
  picker.addEventListener('change', () => {
    const next = new URL(location.href)
    next.searchParams.set('item', picker.value)
    location.assign(next)
  }, { signal })
  panel.querySelector('.scene-picker')!.append(picker)

  const renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL: query.has('webgl') })
  const canvas = renderer.domElement
  canvas.tabIndex = 0
  canvas.setAttribute('aria-label', `${card?.title ?? id}. Drag to look round, scroll or pinch to come closer.`)
  let studio: ReturnType<typeof createStudio> | undefined, set: BuiltSet | undefined
  signal.addEventListener('abort', () => {
    void renderer.setAnimationLoop(null)
    set?.dispose()
    studio?.dispose()
    waitForLabRelease(signal, renderer.dispose())
  }, { once: true })
  try {
    await renderer.init()
    if (signal.aborted) return
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.shadowMap.enabled = true
    const source = await loadVignette(id)
    if (signal.aborted) return
    studio = createStudio(renderer, resolvedQualityProfile() === 'mobile')
    const built = await studio.build(source)
    if (signal.aborted) { built.dispose(); return }
    set = built
    const { camera, scene, animate } = built
    await renderer.compileAsync(scene, camera)
    if (signal.aborted) return
    landscape.prepend(canvas)
    status.hidden = true
    const orbit = new OrbitControls(camera, canvas)
    orbit.target.set(...source.look)
    const away = camera.position.distanceTo(orbit.target)
    orbit.minDistance = away * .22
    orbit.maxDistance = away * 1.8
    orbit.enablePan = false
    // Above the ground, and never up through the surface of the sea.
    orbit.maxPolarAngle = Math.PI * .5
    signal.addEventListener('abort', () => orbit.dispose(), { once: true })
    renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5))
    let seconds = source.at ?? 0, before = performance.now(), shown = false
    await renderer.setAnimationLoop(() => {
      const { clientWidth: w, clientHeight: h } = landscape
      if (!(w > 0 && h > 0)) return
      const now = performance.now(), dt = Math.min(.1, Math.max(0, (now - before) / 1000))
      before = now
      if (Math.abs(canvas.width - w * renderer.getPixelRatio()) >= 1 || Math.abs(canvas.height - h * renderer.getPixelRatio()) >= 1) {
        renderer.setSize(w, h, false)
        camera.aspect = w / h
        // Upright on a phone, keep the width of the picture and show more above and below it.
        const wide = Math.tan(THREE.MathUtils.degToRad((source.fov ?? 34) / 2)) * 16 / 9
        camera.fov = 2 * THREE.MathUtils.radToDeg(Math.atan(Math.max(wide / camera.aspect, wide * 9 / 16)))
        camera.updateProjectionMatrix()
      }
      seconds += dt
      animate?.(seconds, dt)
      orbit.update()
      if (source.ground) camera.position.y = Math.max(camera.position.y, source.ground(camera.position.x, camera.position.z) + .25)
      built.draw()
      if (!shown) { shown = true; canvas.dataset.drawn = 'true'; manifestSpecimen(landscape) }
    })
  } catch (error) {
    if (signal.aborted) return
    status.hidden = false
    status.textContent = 'This browser could not draw the scene.'
    console.error(error)
  }
}
