import { WingTipAnchors } from './wingTips'
import * as THREE from 'three/webgpu'
import { markSharedGeometry, mergeStatic, mergedMaterial, mergedSurfaces } from './mergeStatic'
import { setRole } from './showroom'

import { BUGGY_TYRE_PROFILE, BUGGY_TYRE_SEGMENTS } from './buggyTread'
import { foil, study } from '../buggygen/study'

/** The approved smooth tyre profile, generated in the wheel frame with axle along X.
 * Same dimensions and chrome ring as the lab study; the shared tyre role supplies tread.
 */
export function smoothBuggyWheel(segments = BUGGY_TYRE_SEGMENTS): THREE.Group {
  const group = new THREE.Group()
  const revolve = (profile: number[][], material: THREE.MeshStandardMaterial) => {
    const positions: number[] = [], indices: number[] = []
    for (let i = 0; i < segments; i++) {
      const angle = i * Math.PI * 2 / segments
      for (const [x, r] of profile) positions.push(x, r * Math.cos(angle), r * Math.sin(angle))
    }
    const n = profile.length
    for (let i = 0; i < segments; i++) for (let j = 0; j < n - 1; j++) {
      const a = i * n + j, b = ((i + 1) % segments) * n + j
      indices.push(a, b + 1, a + 1, a, b, b + 1)
    }
    const g = new THREE.BufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)); g.setIndex(indices)
    g.computeVertexNormals()
    const mesh = new THREE.Mesh(g, material)
    mesh.castShadow = mesh.receiveShadow = true
    group.add(mesh)
  }
  revolve(BUGGY_TYRE_PROFILE,
    setRole(new THREE.MeshStandardMaterial({ color: 0x171b20 }), 'tyre'))
  revolve([[.2, .4], [.19, .345], [-.19, .345], [-.2, .4]],
    setRole(new THREE.MeshStandardMaterial({ color: 0xc4ccd6 }), 'chrome'))
  mergeStatic(group, true)
  return group
}

/** Authored silhouette sections: z, half width, bottom and shoulder height.
 * Keeps the Box arm's broad fenders, pinched waist and raised tail at distance.
 */
const BODY_SECTIONS = [
  [-1.95, .38, .18, .4], [-1.65, .83, .02, .48], [-1.25, .94, -.06, .63],
  [-.65, .7, .02, .7], [.35, .7, .02, .76], [1.3, .94, -.06, .66],
  [1.8, .75, .18, .6], [2.05, .43, .35, .56],
]

/** A closed, bevelled loft. Section vertices deliberately describe the silhouette, not a
 * decimation of the close mesh. Broad fenders and lamps retain the defining features at distance.
 */
function hull(sections: number[][]): THREE.BufferGeometry {
  const positions: number[] = [], indices: number[] = []
  for (let si = 0; si < sections.length; si++) {
    const s = sections[si], z = s[0], width = s[1], bottom = s[2], top = s[3]
    const bevel = Math.min(.1, (top - bottom) * .25)
    const w72 = width * .72
    positions.push(
      -w72, bottom, z,
      w72, bottom, z,
      width, bottom + bevel, z,
      width, top - bevel, z,
      w72, top, z,
      -w72, top, z,
      -width, top - bevel, z,
      -width, bottom + bevel, z,
    )
  }
  for (let k = 0; k < sections.length - 1; k++) for (let j = 0; j < 8; j++) {
    const a = k * 8 + j, b = k * 8 + (j + 1) % 8
    indices.push(a, b, b + 8, a, b + 8, a + 8)
  }
  for (let j = 1; j < 7; j++) {
    indices.push(0, j + 1, j)
    const end = (sections.length - 1) * 8
    indices.push(end, end + j, end + j + 1)
  }
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3)); g.setIndex(indices)
  g.computeVertexNormals()
  return g
}

type DistantSurfaceKind = 'paint' | 'accent' | 'chrome' | 'lamp' | 'rubber' | 'wing'

