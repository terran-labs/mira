import * as THREE from 'three/webgpu'
import alpine512Url from '../../assets/terrain/alpine-512.ktx2?url'
import alpine1kUrl from '../../assets/terrain/alpine-1k.ktx2?url'
import tropic512Url from '../../assets/terrain/tropic-512.ktx2?url'
import tropic1kUrl from '../../assets/terrain/tropic-1k.ktx2?url'
import mire512Url from '../../assets/terrain/mire-512.ktx2?url'
import mire1kUrl from '../../assets/terrain/mire-1k.ktx2?url'
import mars512Url from '../../assets/terrain/mars-512.ktx2?url'
import mars1kUrl from '../../assets/terrain/mars-1k.ktx2?url'
import glass512 from '../../assets/terrain/volcanic-512.ktx2?url'
import glass1k from '../../assets/terrain/volcanic-1k.ktx2?url'
import rope512 from '../../assets/terrain/volcanic-b-512.ktx2?url'
import rope1k from '../../assets/terrain/volcanic-b-1k.ktx2?url'
import ash512 from '../../assets/terrain/volcanic-c-512.ktx2?url'
import ash1k from '../../assets/terrain/volcanic-c-1k.ktx2?url'
import { fireGroundChoice } from './fireGroundStudy'
import desert512Url from '../../assets/terrain/desert-512.ktx2?url'
import desert1kUrl from '../../assets/terrain/desert-1k.ktx2?url'
import type { TerrainPbrPackId } from './pbrTerrainPacks'
import { getSharedKtx2Loader, startSharedUnpacker } from './sharedKtx2Loader'

export interface TerrainPbrPackUrls {
  readonly mobileUrl: string
  readonly desktopUrl: string
}

/**
 * Lazy-imported URL table for compiled biome KTX2 PBR packs (#762).
 * Kept in its own dynamic chunk alongside KTX2Loader so the lobby startup bundle and
 * non-PBR biomes pay zero KTX2Loader bytes and zero asset fetches. A `?url` import is only an
 * address: a pack's bytes are fetched when its world is entered, never with this chunk (#926).
 */
export const TERRAIN_PBR_PACK_URLS: Readonly<Record<TerrainPbrPackId, TerrainPbrPackUrls>> = {
  alpine: {
    mobileUrl: alpine512Url,
    desktopUrl: alpine1kUrl,
  },
  tropic: {
    mobileUrl: tropic512Url,
    desktopUrl: tropic1kUrl,
  },
  mire: {
    mobileUrl: mire512Url,
    desktopUrl: mire1kUrl,
  },
  mars: {
    mobileUrl: mars512Url,
    desktopUrl: mars1kUrl,
  },
  volcanic: {
    a: { mobileUrl: glass512, desktopUrl: glass1k },
    b: { mobileUrl: rope512, desktopUrl: rope1k },
    c: { mobileUrl: ash512, desktopUrl: ash1k },
  }[fireGroundChoice],
  desert: {
    mobileUrl: desert512Url,
    desktopUrl: desert1kUrl,
  },
}

export interface TranscodedTerrainPack {
  readonly texture: THREE.CompressedArrayTexture
  readonly url: string
  readonly wireBytes: number
  readonly fetchMs: number
  readonly transcodeMs: number
  readonly totalMs: number
}

/**
 * Fetch and Basis-transcode an 8-layer KTX2 PBR terrain pack. The unpacker is fetched beside it, and
 * neither waits for the renderer, which decides only what the file is unpacked to.
 */
export async function fetchAndTranscodeTerrainPack(
  packId: TerrainPbrPackId,
  tier: 'mobile' | 'desktop',
  renderer: THREE.WebGPURenderer | Promise<THREE.WebGPURenderer>,
  signal?: AbortSignal,
  priority: RequestPriority = 'auto',
): Promise<TranscodedTerrainPack> {
  const urls = TERRAIN_PBR_PACK_URLS[packId]
  const assetUrl = tier === 'mobile' ? urls.mobileUrl : urls.desktopUrl
  const fullUrl = new URL(assetUrl, window.location.origin).href
  const pathname = new URL(fullUrl).pathname
  startSharedUnpacker(priority)

  const tStart = performance.now()
  const resp = await fetch(fullUrl, { signal, priority })
  if (!resp.ok) throw new Error(`KTX2 terrain pack ${pathname} returned ${resp.status}`)
  const buf = await resp.arrayBuffer()
  const wireBytes = buf.byteLength
  const tFetch = performance.now()
  const loader = getSharedKtx2Loader(await renderer)
  signal?.throwIfAborted()
  const tUnpack = performance.now()
  const texture = await new Promise<THREE.CompressedArrayTexture>((resolve, reject) => {
    loader.parse(buf, (t) => resolve(t as THREE.CompressedArrayTexture), reject)
  })
  if (signal?.aborted) {
    texture.dispose()
    signal.throwIfAborted()
  }
  const tDone = performance.now()
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.colorSpace = THREE.NoColorSpace
  texture.needsUpdate = true
  return {
    texture,
    url: pathname,
    wireBytes,
    fetchMs: +(tFetch - tStart).toFixed(2),
    transcodeMs: +(tDone - tUnpack).toFixed(2),
    totalMs: +(tDone - tStart).toFixed(2),
  }
}
