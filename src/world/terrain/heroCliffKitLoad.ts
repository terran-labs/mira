import * as THREE from 'three/webgpu'
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js'
import alpineFaceLod0Url from '../../assets/terrain/cliffs/alpine-cliff-face.glb?url'
import alpineWingLod0Url from '../../assets/terrain/cliffs/alpine-cliff-wing.glb?url'
import alpineFaceLod1Url from '../../assets/terrain/cliffs/alpine-cliff-face-lod1.glb?url'
import alpineWingLod1Url from '../../assets/terrain/cliffs/alpine-cliff-wing-lod1.glb?url'
import alpineCliffMapsUrl from '../../assets/terrain/cliffs/alpine-cliff-maps.ktx2?url'
import { loadMeshoptGlb } from '../../vehicles/skins/meshoptGlb'
import type { HeroCliffKitId } from './heroCliffKit'

export interface HeroCliffKitUrls {
  readonly faceLod0Url: string
  readonly wingLod0Url: string
  readonly faceLod1Url: string
  readonly wingLod1Url: string
  readonly mapsKtx2Url: string
}

/**
 * Lazy-imported URL table for biome Hero Cliff Kits (#762).
 * Isolated inside this dynamic chunk alongside KTX2Loader + meshopt decoder so the lobby
 * startup bundle and non-cliff biomes pay zero loader bytes and make zero network requests.
 */
export const HERO_CLIFF_KIT_URLS: Readonly<Record<HeroCliffKitId, HeroCliffKitUrls>> = {
  alpine: {
    faceLod0Url: alpineFaceLod0Url,
    wingLod0Url: alpineWingLod0Url,
    faceLod1Url: alpineFaceLod1Url,
    wingLod1Url: alpineWingLod1Url,
    mapsKtx2Url: alpineCliffMapsUrl,
  },
}

export interface DecodedHeroCliffKit {
  readonly id: HeroCliffKitId
  readonly tier: 'mobile' | 'desktop'
  readonly faceGeo: THREE.BufferGeometry
  readonly wingGeo: THREE.BufferGeometry
  readonly mapsTexture: THREE.CompressedArrayTexture
  readonly faceTris: number
  readonly wingTris: number
  readonly wireBytes: number
  readonly totalMs: number
}

function unpackToFloat32(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute): THREE.BufferAttribute {
  const count = attr.count
  const itemSize = attr.itemSize
  const out = new Float32Array(count * itemSize)
  for (let i = 0; i < count; i++) {
    const o = i * itemSize
    out[o] = attr.getX(i)
    if (itemSize > 1) out[o + 1] = attr.getY(i)
    if (itemSize > 2) out[o + 2] = attr.getZ(i)
    if (itemSize > 3) out[o + 3] = attr.getW(i)
  }
  return new THREE.BufferAttribute(out, itemSize)
}

/** Extract and bake quantized GLB node transform into Float32 normalized [-1..1] x [-0.50..1.00] local space. */
export function extractNormalizedCliffGeometry(scene: THREE.Object3D, label: string): { geo: THREE.BufferGeometry; tris: number } {
  scene.updateMatrixWorld(true)
  let mesh: THREE.Mesh | null = null
  scene.traverse((obj) => {
    if (!mesh && obj instanceof THREE.Mesh && obj.geometry) mesh = obj
  })
  if (!mesh) throw new Error(`heroCliffKit: no mesh found in ${label}`)
  const m = mesh as THREE.Mesh
  const geo = m.geometry.clone()
  // Unpack quantized integer/interleaved attributes into Float32 before baking gltfpack's
  // quantization node transform (applyMatrix4 on a Uint16 position buffer clamps negatives to 0!).
  for (const name of ['position', 'normal', 'uv', 'tangent'] as const) {
    const a = geo.getAttribute(name)
    if (a && !(a instanceof THREE.BufferAttribute && a.array instanceof Float32Array)) {
      geo.setAttribute(name, unpackToFloat32(a))
    }
  }
  geo.applyMatrix4(m.matrixWorld)
  if (!geo.getAttribute('normal')) geo.computeVertexNormals()
  if (geo.index && geo.getAttribute('uv') && !geo.getAttribute('tangent')) geo.computeTangents()
  geo.computeBoundingBox()
  geo.computeBoundingSphere()
  const tris = Math.round((geo.index ? geo.index.count : geo.getAttribute('position').count) / 3)
  return { geo, tris }
}

async function fetchKtx2Array(
  assetUrl: string,
  tier: 'mobile' | 'desktop',
  renderer: THREE.WebGPURenderer,
): Promise<{ texture: THREE.CompressedArrayTexture; wireBytes: number }> {
  const fullUrl = new URL(assetUrl, window.location.origin).href
  const pathname = new URL(fullUrl).pathname
  const loader = new KTX2Loader()
  loader.setTranscoderPath(`${window.location.origin}/assets/terrain/basis/`)
  loader.detectSupport(renderer)
  try {
    const resp = await fetch(fullUrl)
    if (!resp.ok) throw new Error(`heroCliffKit: ${pathname} returned ${resp.status}`)
    const buf = await resp.arrayBuffer()
    const texture = await new Promise<THREE.CompressedArrayTexture>((resolve, reject) => {
      loader.parse(buf, (t) => resolve(t as THREE.CompressedArrayTexture), reject)
    })
    texture.wrapS = THREE.ClampToEdgeWrapping
    texture.wrapT = THREE.ClampToEdgeWrapping
    texture.flipY = false
    texture.magFilter = THREE.LinearFilter
    texture.minFilter = THREE.LinearMipmapLinearFilter
    texture.anisotropy = tier === 'mobile' ? 4 : 8
    texture.colorSpace = THREE.NoColorSpace
    texture.needsUpdate = true
    return { texture, wireBytes: buf.byteLength }
  } finally {
    loader.dispose()
  }
}

/** Lazily fetch, meshopt-decode, and Basis-transcode a biome Hero Cliff Kit. */
export async function fetchAndDecodeHeroCliffKit(
  kitId: HeroCliffKitId,
  tier: 'mobile' | 'desktop',
  renderer: THREE.WebGPURenderer,
): Promise<DecodedHeroCliffKit> {
  const urls = HERO_CLIFF_KIT_URLS[kitId]
  const faceUrl = tier === 'mobile' ? urls.faceLod1Url : urls.faceLod0Url
  const wingUrl = tier === 'mobile' ? urls.wingLod1Url : urls.wingLod0Url
  const tStart = performance.now()
  const [faceGltf, wingGltf, maps] = await Promise.all([
    loadMeshoptGlb(faceUrl),
    loadMeshoptGlb(wingUrl),
    fetchKtx2Array(urls.mapsKtx2Url, tier, renderer),
  ])
  const face = extractNormalizedCliffGeometry(faceGltf.scene, `${kitId}-face`)
  const wing = extractNormalizedCliffGeometry(wingGltf.scene, `${kitId}-wing`)
  return {
    id: kitId,
    tier,
    faceGeo: face.geo,
    wingGeo: wing.geo,
    mapsTexture: maps.texture,
    faceTris: face.tris,
    wingTris: wing.tris,
    wireBytes: maps.wireBytes,
    totalMs: +(performance.now() - tStart).toFixed(1),
  }
}
