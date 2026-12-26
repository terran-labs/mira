import * as THREE from 'three/webgpu'
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js'
import { showroomSourcesOf } from '../../vehicles/skins/showroom'
import { mergedSurfaces } from '../../vehicles/skins/mergeStatic'

/**
 * Convert a Mira procedural Three.js material (including showroom roles) into a standard
 * glTF 2.0 PBR MeshPhysicalMaterial so ThreeRT's native Metal path tracer renders exact
 * metallic clearcoat, matte vulcanized rubber tyres, mirror chrome, refractive glass, and
 * physical HDR emissives (KHR_materials_transmission / ior / emissive_strength).
 */
function toGlbMaterial(mat: THREE.Material, hasVertexColors: boolean): THREE.MeshPhysicalMaterial {
  const std = mat as THREE.MeshPhysicalMaterial
  const role = mat.userData?.showroom as string | undefined
  const color = std.color && typeof std.color.r === 'number'
    ? std.color.clone()
    : new THREE.Color(0.7, 0.7, 0.7)

  let roughness = typeof std.roughness === 'number' ? std.roughness : 0.5
  let metalness = typeof std.metalness === 'number' ? std.metalness : 0.0
  let clearcoat = typeof std.clearcoat === 'number' ? std.clearcoat : 0.0
  let clearcoatRoughness = typeof std.clearcoatRoughness === 'number' ? std.clearcoatRoughness : 0.04
  let transmission = typeof std.transmission === 'number' ? std.transmission : 0.0
  let ior = typeof std.ior === 'number' ? std.ior : 1.5
  let opacity = typeof mat.opacity === 'number' ? mat.opacity : 1.0
  let transparent = Boolean(mat.transparent)
  const emissive = std.emissive && typeof std.emissive.r === 'number'
    ? std.emissive.clone()
    : new THREE.Color(0, 0, 0)
  let emissiveIntensity = typeof std.emissiveIntensity === 'number' ? std.emissiveIntensity : 0

  const isPaintHeuristic = !role && metalness >= 0.15 && roughness <= 0.55 &&
    (color.r + color.g + color.b) > 0.25 && opacity >= 0.99 && emissiveIntensity <= 0.01

  if (role === 'paint' || isPaintHeuristic) {
    const isMetallic = mat.userData?.metallicPaint === true || metalness >= 0.45
    metalness = isMetallic ? Math.max(metalness, 0.72) : Math.max(metalness, 0.34)
    roughness = isMetallic ? Math.min(roughness, 0.20) : Math.min(roughness, 0.24)
    clearcoat = 1.0
    clearcoatRoughness = 0.025
  } else if (role === 'chrome') {
    metalness = 0.98
    roughness = 0.06
  } else if (role === 'glass' || role === 'canopy') {
    transmission = 0.92
    roughness = 0.03
    metalness = 0.0
    ior = 1.52
    opacity = 1.0
    transparent = false
    color.setRGB(Math.max(0.58, color.r), Math.max(0.76, color.g), Math.max(0.88, color.b))
    emissiveIntensity = Math.min(emissiveIntensity, 0.05)
  } else if (role === 'tyre' || role === 'track' || mat.userData?.tyrePalette === true) {
    metalness = 0.0
    roughness = 0.88
    if (color.r > 0.85 && color.g > 0.85 && color.b > 0.85) color.setHex(0x1b1d22)
  } else if (role === 'lamp' || role === 'glow') {
    if (emissive.r + emissive.g + emissive.b < 0.01) emissive.copy(color)
    // Native ThreeRT physical sky operates in nits (~10k-90k lux sun -> emissives need ~300-900 nits to glow crisply).
    emissiveIntensity = Math.max(emissiveIntensity * 45, role === 'lamp' ? 650 : 320)
  } else if (transparent && opacity < 0.92 && transmission === 0) {
    transmission = Math.max(0.78, 1.0 - opacity * 0.5)
    roughness = Math.min(roughness, 0.06)
    ior = 1.5
    opacity = 1.0
    transparent = false
  } else if (emissiveIntensity > 0.1 && (emissive.r + emissive.g + emissive.b) > 0.01) {
    emissiveIntensity = Math.max(emissiveIntensity * 40, 220)
  }

  return new THREE.MeshPhysicalMaterial({
    name: mat.name || role || 'mira_mat',
    color,
    roughness: Math.max(0.02, Math.min(1, roughness)),
    metalness: Math.max(0, Math.min(1, metalness)),
    clearcoat,
    clearcoatRoughness,
    transmission,
    ior,
    emissive,
    emissiveIntensity,
    opacity,
    transparent,
    vertexColors: hasVertexColors,
    side: mat.side,
  })
}