interface CachedDistantBodyTemplate {
  /** Shared pre-folded (`wingAmount = 0`) merged geometry; never disposed by a single skin. */
  foldedGeometry: THREE.BufferGeometry
  /** Unfolded merged vertex positions used when a buggy deploys its flight wings at distance. */
  basePositions: Float32Array
  /** Indices of wing vertices inside the merged geometry. */
  wingVertices: readonly number[]
  /** Ordered surface kinds matching the merged `surfaceId` attribute. */
  surfaceKinds: DistantSurfaceKind[]
  span: number
}

const distantBodyCache: [CachedDistantBodyTemplate | undefined, CachedDistantBodyTemplate | undefined] = [undefined, undefined]

function createDistantSurfaceMaterial(kind: DistantSurfaceKind, body: THREE.Color, accent: THREE.Color): THREE.MeshStandardMaterial {
  if (kind === 'paint') {
    const m = setRole(new THREE.MeshStandardMaterial({ color: body }), 'paint')
    m.color = body
    return m
  }
  if (kind === 'accent') {
    const m = setRole(new THREE.MeshStandardMaterial({ color: accent }), 'accent')
    m.color = accent
    return m
  }
  if (kind === 'chrome') return setRole(new THREE.MeshStandardMaterial({ color: 0xc4ccd6 }), 'chrome')
  if (kind === 'lamp') return setRole(new THREE.MeshStandardMaterial({ color: 0x660000, emissive: 0x990000 }), 'lamp')
  if (kind === 'rubber') {
    // Distant LOD2 wheels (> 30-60 m away) where tyre tread bump is sub-pixel: tag as trim with
    // noScales so farBody merges into the shared merged16|p showroom pipeline instead of compiling
    // a dedicated unpooled tyre-bump variant (#151).
    const m = setRole(new THREE.MeshStandardMaterial({ color: 0x171b20, roughness: 0.92 }), 'trim')
    m.userData.noScales = true
    return m
  }
  const m = setRole(new THREE.MeshStandardMaterial({ color: accent }), 'accent')
  m.name = 'Buggy flight wing'
  m.color = accent
  return m
}

