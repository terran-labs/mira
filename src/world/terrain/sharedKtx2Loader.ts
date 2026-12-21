import type * as THREE from 'three/webgpu'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'

let sharedLoader: KTX2Loader | null = null
let sharedRenderer: THREE.WebGPURenderer | null = null
let sharedOrigin = ''

/**
 * Shared lazy KTX2Loader singleton (#762).
 *
 * Kept strictly in the dynamic terrain/cliff loader chunk (never imported by Lobby or eager
 * startup code) so Lobby makes zero `basis_transcoder` or `.ktx2` requests. Reusing one active
 * KTX2Loader across concurrent terrain PBR and Hero Cliff Kit transcodes avoids Three.js's
 * multiple-active-loaders warning and reuses a single Basis WASM worker pool.
 *
 * Callers must NOT dispose the returned loader after individual texture parses; if the active
 * renderer instance changes (e.g. WebGPU/WebGL fallback or tests), the previous loader is
 * disposed before creating the replacement so at most one active KTX2Loader ever exists.
 */
export function getSharedKtx2Loader(renderer: THREE.WebGPURenderer): KTX2Loader {
  const origin = typeof window !== 'undefined' && window.location ? window.location.origin : ''
  if (sharedLoader && sharedRenderer === renderer && sharedOrigin === origin) {
    return sharedLoader
  }
  if (sharedLoader) {
    sharedLoader.dispose()
    sharedLoader = null
    sharedRenderer = null
    sharedOrigin = ''
  }
  const loader = new KTX2Loader()
  // Absolute URL is required because KTX2Loader spawns a blob: Worker where root-relative paths fail.
  loader.setTranscoderPath(`${origin}/assets/terrain/basis/`)
  loader.detectSupport(renderer)
  sharedLoader = loader
  sharedRenderer = renderer
  sharedOrigin = origin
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
