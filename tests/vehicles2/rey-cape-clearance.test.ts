import { expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { ReyRig } from '../../src/vehicles/rey/ReyRig'
import { REY_REST_HEIGHT } from '../../src/vehicles/rey/params'

// Two triangles may cross even if all six vertices are clear. Check both
// directions for piercing edges, then closest face and edge pairs.
const ray = new T.Ray(), hit = new T.Vector3()
function edgeGap(a: T.Vector3, b: T.Vector3, face: T.Triangle) {
  ray.origin.copy(a)
  ray.direction.subVectors(b, a).normalize()
  const span = a.distanceToSquared(b)
  if (ray.intersectTriangle(face.a, face.b, face.c, false, hit) && a.distanceToSquared(hit) <= span) return 0
  const edge = (c: T.Vector3, d: T.Vector3) => {
    const gap = ray.distanceSqToSegment(c, d, hit)
    return a.distanceToSquared(hit) <= span ? Math.max(0, gap) : Infinity
  }
  return Math.min(a.distanceToSquared(face.closestPointToPoint(a, hit)),
    edge(face.a, face.b), edge(face.b, face.c), edge(face.c, face.a))
}

function faceGap(a: T.Triangle, b: T.Triangle) {
  return Math.min(edgeGap(a.a, a.b, b), edgeGap(a.b, a.c, b), edgeGap(a.c, a.a, b))
}

function surface(mesh: T.Mesh, include: (i: number) => boolean) {
  const indices = mesh.geometry.getIndex()!
  const points = new Map<number, T.Vector3>()
  const point = (i: number) => {
    if (!points.has(i)) points.set(i, new T.Vector3())
    return points.get(i)!
  }
  const faces: { tri: T.Triangle; box: T.Box3; index: number }[] = []
  for (let i = 0; i < indices.count; i += 3) {
    const a = indices.getX(i), b = indices.getX(i + 1), c = indices.getX(i + 2)
    if (include(a) || include(b) || include(c)) {
      faces.push({ tri: new T.Triangle(point(a), point(b), point(c)), box: new T.Box3(), index: i / 3 })
    }
  }
  expect(faces.length).toBeGreaterThan(0)
  return () => {
    for (const [i, p] of points) mesh.getVertexPosition(i, p).applyMatrix4(mesh.matrixWorld)
    for (const { tri, box } of faces) box.makeEmpty().expandByPoint(tri.a).expandByPoint(tri.b).expandByPoint(tri.c)
    return faces
  }
}

it.each([0, 1] as const)('keeps the cape clear of both upper arms through walking, glancing and reaching at detail %i', level => {
  const rig = new ReyRig()
  rig.setDetail(level)
  const body = rig.object.getObjectByName(`rey-sculpt-${level}`)!.getObjectByName('rey-sculpt-body') as T.SkinnedMesh
  const cape = rig.object.children.find(c => c.visible && c.name === 'rey-drape') as T.Mesh
  const index = cape.geometry.getIndex()!
  // The final face starts at the root of the tail, the other surface in this draw.
  const tail = index.getX(index.count - 3)
  const cloth = surface(cape, i => i < tail)
  const bones = body.skeleton.bones
  const arms = [rig.leftArm, rig.rightArm].map(arm => {
    // The sleeve blends into the socket. Include the mixed triangles and the plate.
    const shoulder = bones.indexOf(arm.shoulder)
    const { skinIndex, skinWeight } = body.geometry.attributes
    return surface(body, i => {
      for (let k = 0; k < 4; k++) {
        if (skinIndex.getComponent(i, k) === shoulder && skinWeight.getComponent(i, k) > .2) return true
      }
      return false
    })
  })
  const near = new T.Box3(), region = new T.Box3()
  const direction = new T.Vector3(), tow = new T.Vector3()
  const dt = 1 / 60, speed = 1.45
  let frame = 0
  try {
    for (const action of ['walk', 'glance', 'reach']) {
      let minimum = Infinity
      let pairs = 0, contact = ''
      for (let i = 0; i < 90; i++, frame++) {
        rig.object.position.set(0, REY_REST_HEIGHT, -speed * frame * dt)
        const passing = action === 'glance' ? { direction: direction.set(2.6, .74, .76), age: i * dt } : undefined
        rig.update({ dt, speed, forwardSpeed: speed, lateralSpeed: 0, verticalSpeed: 0, grounded: true,
          steer: 0, boardBlend: 0, bankRad: 0, glideBlend: 0, crouch: 0, reset: frame === 0,
          passing, towed: action === 'reach', towDirection: tow.set(Math.sin(i * .08), .26, -1),
          lookAside: out => { out.set(0, .74, -6); return true },
          terrain: (x, z, _, out) => { out.point.set(x, 0, z); out.normal.set(0, 1, 0); return true },
        })
        rig.object.updateMatrixWorld(true)
        const panels = cloth()
        for (const [side, arm] of arms.entries()) {
          const sleeves = arm()
          region.makeEmpty()
          for (const face of sleeves) region.union(face.box)
          region.expandByScalar(Math.sqrt(minimum))
          const nearby = panels.filter(panel => region.intersectsBox(panel.box))
          for (const sleeve of sleeves) {
            near.copy(sleeve.box).expandByScalar(Math.sqrt(minimum))
            for (const panel of nearby) {
              if (!near.intersectsBox(panel.box)) continue
              pairs++
              const gap = Math.min(faceGap(sleeve.tri, panel.tri), faceGap(panel.tri, sleeve.tri))
              if (gap < minimum) {
                minimum = gap
                if (gap === 0) {
                  contact = `frame ${i}, ${side ? 'right' : 'left'} sleeve face ${sleeve.index}, cape face ${panel.index}`
                }
                near.copy(sleeve.box).expandByScalar(Math.sqrt(minimum))
              }
            }
          }
        }
      }
      console.info('Cape clearance', level, action, (1000 * Math.sqrt(minimum)).toFixed(2), 'mm', pairs, 'triangle pairs')
      expect(pairs, action).toBeGreaterThan(0)
      expect(Number.isFinite(minimum)).toBe(true)
      expect(minimum, `${action} ${contact}`).toBeGreaterThan(0)
    }
  } finally {
    rig.dispose()
  }
})
