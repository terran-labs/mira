import * as T from 'three/webgpu'
import { REAR_GLASS_WIPER_Y } from './omegaGlb'

function vertex() {
  return { p: new T.Vector3(), n: new T.Vector3(), uv: new T.Vector2() }
}

/** Keep handedness and pane winding while clipping the rear triangles against the belt. */
export function createOmegaGlassBatch(
  root: T.Group, groups: T.Group[], rear: T.Group, material: T.Material,
) {
  const sources = groups.flatMap(group => {
    const panes: { source: T.Mesh; clip: boolean }[] = []
    group.traverse(o => {
      if (o instanceof T.Mesh && o.material === material) panes.push({ source: o, clip: group === rear })
    })
    return panes
  })
  if (sources.length === 0) return null

  const panes = sources.map(({ source, clip }, id) => {
    const geometry = source.geometry as T.BufferGeometry
    if (!geometry.attributes.normal) geometry.computeVertexNormals()
    const count = geometry.index?.count ?? geometry.attributes.position.count
    source.visible = false
    source.userData.omegaGlassProxy = true
    const chain: T.Object3D[] = []
    for (let part: T.Object3D | null = source; part && part !== root; part = part.parent) chain.unshift(part)
    return { geometry, clip, id, count, chain, start: 0, end: 0, depth: 0, centre: new T.Vector3() }
  })
  // One extra output triangle is sufficient for each triangle split by the wiper.
  const capacity = panes.reduce((sum, pane) => sum + pane.count * (pane.clip ? 2 : 1), 0)
  const geometry = new T.BufferGeometry()
  const position = new T.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(T.DynamicDrawUsage)
  const normal = new T.BufferAttribute(new Float32Array(capacity * 3), 3).setUsage(T.DynamicDrawUsage)
  const uv = new T.BufferAttribute(new Float32Array(capacity * 2), 2).setUsage(T.DynamicDrawUsage)
  const indices = capacity <= 65536 ? new Uint16Array(capacity) : new Uint32Array(capacity)
  const index = new T.BufferAttribute(indices, 1).setUsage(T.DynamicDrawUsage)
  geometry.setAttribute('position', position)
  geometry.setAttribute('normal', normal)
  geometry.setAttribute('uv', uv)
  geometry.setIndex(index)
  geometry.setDrawRange(0, 0)
  const bounds = geometry.boundingBox = new T.Box3()
  const sphere = geometry.boundingSphere = new T.Sphere()
  const mesh = new T.Mesh(geometry, material)
  mesh.name = 'omega-moving-glass'
  mesh.userData.glass = true
  mesh.userData.hideInRide = true

  const triangle = [vertex(), vertex(), vertex()]
  const crossings = [vertex(), vertex()]
  const polygon: ReturnType<typeof vertex>[] = []
  // The authored foot is stored as float32, so the closed foot lies on this plane.
  const plane = Math.fround(REAR_GLASS_WIPER_Y)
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

  let cursor = 0
  function write(v: ReturnType<typeof vertex>) {
    position.setXYZ(cursor, v.p.x, v.p.y, v.p.z)
    normal.setXYZ(cursor, v.n.x, v.n.y, v.n.z)
    uv.setXY(cursor, v.uv.x, v.uv.y)
    paneBounds.expandByPoint(v.p)
    cursor++
  }

  function update() {
    cursor = 0
    bounds.makeEmpty()
    for (const pane of panes) {
      matrix.identity()
      for (const part of pane.chain) {
        if (part.matrixAutoUpdate) part.updateMatrix()
        matrix.multiply(part.matrix)
      }
      normalMatrix.getNormalMatrix(matrix)
      const source = pane.geometry
      const { position: p, normal: n, uv: u } = source.attributes
      pane.start = cursor
      paneBounds.makeEmpty()
      for (let i = 0; i < pane.count; i += 3) {
        for (let c = 0; c < 3; c++) {
          const j = source.index ? source.index.getX(i + c) : i + c
          const v = triangle[c]
          v.p.fromBufferAttribute(p, j).applyMatrix4(matrix)
          v.n.fromBufferAttribute(n, j).applyNormalMatrix(normalMatrix)
          if (u) v.uv.set(u.getX(j), u.getY(j))
          else v.uv.set(0, 0)
        }
        if (!pane.clip) {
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