function getDistantBodyTemplate(far: boolean): CachedDistantBodyTemplate {
  const slot = far ? 1 : 0
  const cached = distantBodyCache[slot]
  if (cached) return cached

  const root = new THREE.Group()
  const tag = (m: THREE.MeshStandardMaterial, kind: DistantSurfaceKind) => { m.userData.distantKind = kind; return m }
  const paint = tag(setRole(new THREE.MeshStandardMaterial({ color: 0xffffff }), 'paint'), 'paint')
  const stripe = tag(setRole(new THREE.MeshStandardMaterial({ color: 0xffffff }), 'accent'), 'accent')
  const add = (geometry: THREE.BufferGeometry, material: THREE.MeshStandardMaterial) => {
    const m = new THREE.Mesh(geometry, material); m.castShadow = m.receiveShadow = true; root.add(m); return m
  }
  const profile = study
  const sections = profile ? BODY_SECTIONS.map(([z, w, bottom, top]) => [
    z, Math.abs(z) < .8 ? .88 + profile.flare : w, bottom,
    top + (z === 1.3 ? profile.shoulder : z === -1.25 ? .65 * profile.shoulder : 0),
  ]) : BODY_SECTIONS
  add(hull(sections), paint)
  // The raised rear wing has daylight under it, rather than filling the gap with bodywork.
  if (study) {
    const blade = new THREE.BoxGeometry(1.38, .05, .5, 6)
    const p = blade.attributes.position
    for (let i = 0; i < p.count; i++) {
      const [x, y, z] = foil(p.getX(i), .968 + p.getY(i) + .12 * p.getZ(i), 1.795 + p.getZ(i))
      p.setXYZ(i, x, y, z)
    }
    blade.computeVertexNormals()
    add(blade, paint)
    for (const side of [-1, 1]) {
      const [x, y, z] = foil(side * .62, .97, 1.78)
      add(new THREE.BoxGeometry(.1, y - .56, .16).translate(x, (y + .56) / 2, z), paint)
    }
    // A thin ribbon following the deck leaves the budget for the cambered blade.
    const vertices: number[] = [], faces: number[] = []
    for (const [z, , , top] of sections) {
      const i = vertices.length / 3
      vertices.push(-study.stripe, top + .006, z, study.stripe, top + .006, z)
      if (i) faces.push(i - 2, i, i - 1, i - 1, i, i + 1)
    }
    const ribbon = new THREE.BufferGeometry()
    ribbon.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3))
    ribbon.setIndex(faces)
    ribbon.computeVertexNormals()
    add(ribbon, stripe)
  } else {
    add(new THREE.BoxGeometry(1.5, .06, .38).translate(0, .98, 1.7), paint)
    for (const x of [-.62, .62]) add(new THREE.BoxGeometry(.1, .38, .16).translate(x, .78, 1.78), paint)
    add(hull(BODY_SECTIONS.map(([z, width, bottom, top]) => [z, Math.min(.18, width * .35), top - .02, top + .006])), stripe)
  }
  // At distance the energy canopy is a solid accent silhouette, sharing the body's draw.
  add(hull([[-.83, .16, .67, .75], [-.4, .48, .67, 1.03], [.5, .49, .7, 1.05], [.9, .22, .7, .78]]), stripe)
  if (!far) {
    const chrome = tag(setRole(new THREE.MeshStandardMaterial({ color: 0xc4ccd6 }), 'chrome'), 'chrome')
    const lamp = tag(setRole(new THREE.MeshStandardMaterial({ color: 0x660000, emissive: 0x990000 }), 'lamp'), 'lamp')
    for (const side of [-1, 1]) {
      add(new THREE.BoxGeometry(.22, .18, .1).translate(side * .62, .35, -1.7), chrome)
      add(new THREE.BoxGeometry(.34, .045, .035).translate(side * .48, .53, 1.88), lamp)
    }
  } else {
    const rubber = tag(setRole(new THREE.MeshStandardMaterial({ color: 0x171b20, roughness: 0.92 }), 'trim'), 'rubber')
    rubber.userData.noScales = true
    for (const x of [-1.1, 1.1]) for (const z of [-1.3, 1.3]) {
      add(new THREE.CylinderGeometry(.52, .52, .49, 6).rotateZ(Math.PI / 2).translate(x, -.2, z), rubber)
    }
  }
  // Wings share the silhouette draw. Their vertices collapse when flight mode is off.
  const wingMaterial = tag(setRole(new THREE.MeshStandardMaterial({ color: 0xffffff }), 'accent'), 'wing')
  wingMaterial.name = 'Buggy flight wing'
  const wing = new THREE.BufferGeometry()
  // Convex outline of the original Wings mesh after the skin's X/Y rotations, metres.
  // Keeping the actual 15.95 m span avoids a silhouette jump at the detail boundaries.
  const outline = [[0, -5.3277035], [3.2587297, -3.3822129], [6.5870457, -1.2646298],
    [7.8030319, .0414629], [7.9728508, 1.4176917], [7.8038759, 2.7654877],
    [6.6181126, 3.6556544], [0, 5.2133784]]
  const vertices: number[] = []
  for (const side of [-1, 1]) for (const top of [false, true]) for (let i = 1; i < outline.length - 1; i++) {
    const order = (side > 0) === top ? [0, i + 1, i] : [0, i, i + 1]
    for (const j of order) vertices.push(side * outline[j][0], top ? .15 : .14, outline[j][1])
  }
  wing.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3)); wing.computeVertexNormals()
  add(wing, wingMaterial)
  mergeStatic(root, true)

  const mesh = root.children[0] as THREE.Mesh
  const mat = mesh.material as THREE.Material
  const sources = mergedSurfaces.get(mat)!
  const surfaceKinds = sources.map(s => s.userData.distantKind as DistantSurfaceKind)
  const wingId = surfaceKinds.indexOf('wing')
  const geometry = mesh.geometry
  const pos = geometry.getAttribute('position'), ids = geometry.getAttribute('surfaceId')
  const basePositions = new Float32Array(pos.array)
  const wingVertices: number[] = []
  for (let i = 0; i < pos.count; i++) if (ids.getX(i) === wingId) wingVertices.push(i)
  const posArr = pos.array as Float32Array
  for (let k = 0; k < wingVertices.length; k++) {
    const off = wingVertices[k] * 3
    posArr[off] = 0; posArr[off + 1] = 0; posArr[off + 2] = 0
  }
  pos.needsUpdate = true
  geometry.computeBoundingSphere()
  geometry.computeBoundingBox()
  markSharedGeometry(geometry)
  mat.dispose()
  for (const s of sources) s.dispose()

  const tpl: CachedDistantBodyTemplate = {
    foldedGeometry: geometry,
    basePositions,
    wingVertices,
    surfaceKinds,
    span: Math.max(...outline.map(([x]) => x)),
  }
  distantBodyCache[slot] = tpl
  return tpl
}