function buildCleanGeometry(geo: THREE.BufferGeometry, triIndices: Uint32Array): THREE.BufferGeometry {
  const pos = geo.getAttribute('position')
  const norm = geo.getAttribute('normal')
  const col = geo.getAttribute('color')
  const uv = geo.getAttribute('uv')
  const remap = new Map<number, number>()
  const newIdx = new Uint32Array(triIndices.length)
  const verts: number[] = []
  for (let i = 0; i < triIndices.length; i++) {
    const oldV = triIndices[i]
    let nv = remap.get(oldV)
    if (nv === undefined) {
      nv = verts.length
      remap.set(oldV, nv)
      verts.push(oldV)
    }
    newIdx[i] = nv
  }
  const n = verts.length
  const pArr = new Float32Array(n * 3)
  const nArr = norm ? new Float32Array(n * 3) : null
  const cArr = col ? new Float32Array(n * 3) : null
  const uArr = uv ? new Float32Array(n * 2) : null
  for (let i = 0; i < n; i++) {
    const v = verts[i]
    pArr[i * 3] = pos.getX(v); pArr[i * 3 + 1] = pos.getY(v); pArr[i * 3 + 2] = pos.getZ(v)
    if (nArr && norm) { nArr[i * 3] = norm.getX(v); nArr[i * 3 + 1] = norm.getY(v); nArr[i * 3 + 2] = norm.getZ(v) }
    if (cArr && col) { cArr[i * 3] = col.getX(v); cArr[i * 3 + 1] = col.getY(v); cArr[i * 3 + 2] = col.getZ(v) }
    if (uArr && uv) { uArr[i * 2] = uv.getX(v); uArr[i * 2 + 1] = uv.getY(v) }
  }
  const out = new THREE.BufferGeometry()
  out.setAttribute('position', new THREE.BufferAttribute(pArr, 3))
  if (nArr) out.setAttribute('normal', new THREE.BufferAttribute(nArr, 3))
  else out.computeVertexNormals()
  if (cArr) out.setAttribute('color', new THREE.BufferAttribute(cArr, 3))
  if (uArr) out.setAttribute('uv', new THREE.BufferAttribute(uArr, 2))
  out.setIndex(new THREE.BufferAttribute(newIdx, 1))
  return out
}

function splitByMaterial(
  geo: THREE.BufferGeometry,
  mats: readonly THREE.Material[],
  useSurfaceId: boolean,
): { geo: THREE.BufferGeometry; mat: THREE.MeshPhysicalMaterial }[] {
  const pos = geo.getAttribute('position')
  if (!pos || pos.count === 0) return []
  const hasCol = Boolean(geo.getAttribute('color'))
  const idx = geo.getIndex()
  const count = idx ? idx.count : pos.count
  const triCount = (count / 3) | 0
  if (triCount === 0) return []

  const readIdx = (k: number) => (idx ? idx.getX(k) : k)
  const buckets = new Map<number, number[]>()
  const surfaceIdAttr = useSurfaceId ? geo.getAttribute('surfaceId') : undefined

  if (surfaceIdAttr && mats.length > 1) {
    const maxMat = mats.length - 1
    for (let t = 0; t < triCount; t++) {
      const a = readIdx(t * 3), b = readIdx(t * 3 + 1), c = readIdx(t * 3 + 2)
      const sid = Math.max(0, Math.min(maxMat, Math.round(surfaceIdAttr.getX(a))))
      let arr = buckets.get(sid)
      if (!arr) { arr = []; buckets.set(sid, arr) }
      arr.push(a, b, c)
    }
  } else if (mats.length > 1 && geo.groups.length > 0) {
    for (const g of geo.groups) {
      const mIdx = Math.max(0, Math.min(mats.length - 1, g.materialIndex ?? 0))
      let arr = buckets.get(mIdx)
      if (!arr) { arr = []; buckets.set(mIdx, arr) }
      const end = Math.min(count, g.start + g.count)
      for (let k = g.start; k + 2 < end; k += 3) arr.push(readIdx(k), readIdx(k + 1), readIdx(k + 2))
    }
  } else {
    const arr: number[] = []
    for (let k = 0; k + 2 < count; k += 3) arr.push(readIdx(k), readIdx(k + 1), readIdx(k + 2))
    buckets.set(0, arr)
  }

  const parts: { geo: THREE.BufferGeometry; mat: THREE.MeshPhysicalMaterial }[] = []
  for (const [mIdx, arr] of buckets) {
    if (arr.length < 3) continue
    parts.push({
      geo: buildCleanGeometry(geo, new Uint32Array(arr)),
      mat: toGlbMaterial(mats[mIdx] ?? mats[0], hasCol),
    })
  }
  return parts
}

