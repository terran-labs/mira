/**
 * Shared lazy loader for Option C (#783) build-generated, texture-free,
 * quantized + EXT_meshopt_compression vehicle geometry GLBs.
 *
 * Imports GLTFLoader and three's `meshopt_decoder.module.js` on demand so players who never
 * spawn a hybrid sculpted vehicle download zero decoder or model bytes. Three's decoder embeds
 * an 8.5 KiB base / 12.3 KiB SIMD WebAssembly kernel inline inside its 28.6 KiB raw / 7.6 KiB
 * gzip JS module, so zero separate `.wasm` file or network request ships.
 */
import { BufferAttribute, BufferGeometry, FileLoader, LoaderUtils, type Mesh } from 'three/webgpu'
import type { GLTF, GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { breathe } from '../../core/sliced'

const glbCache = new Map<string, Promise<GLTF>>()
let loaderPromise: Promise<GLTFLoader> | null = null

function getMeshoptGltfLoader(): Promise<GLTFLoader> {
  if (!loaderPromise) {
    loaderPromise = Promise.all([
      import('three/addons/loaders/GLTFLoader.js'),
      import('three/addons/libs/meshopt_decoder.module.js'),
    ]).then(async ([{ GLTFLoader: Loader }, { MeshoptDecoder }]) => {
      await MeshoptDecoder.ready
      const loader = new Loader()
      loader.setMeshoptDecoder(MeshoptDecoder)
      return loader
    }).catch(err => {
      loaderPromise = null
      throw err
    })
  }
  return loaderPromise
}

const files = new Map<string, Promise<ArrayBuffer>>()

/**
 * Fetch one GLB's bytes and the modules that read it, and parse nothing. The next `loadMeshoptGlb` takes them.
 * Resolves once both are here, at once for a model whose bytes were taken already.
 */
export async function downloadMeshoptGlb(url: string): Promise<void> {
  if (!files.has(url) && glbCache.has(url)) return
  await Promise.all([getMeshoptGltfLoader(), bytesOf(url)])
}

function bytesOf(url: string): Promise<ArrayBuffer> {
  let pending = files.get(url)
  if (!pending) {
    const loader = new FileLoader()
    loader.setResponseType('arraybuffer')
    pending = (loader.loadAsync(url) as Promise<ArrayBuffer>).catch(err => {
      files.delete(url)
      throw err
    })
    files.set(url, pending)
  }
  return pending
}

/**
 * Fetch and decode one meshopt-compressed vehicle GLB URL, shared across all instances of that
 * vehicle. Failed fetches are evicted from the cache so a later spawn retries cleanly.
 */
export function loadMeshoptGlb(url: string): Promise<GLTF> {
  let pending = glbCache.get(url)
  if (!pending) {
    pending = Promise.all([getMeshoptGltfLoader(), bytesOf(url)])
      .then(async ([loader, data]) => {
        await breathe()
        // The parsed model is kept, so its bytes need not be.
        files.delete(url)
        return loader.parseAsync(data, LoaderUtils.extractUrlBase(url))
      })
      .catch(err => {
        glbCache.delete(url)
        throw err
      })
    glbCache.set(url, pending)
  }
  return pending
}

/** Prepare a plain source geometry for the stock mount and its static draw packing. */
export function bakeMeshoptGeometry(source: Mesh) {
  const geometry = new BufferGeometry()
  for (const name of ['position', 'normal', 'uv', 'color']) {
    const attr = source.geometry.getAttribute(name)
    if (!attr && (name === 'uv' || name === 'color')) continue
    if (!attr) throw new Error(`Vehicle mesh ${source.name} has no ${name}`)
    // Read normalized quantized attributes before applying the glTF node's decode transform.
    const values = new Float32Array(attr.count * attr.itemSize)
    for (let i = 0; i < attr.count; i++) {
      for (let component = 0; component < attr.itemSize; component++) {
        values[i * attr.itemSize + component] = attr.getComponent(i, component)
      }
    }
    geometry.setAttribute(name, new BufferAttribute(values, attr.itemSize))
  }
  const index = source.geometry.getIndex()
  if (source.matrixWorld.determinant() < 0) {
    const indices = Array.from({ length: index?.count ?? geometry.attributes.position.count },
      (_, i) => index ? index.getX(i) : i)
    for (let i = 0; i < indices.length; i += 3) {
      const b = indices[i + 1]
      indices[i + 1] = indices[i + 2]
      indices[i + 2] = b
    }
    geometry.setIndex(indices)
  } else {
    geometry.setIndex(index?.clone() ?? null)
  }
  return geometry.applyMatrix4(source.matrixWorld)
}

/** Decode an in-memory meshopt-compressed GLB buffer (for tests and offline verification). */
export async function parseMeshoptGlb(data: ArrayBuffer | Uint8Array): Promise<GLTF> {
  const loader = await getMeshoptGltfLoader()
  let buffer: ArrayBuffer
  if (data instanceof Uint8Array) {
    const copy = new Uint8Array(data.byteLength)
    copy.set(data)
    buffer = copy.buffer
  } else {
    buffer = data
  }
  return loader.parseAsync(buffer, '')
}
