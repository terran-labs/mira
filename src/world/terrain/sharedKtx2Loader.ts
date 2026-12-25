import type * as THREE from 'three/webgpu'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'

let sharedLoader: KTX2Loader | null = null
let sharedRenderer: THREE.WebGPURenderer | null = null
let sharedOrigin = ''

/**
 * Shared lazy KTX2Loader singleton (#762).
 *
 * Kept strictly in the dynamic terrain loader chunk (never imported by Lobby or eager
 * startup code) so Lobby makes zero `basis_transcoder` or `.ktx2` requests. Reusing one active
 * KTX2Loader across concurrent terrain PBR pack transcodes avoids Three.js's
 * multiple-active-loaders warning and reuses a single Basis WASM worker pool.
 *
 * Callers must NOT dispose the returned loader after individual texture parses; if the active
 * renderer instance changes (e.g. WebGPU/WebGL fallback or tests), the previous loader is
 * disposed before creating the replacement so at most one active KTX2Loader ever exists.
 */
export function getSharedKtx2Loader(renderer: THREE.WebGPURenderer): KTX2Loader {
  if (sharedLoader && sharedOrigin === pageOrigin()) {
    if (sharedRenderer === renderer) return sharedLoader
    // Started before there was a renderer. Its workers read this only when the first file is unpacked.
    if (!sharedRenderer) return adopt(sharedLoader, renderer)
  }
  return adopt(newLoader(), renderer)
}

/** Fetch the unpacker now, beside the first pack: left alone, the loader asks for it only when a file is ready to unpack. */
export function startSharedUnpacker(priority: RequestPriority = 'auto'): void {
  const loader = sharedLoader && sharedOrigin === pageOrigin() ? sharedLoader : newLoader()
  loader.setPriority(priority)
  // A failed download is kept by the loader for good, so the next pack gets a new one.
  loader.init().catch(() => { if (sharedLoader === loader) disposeSharedKtx2Loader() })
}

const pageOrigin = (): string => (typeof window !== 'undefined' && window.location ? window.location.origin : '')

function newLoader(): KTX2Loader {
  disposeSharedKtx2Loader()
  const loader = new KTX2Loader()
  sharedOrigin = pageOrigin()
  // Absolute URL is required because KTX2Loader spawns a blob: Worker where root-relative paths fail.
  loader.setTranscoderPath(`${sharedOrigin}/assets/terrain/basis/`)
  return (sharedLoader = loader)
}

function adopt(loader: KTX2Loader, renderer: THREE.WebGPURenderer): KTX2Loader {
  loader.detectSupport(renderer)
  sharedRenderer = renderer
  return loader
}

/** Dispose the shared KTX2Loader (for renderer teardown or unit test cleanup). */
export function disposeSharedKtx2Loader(): void {
  if (sharedLoader) {
    sharedLoader.dispose()
    sharedLoader = null
  }
  sharedRenderer = null
  sharedOrigin = ''
}
