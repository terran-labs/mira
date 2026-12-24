import * as THREE from 'three/webgpu'
import alpine512Url from '../../assets/terrain/alpine-512.ktx2?url'
import alpine1kUrl from '../../assets/terrain/alpine-1k.ktx2?url'
import { TerrainPackUnusable, type TerrainPbrPackId } from './pbrTerrainPacks'
import { disposeSharedKtx2Loader, getSharedKtx2Loader } from './sharedKtx2Loader'

export interface TerrainPbrPackUrls {
  readonly mobileUrl: string
  readonly desktopUrl: string
}

/**
 * Lazy-imported URL table for compiled biome KTX2 PBR packs (#762).
 * Kept in its own dynamic chunk alongside KTX2Loader so the lobby startup bundle and
 * non-PBR biomes pay zero KTX2Loader bytes and zero asset fetches.
 */
export const TERRAIN_PBR_PACK_URLS: Readonly<Record<TerrainPbrPackId, TerrainPbrPackUrls>> = {
  alpine: {
    mobileUrl: alpine512Url,
    desktopUrl: alpine1kUrl,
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

/** Fetch and Basis-transcode an 8-layer KTX2 PBR terrain pack for the active renderer. */
export async function fetchAndTranscodeTerrainPack(
  packId: TerrainPbrPackId,
  tier: 'mobile' | 'desktop',
  renderer: THREE.WebGPURenderer,
): Promise<TranscodedTerrainPack> {
  const urls = TERRAIN_PBR_PACK_URLS[packId]
  const assetUrl = tier === 'mobile' ? urls.mobileUrl : urls.desktopUrl
  const fullUrl = new URL(assetUrl, window.location.origin).href
  const pathname = new URL(fullUrl).pathname
  const loader = getSharedKtx2Loader(renderer)

  const tStart = performance.now()
  const download = async () => {
    const resp = await fetch(fullUrl)
    if (!resp.ok) throw new Error(`KTX2 terrain pack ${pathname} returned ${resp.status}`)
    return resp.arrayBuffer()
  }
  // The decoder is two files of its own. KTX2Loader keeps a failed download of them for good, so a
  // loader that could not get them is thrown away and the next try starts with a new one (#1008).
  const [buf] = await Promise.all([download(), loader.init()]).catch(error => {
    disposeSharedKtx2Loader()
    throw error
  })
  const wireBytes = buf.byteLength
  const tFetch = performance.now()
  const texture = await new Promise<THREE.CompressedArrayTexture>((resolve, reject) => {
    loader.parse(buf, (t) => resolve(t as THREE.CompressedArrayTexture),
      error => reject(new TerrainPackUnusable(`KTX2 terrain pack ${pathname} could not be decoded: ${String(error)}`)))
  })
  const tDone = performance.now()
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.magFilter = THREE.LinearFilter
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.anisotropy = tier === 'mobile' ? 4 : 8
  texture.colorSpace = THREE.NoColorSpace
  texture.needsUpdate = true
  return {
    texture,
    url: pathname,
    wireBytes,
    fetchMs: +(tFetch - tStart).toFixed(2),
    transcodeMs: +(tDone - tFetch).toFixed(2),
    totalMs: +(tDone - tStart).toFixed(2),
  }
}
