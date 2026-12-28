/**
 * The pictures on the home cards, drawn when the page opens and never shipped.
 *
 * One renderer and one canvas draw every card in turn. Each finished picture is copied out as an
 * image, so the page holds one GPU context however many cards it shows, and none once the last is
 * drawn. A card keeps its relief print until its picture is ready, and for good if this browser
 * cannot draw one.
 */
import * as THREE from 'three/webgpu'
import { resolvedQualityProfile } from '../../core/quality'
import { waitForLabRelease } from './lifetime'
import { loadVignette, type VignetteId } from './vignettes'
import { createStudio, type BuiltSet } from './vignettes/set'

export interface VignetteFrame {
  id: VignetteId
  /** The card's picture area, holding its relief print. */
  host: HTMLElement
}

const nextFrame = () => new Promise<void>(resolve => { requestAnimationFrame(() => resolve()) })

export async function drawVignettes(frames: readonly VignetteFrame[], signal: AbortSignal): Promise<void> {
  if (!frames.length || signal.aborted) return
  const mobile = resolvedQualityProfile() === 'mobile'
  const [width, height] = mobile ? [800, 450] : [1120, 630]
  const renderer = new THREE.WebGPURenderer({ antialias: true, forceWebGL: new URLSearchParams(location.search).has('webgl') })
  let studio: ReturnType<typeof createStudio> | undefined, released = false
  const release = () => {
    if (released) return
    released = true
    studio?.dispose()
    return renderer.dispose()
  }
  const abandon = () => waitForLabRelease(signal, release())
  signal.addEventListener('abort', abandon, { once: true })
  const urls: string[] = []
  signal.addEventListener('abort', () => { for (const url of urls) URL.revokeObjectURL(url) }, { once: true })

  try {
    await renderer.init()
    renderer.setPixelRatio(1)
    renderer.setSize(width, height, false)
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    renderer.shadowMap.enabled = true
    renderer.shadowMap.type = THREE.PCFShadowMap
    if (signal.aborted) return
    studio = createStudio(renderer, mobile)
    const print = document.createElement('canvas')
    print.width = width
    print.height = height
    const surface = print.getContext('2d', { alpha: false })!

    for (const { id, host } of frames) {
      if (signal.aborted) return
      const started = performance.now()
      let set: BuiltSet | undefined
      try {
        const source = await loadVignette(id)
        if (signal.aborted) return
        set = await studio.build(source)
        if (signal.aborted) return
        // On WebGPU the shaders are built between the page's own frames. On WebGL three (r187) can wait for ever
        // for a program that a model has already let go, so there the first drawing builds them.
        if (!(renderer.backend as { isWebGLBackend?: boolean }).isWebGLBackend) {
          await renderer.compileAsync(set.scene, set.camera)
          if (signal.aborted) return
        }
        // The first frame uploads the textures and shadows that the second one reads.
        set.draw()
        await nextFrame()
        if (signal.aborted) return
        set.draw()
        surface.drawImage(renderer.domElement, 0, 0, width, height)
        const blob = await new Promise<Blob | null>(resolve => { print.toBlob(resolve, 'image/jpeg', .92) })
        if (signal.aborted) return
        if (!blob) throw new Error('The browser returned no picture')
        const image = new Image(width, height)
        image.alt = ''
        image.src = URL.createObjectURL(blob)
        urls.push(image.src)
        await image.decode()
        host.append(image)
        host.dataset.drawn = String(Math.round(performance.now() - started))
      } catch (error) {
        if (signal.aborted) return
        // This card keeps its relief print, and the next one still gets its turn.
        host.dataset.failed = ''
        console.error(`The picture for ${id} could not be drawn.`, error)
      } finally {
        if (!released) set?.dispose()
      }
      await nextFrame()
    }
  } finally {
    signal.removeEventListener('abort', abandon)
    if (signal.aborted) abandon()
    else await release()
  }
}
