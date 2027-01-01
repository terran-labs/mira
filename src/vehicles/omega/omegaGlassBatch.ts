import * as T from 'three/webgpu'
import { REAR_GLASS_WIPER_Y, SIDE_GLASS_FOOT_Y } from './omegaGlb'

function vertex() {
  return { p: new T.Vector3(), n: new T.Vector3(), uv: new T.Vector2() }
}

/** Group triangles sharing an edge even when the source duplicates vertices at normal or UV seams. */
function paneIndices(geometry: T.BufferGeometry): number[][] {
  const { position } = geometry.attributes
  const count = geometry.index?.count ?? position.count
  const positions = new Map<string, number>()
  const vertexIds = Array.from({ length: position.count }, (_, i) => {
    const key = `${position.getX(i)},${position.getY(i)},${position.getZ(i)}`
    if (!positions.has(key)) positions.set(key, positions.size)
    return positions.get(key)!
  })
  const corners = Array.from({ length: count }, (_, i) => geometry.index?.getX(i) ?? i)
  const parents = Array.from({ length: count / 3 }, (_, i) => i)
  const edges = new Map<string, number>()
  function representative(face: number): number {
    while (parents[face] !== face) {
      parents[face] = parents[parents[face]]
      face = parents[face]
    }
    return face
  }
  for (let face = 0; face < parents.length; face++) {
    for (let corner = 0; corner < 3; corner++) {
      const a = vertexIds[corners[3 * face + corner]]
      const b = vertexIds[corners[3 * face + (corner + 1) % 3]]
      if (a === b) continue
      const key = a < b ? `${a},${b}` : `${b},${a}`
      const previous = edges.get(key)
      if (previous === undefined) edges.set(key, face)
      else parents[representative(face)] = representative(previous)
    }
  }
  const panes = new Map<number, number[]>()
  for (let face = 0; face < parents.length; face++) {
    const key = representative(face)
    let pane = panes.get(key)
    if (!pane) panes.set(key, pane = [])
    pane.push(corners[3 * face], corners[3 * face + 1], corners[3 * face + 2])
  }
  return [...panes.values()]
}

function paneSource(root: T.Group, source: T.Mesh, planeY?: number) {
  const geometry = source.geometry as T.BufferGeometry
  let normal = geometry.attributes.normal
  if (!normal) {
    // Compute missing normals without touching cached source geometry.
    const scratch = new T.BufferGeometry()
    scratch.setAttribute('position', geometry.attributes.position)
    scratch.setIndex(geometry.index)
    scratch.computeVertexNormals()
    normal = scratch.attributes.normal
  }
  source.visible = false
  source.userData.omegaGlassProxy = true
  const chain: T.Object3D[] = []
  for (let part: T.Object3D | null = source; part && part !== root; part = part.parent) chain.unshift(part)
  return paneIndices(geometry).map(corners => ({ geometry, normal, planeY, chain, corners }))
}

/** Create the closed home-pose draw and the moving draw from the same pane boundaries. */
export function createOmegaGlassBatches(
  root: T.Group, glass: { left: T.Group; right: T.Group; back: T.Group }, panels: T.Group[], fixed: T.Group,
  material: T.Material, allowClosed: boolean,
) {
  const sources: ReturnType<typeof paneSource> = []
  for (const group of [glass.left, glass.right, glass.back, ...panels, fixed]) group.traverse(o => {
    if (o instanceof T.Mesh && o.material === material) {
      const plane = group === glass.back ? REAR_GLASS_WIPER_Y
        : group === glass.left || group === glass.right ? SIDE_GLASS_FOOT_Y : undefined
      sources.push(...paneSource(root, o, plane))
    }
  })
  const closed = allowClosed && sources.length > 1 ? createBatch(sources, material, true) : null
  closed?.update()
  const movingGlass = sources.length ? createBatch(sources, material, false) : null
  // Establish bounds before the showroom registers the water halves.
  movingGlass?.update()
  return { closedGlass: closed?.mesh ?? null, movingGlass }
}