export function distantBuggyBody(body: THREE.Color, accent: THREE.Color, far: boolean): THREE.Group {
  const tpl = getDistantBodyTemplate(far)
  const root = new THREE.Group()
  // Keep Color identities live through mergedMaterial, just like the imported near body.
  // Clone only the cached pre-folded BufferGeometry (skips hull/Box/Cylinder/mergeStatic
  // rebuilds while keeping each buggy's deformable wing position buffer independent).
  const geometry = tpl.foldedGeometry.clone()
  const materials = tpl.surfaceKinds.map(kind => createDistantSurfaceMaterial(kind, body, accent))
  const mesh = new THREE.Mesh(geometry, mergedMaterial(materials))
  mesh.name = 'Merged static surfaces'
  mesh.castShadow = mesh.receiveShadow = true
  root.add(mesh)
  root.userData.wingTips = new WingTipAnchors(mesh, tpl.wingVertices)
  const { basePositions: base, wingVertices, span } = tpl
  const pos = geometry.getAttribute('position') as THREE.BufferAttribute
  const posArr = pos.array as Float32Array
  let scanEnabled = false
  let wingAmount = 0
  root.userData.setWings = (amount: number, scan = false) => {
    if (amount === wingAmount && scan === scanEnabled) return
    scanEnabled = scan
    wingAmount = amount
    const maxReach = span * amount
    const minReach = -maxReach
    const yScale = scan && amount > 0 ? 1 : amount
    const showZ = amount > 0
    for (let k = 0; k < wingVertices.length; k++) {
      const off = wingVertices[k] * 3
      const x = base[off]
      posArr[off] = scan ? (x < minReach ? minReach : x > maxReach ? maxReach : x) : x * amount
      posArr[off + 1] = base[off + 1] * yScale
      posArr[off + 2] = showZ ? base[off + 2] : 0
    }
    pos.needsUpdate = true; geometry.computeBoundingSphere(); geometry.computeBoundingBox()
  }
  root.name = far ? 'Box arm silhouette' : 'Box arm mid body'
  return root
}

/** Low-detail box arm and damper in the same hub-to-mount frame as the close suspension. */
export function distantBuggyArm(): THREE.Mesh {
  const root = new THREE.Group()
  root.add(new THREE.Mesh(new THREE.BoxGeometry(.42, .8, .12).translate(0, .4, .02),
    setRole(new THREE.MeshStandardMaterial({ color: 0x23272d }), 'frame')))
  root.add(new THREE.Mesh(new THREE.CylinderGeometry(.065, .065, .54, 6).rotateX(-.45).translate(0, .32, -.12),
    setRole(new THREE.MeshStandardMaterial({ color: 0xc4ccd6 }), 'chrome')))
  mergeStatic(root, true)
  return root.children[0] as THREE.Mesh
}
