import buggyCage from '../buggygen/cage/cage250'
import { CANOPY_STATIONS, CANOPY_TAIL } from '../buggygen/parts/canopy'
import { WING_COCKPIT_CUTOUT } from '../buggygen/parts/wings'
import { Mesh } from '../buggygen/parts/kit'
import { WingTipAnchors } from './wingTips'
import * as THREE from 'three/webgpu'
import { markSharedGeometry, mergeStatic, mergedMaterial, mergedSurfaces } from './mergeStatic'
import { setRole } from './showroom'
import { skyAccessLight } from '../../world/terrain/caves/skyAccessNodes'

import { BUGGY_TYRE_PROFILE, BUGGY_TYRE_SEGMENTS } from './buggyTread'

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

/** Four sections of the near canopy, sunk into the coarser deck. The crown
 * and plan stay put even though the opaque body draw cannot show the cockpit. */
function distantCanopy(): THREE.BufferGeometry {
  const dome = new Mesh()
  const sections = [4, 6, 8, 10].map(i => {
    const [z, width, base, crown, p, q] = CANOPY_STATIONS[i]
    const foot = base - .065
    return [1, .7, 0, -.7, -1].map(t =>
      dome.vert(width * t, foot + (crown - foot) * (1 - Math.abs(t) ** p) ** q, z))
  })
  const first = CANOPY_STATIONS[0], last = CANOPY_STATIONS[CANOPY_STATIONS.length - 1]
  const nose = dome.vert(0, first[2] - .04, first[0])
  const tail = dome.vert(0, last[2] - .04, CANOPY_TAIL.reach)
  for (let k = 0; k < 4; k++) {
    dome.tri(nose, sections[0][k + 1], sections[0][k])
    dome.tri(tail, sections[3][k], sections[3][k + 1])
  }
  for (let i = 1; i < sections.length; i++) dome.skin(sections[i - 1], sections[i], false)
  return dome.geometry()
}

type DistantSurfaceKind = 'paint' | 'accent' | 'chrome' | 'dome' | 'lamp' | 'rubber' | 'wing'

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
  if (kind === 'dome') {
    // Only the field's tint emits. Keep it linked to the player's accent.
    const m = setRole(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: .6, emissiveIntensity: .04 }), 'trim')
    m.emissive = accent
    return m
  }
  // Match the resting tail light in MiraBuggySkin without importing the skin here.
  if (kind === 'lamp') return setRole(new THREE.MeshStandardMaterial({
    color: 0x400000, emissive: new THREE.Color(6.5, 0, 0)
  }), 'lamp')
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
  const surfaces = new Map<DistantSurfaceKind, THREE.MeshStandardMaterial>()
  const add = (geometry: THREE.BufferGeometry, kind: DistantSurfaceKind) => {
    let material = surfaces.get(kind)
    if (!material) {
      material = createDistantSurfaceMaterial(kind, new THREE.Color(), new THREE.Color())
      material.userData.distantKind = kind
      surfaces.set(kind, material)
    }
    root.add(new THREE.Mesh(geometry, material))
  }

  // The unsubdivided cages already carry the pinched waist, scoop, skid,
  // swept fins and open rear loop. Keep the two painted regions independent.
  const parts = buggyCage.build(far ? 2 : 1)
  if (far) {
    // Smoothing the very sparse cage pulls in both tips. Fit it back between
    // the same nose and tail stations as the four metre near body.
    const bounds = new THREE.Box3()
    for (const { geometry } of parts) {
      geometry.computeBoundingBox()
      bounds.union(geometry.boundingBox!)
    }
    const length = bounds.max.z - bounds.min.z
    for (const { geometry } of parts)
      geometry.translate(0, 0, -bounds.min.z).scale(1, 1, 4 / length).translate(0, 0, -1.95)
  }
  for (const { geometry, role } of parts) {
    // The generator emits the head and tail lenses as separate lamp pieces.
    if (role === 'lamp') add(geometry, geometry.attributes.position.getZ(0) > 0 ? 'lamp' : 'chrome')
    else if (role === 'paint' || role === 'accent' || role === 'chrome') add(geometry, role)
    else add(geometry, 'rubber')
  }
  add(distantCanopy(), 'dome')
  if (far) {
    // Keep daylight through each hub even after the suspension drops away.
    for (const x of [-1.1, 1.1]) for (const z of [-1.3, 1.3]) {
      const wheel = (profile: number[][]) => new THREE.LatheGeometry(
        profile.map(([r, h]) => new THREE.Vector2(r, h)), 6
      ).rotateZ(Math.PI / 2).translate(x, -.2, z)
      add(wheel([[.4, -.2], [.52, -.245], [.52, .245], [.4, .2]]), 'rubber')
      add(wheel([[.4, .2], [.4, -.2]]), 'chrome')
    }
    for (const side of [-1, 1])
      add(new THREE.BoxGeometry(.34, .045, .035).translate(side * .48, .53, 1.88), 'lamp')
  }
  // Wings share the silhouette draw. Their vertices collapse when flight mode is off.
  const wing = new THREE.BufferGeometry()
  // Convex outline of the original Wings mesh after the skin's X/Y rotations, metres.
  // Keeping the actual 15.95 m span and nose/tail reach avoids a silhouette jump at the detail
  // boundaries, while routing around WING_COCKPIT_CUTOUT in 7 triangles per half-wing (28 total
  // vs 24 before) keeps LOD1 <= 2,500 tris and LOD2 <= 500 tris (#2115).
  const outline: [number, number][] = [
    [0, -5.3277035], [6.5870457, -1.2646298], [7.9728508, 1.4176917],
    [6.6181126, 3.6556544], [0, 5.2133784],
  ]
  const { halfWidth: cx, frontZ: fz, backZ: bz } = WING_COCKPIT_CUTOUT
  const pts: [number, number][] = [...outline, [0, fz], [cx, fz], [cx, bz], [0, bz]]
  const halfTris: [number, number, number][] = [
    [0, 5, 6], [0, 6, 1], [6, 2, 1], [6, 7, 2], [7, 3, 2], [7, 4, 3], [7, 8, 4],
  ]
  const vertices: number[] = []
  for (const side of [-1, 1]) for (const top of [false, true]) for (const [a, b, c] of halfTris) {
    const order = (side > 0) === top ? [a, b, c] : [a, c, b]
    for (const j of order) vertices.push(side * pts[j][0], top ? .15 : .14, pts[j][1])
  }
  wing.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3)); wing.computeVertexNormals()
  add(wing, 'wing')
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
  // The opaque proxy sees night fill over its entire surface. Through the
  // full field the driver sees a dark cockpit in front and more rim behind.
  // Match that coverage in the existing palette slot. Headlamps reach full
  // strength before sunset, so follow the sky's actual dusk transition.
  const dome = materials[tpl.surfaceKinds.indexOf('dome')].color
  const eye = new THREE.Vector3(), axis = new THREE.Vector3()
  mesh.onBeforeRender = (_renderer, _scene, camera) => {
    eye.setFromMatrixPosition(camera.matrixWorld).sub(axis.setFromMatrixPosition(mesh.matrixWorld)).normalize()
    const rear = eye.dot(axis.setFromMatrixColumn(mesh.matrixWorld, 2).normalize())
    // Linear reflectance from the front and rear canopy samples at the switch.
    dome.setScalar(THREE.MathUtils.lerp(.85, .23 + .15 * rear, skyAccessLight.night))
  }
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