/**
 * Export a Mira Object3D subtree (vehicle or procedural environment) into a self-contained
 * glTF 2.0 `.glb` binary with unpacked physical PBR materials and flattened instanced meshes.
 */
export async function exportObjectToGlb(
  root: THREE.Object3D,
  skipPredicate?: (obj: THREE.Object3D) => boolean,
): Promise<Uint8Array> {
  root.updateMatrixWorld(true)
  const invRoot = new THREE.Matrix4().copy(root.matrixWorld).invert()
  const outGroup = new THREE.Group()
  const tmpM = new THREE.Matrix4()
  const instM = new THREE.Matrix4()

  const visit = (obj: THREE.Object3D, parentVisible: boolean) => {
    if (!parentVisible || !obj.visible || obj.userData?.rtSkip === true) return
    if (skipPredicate?.(obj)) return

    if ((obj as THREE.InstancedMesh).isInstancedMesh) {
      const im = obj as THREE.InstancedMesh
      const rawMats = Array.isArray(im.material) ? im.material : [im.material]
      if (rawMats.length === 1 && (rawMats[0].blending === THREE.AdditiveBlending || /plume|flame|exhaust|halo|beam/i.test(im.name))) {
        return
      }
      const showroomSources = showroomSourcesOf(im) ??
        (!Array.isArray(im.material) ? mergedSurfaces.get(im.material) : undefined)
      const mats = showroomSources && showroomSources.length > 0 ? showroomSources : rawMats
      const parts = splitByMaterial(im.geometry, mats, Boolean(im.geometry.getAttribute('surfaceId')))
      const cnt = Math.min(im.count, im.instanceMatrix.count)
      for (let i = 0; i < cnt; i++) {
        im.getMatrixAt(i, instM)
        tmpM.copy(invRoot).multiply(im.matrixWorld).multiply(instM)
        for (const p of parts) {
          const m = new THREE.Mesh(p.geo, p.mat)
          m.matrixAutoUpdate = false
          m.matrix.copy(tmpM)
          outGroup.add(m)
        }
      }
    } else if ((obj as THREE.Mesh).isMesh) {
      const mesh = obj as THREE.Mesh
      const rawMats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
      const isFxFlame = rawMats.length === 1 && (
        rawMats[0].blending === THREE.AdditiveBlending ||
        (rawMats[0].transparent && rawMats[0].depthWrite === false && !rawMats[0].userData?.showroom &&
          (rawMats[0].opacity <= 0.05 || /flame|exhaust|plume|jet|thruster|glow|aura|halo|beam/i.test(mesh.name)))
      )
      if (!isFxFlame) {
        const showroomSources = showroomSourcesOf(mesh) ??
          (!Array.isArray(mesh.material) ? mergedSurfaces.get(mesh.material) : undefined)
        const mats = showroomSources && showroomSources.length > 0 ? showroomSources : rawMats
        const parts = splitByMaterial(mesh.geometry, mats, Boolean(mesh.geometry.getAttribute('surfaceId')))
        tmpM.copy(invRoot).multiply(mesh.matrixWorld)
        for (const p of parts) {
          const m = new THREE.Mesh(p.geo, p.mat)
          m.matrixAutoUpdate = false
          m.matrix.copy(tmpM)
          outGroup.add(m)
        }
      }
    }

    for (const c of obj.children) visit(c, true)
  }

  visit(root, true)
  const exporter = new GLTFExporter()
  const ab = (await exporter.parseAsync(outGroup, { binary: true })) as ArrayBuffer
  return new Uint8Array(ab)
}