function createBatch(sources: ReturnType<typeof paneSource>, material: T.Material, closed: boolean) {
  const panes = sources.map((source, id) => ({
    ...source, door: 0, plane: closed || source.planeY === undefined ? undefined : Math.fround(source.planeY),
    id, start: 0, end: 0, depth: 0, centre: new T.Vector3(),
  }))
  // One extra output triangle is sufficient for each triangle split by the wiper.
  const capacity = panes.reduce((sum, pane) => sum + pane.corners.length * (pane.plane !== undefined ? 2 : 1), 0)
  const geometry = new T.BufferGeometry()
  const usage = closed ? T.StaticDrawUsage : T.StreamDrawUsage
  const position = new T.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(usage)
  const normal = new T.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(usage)
  const uv = new T.BufferAttribute(new Float32Array(capacity * 2), 2).setUsage(usage)
  const indices = capacity <= 65536 ? new Uint16Array(capacity) : new Uint32Array(capacity)
  const index = new T.BufferAttribute(indices, 1).setUsage(T.StreamDrawUsage)
  geometry.setAttribute('position', position)
  geometry.setAttribute('normal', normal)
  geometry.setAttribute('uv', uv)
  geometry.setIndex(index)
  geometry.setDrawRange(0, 0)
  const bounds = geometry.boundingBox = new T.Box3()
  const sphere = geometry.boundingSphere = new T.Sphere()
  const mesh = new T.Mesh(geometry, material)
  mesh.name = closed ? 'omega-closed-glass' : 'omega-moving-glass'
  mesh.userData.glass = true
  mesh.userData.hideInRide = true

  const triangle = [vertex(), vertex(), vertex()]
  const crossings = [vertex(), vertex()]
  const polygon: ReturnType<typeof vertex>[] = []
  const matrix = new T.Matrix4(), normalMatrix = new T.Matrix3()
  const paneBounds = new T.Box3()
  const order = [...panes], lastOrder = new Int32Array(panes.length).fill(-1)
  function writeIndices() {
    let i = 0
    for (const pane of order) {
      for (let j = pane.start; j < pane.end; j++) index.array[i++] = j
    }
    geometry.setDrawRange(0, i)
    index.needsUpdate = true
  }

  const view = new T.Matrix4(), point = new T.Vector3()
  mesh.onBeforeRender = (_renderer, _scene, camera) => {
    view.multiplyMatrices(camera.matrixWorldInverse, mesh.matrixWorld)
    for (const pane of panes) pane.depth = point.copy(pane.centre).applyMatrix4(view).z
    order.sort((a, b) => a.depth - b.depth || a.id - b.id)
    if (order.every((pane, i) => pane.id === lastOrder[i])) return
    order.forEach((pane, i) => { lastOrder[i] = pane.id })
    writeIndices()
  }
  // The showroom's beyond-water child draws first and uses this vehicle's same index buffer.
  mesh.addEventListener('childadded', ({ child }) => {
    if (child instanceof T.Mesh && child.userData.waterFarHalf && child.geometry === geometry) {
      child.onBeforeRender = mesh.onBeforeRender
    }
  })

  let cursor = 0
  function write(v: ReturnType<typeof vertex>) {
    position.setXYZ(cursor, v.p.x, v.p.y, v.p.z)
    normal.setXYZ(cursor, v.n.x, v.n.y, v.n.z)
    uv.setXY(cursor, v.uv.x, v.uv.y)
    paneBounds.expandByPoint(v.p)
    cursor++
  }

  function update(doors?: { left: T.Matrix4; right: T.Matrix4 }) {
    cursor = 0
    bounds.makeEmpty()
    for (const pane of panes) {
      matrix.identity()
      for (const part of pane.chain) {
        if (part.matrixAutoUpdate) part.updateMatrix()
        matrix.multiply(part.matrix)
      }
      // Rotate the descending pane and mirror indicator about the same
      // vertical pin as the skin. The belt cut stays horizontal in both frames.
      if (doors && pane.door) matrix.premultiply(pane.door < 0 ? doors.left : doors.right)
      const plane = pane.plane
      normalMatrix.getNormalMatrix(matrix)
      const source = pane.geometry
      const { position: p, uv: u } = source.attributes
      pane.start = cursor
      paneBounds.makeEmpty()
      for (let i = 0; i < pane.corners.length; i += 3) {
        for (let c = 0; c < 3; c++) {
          const j = pane.corners[i + c]
          const v = triangle[c]
          v.p.fromBufferAttribute(p, j).applyMatrix4(matrix)
          v.n.fromBufferAttribute(pane.normal, j).applyNormalMatrix(normalMatrix)
          if (u) v.uv.set(u.getX(j), u.getY(j))
          else v.uv.set(0, 0)
        }
        if (plane === undefined) {
          for (const v of triangle) write(v)
          continue
        }
        polygon.length = 0
        let crossing = 0
        for (let c = 0; c < 3; c++) {
          const a = triangle[c], b = triangle[(c + 1) % 3]
          const da = a.p.y - plane, db = b.p.y - plane
          if (da >= 0) polygon.push(a)
          if (da * db < 0) {
            const t = da / (da - db), v = crossings[crossing++]
            v.p.lerpVectors(a.p, b.p, t)
            v.p.y = plane
            v.n.lerpVectors(a.n, b.n, t)
            v.uv.lerpVectors(a.uv, b.uv, t)
            polygon.push(v)
          }
        }
        for (let c = 1; c + 1 < polygon.length; c++) {
          write(polygon[0]); write(polygon[c]); write(polygon[c + 1])
        }
      }
      pane.end = cursor
      paneBounds.getCenter(pane.centre)
      if (!doors) {
        const { x, y, z } = pane.centre
        const window = pane.planeY === SIDE_GLASS_FOOT_Y && z < .16
        const indicator = Math.abs(x) > .95 && y > .45 && y < .55 && z > -.8 && z < -.6
        if (window || indicator) pane.door = Math.sign(x)
      }
      bounds.union(paneBounds)
    }
    bounds.getBoundingSphere(sphere)
    position.needsUpdate = true
    normal.needsUpdate = true
    uv.needsUpdate = true
    writeIndices()
  }

  return { mesh, update }
}
