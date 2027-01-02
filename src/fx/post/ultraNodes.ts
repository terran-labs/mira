/**
 * On-demand loaders for Ultra/Cinematic-only post-processing nodes (`SSGINode`, `DenoiseNode`,
 * `PreparedGTAONode`/`GTAONode`) so first-load startup never parses ~104 KiB of three/addons
 * raymarch/denoise shaders until a preset or setting actually enables GI or GTAO.
 *
 * `PostChain.ensurePostNodes()` awaits these under the entry cover or quality-change veil before
 * building the graph so zero shaders ever compile in view.
 */
import type { PreparedGTAONode as PreparedGTAONodeType } from './PreparedGTAONode'
import type { ssgi as ssgiFn } from 'three/addons/tsl/display/SSGINode.js'
import type { denoise as denoiseFn } from 'three/addons/tsl/display/DenoiseNode.js'

export interface UltraGiNodes {
  readonly ssgi: typeof ssgiFn
  readonly denoise: typeof denoiseFn
}

export interface UltraAoNode {
  readonly PreparedGTAONode: typeof PreparedGTAONodeType
}

let cachedGi: UltraGiNodes | null = null
let pendingGi: Promise<UltraGiNodes> | null = null
let cachedAo: UltraAoNode | null = null
let pendingAo: Promise<UltraAoNode> | null = null

export function getGiNodes(): UltraGiNodes | null { return cachedGi }
export function getAoNode(): UltraAoNode | null { return cachedAo }

export function ensureGiNodes(): Promise<UltraGiNodes> {
  if (cachedGi) return Promise.resolve(cachedGi)
  if (!pendingGi) {
    pendingGi = Promise.all([
      import('three/addons/tsl/display/SSGINode.js'),
      import('three/addons/tsl/display/DenoiseNode.js'),
    ]).then(([ssgiMod, denoiseMod]) => {
      cachedGi = { ssgi: ssgiMod.ssgi, denoise: denoiseMod.denoise }
      return cachedGi
    }).finally(() => {
      pendingGi = null
    })
  }
  return pendingGi
}

export function ensureAoNode(): Promise<UltraAoNode> {
  if (cachedAo) return Promise.resolve(cachedAo)
  if (!pendingAo) {
    pendingAo = import('./PreparedGTAONode').then(mod => {
      cachedAo = { PreparedGTAONode: mod.PreparedGTAONode }
      return cachedAo
    }).finally(() => {
      pendingAo = null
    })
  }
  return pendingAo
}

export async function loadAllUltraPostNodes(): Promise<void> {
  await Promise.all([ensureGiNodes(), ensureAoNode()])
}

// Headless Vitest tests construct PostChain graphs synchronously at Cinematic/Ultra.
// Vite statically replaces `import.meta.env.MODE` with "production" in browser builds, so this
// branch is completely dead-code-eliminated from production chunks.
if (import.meta.env.MODE === 'test') {
  await loadAllUltraPostNodes()
}
