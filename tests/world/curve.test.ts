import { describe, expect, it } from 'vitest'
import { BufferGeometry, Matrix4, Vector3 } from 'three/webgpu'
import { placeCurvedCamera } from '../../src/core/ChaseCamera'
import { addCurvePivots, curveAttachment, curveOffsetAt, rigidCurveMatrix, writeCurvePivot } from '../../src/world/curve'
import { rigidCurve } from '../../shared/previewParams'
import { curveDrop, curveFactor, curveOffset, curveParam, curveRadius, planetRadius, updateCurve } from '../../src/world/curve'

const SIZE = 2048
const R = SIZE / (2 * Math.sqrt(Math.PI))

it('matches the first derivative of the deck projection for an entire vehicle assembly', () => {
  const pivot = new Vector3(11, 24, 15)
  for (const bend of [new Vector3(0, 0, 1 / R), new Vector3(pivot.x, pivot.z, 1 / R), new Vector3(120, -75, 1 / R)]) {
    const matrix = rigidCurveMatrix(bend, pivot, new Matrix4(), true)
    const projected = (p: Vector3) => p.clone().add(curveOffsetAt(bend, p.x, p.y, p.z, new Vector3()))
    expect(pivot.clone().applyMatrix4(matrix).distanceTo(projected(pivot))).toBeLessThan(1e-8)
    for (const axis of [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)]) {
      const p = pivot.clone().addScaledVector(axis, 0.01)
      expect(p.clone().applyMatrix4(matrix).distanceTo(projected(p))).toBeLessThan(1e-6)
    }
  }
})

it('keeps batched lamps and cords in the selected vehicle projection', () => {
  const initial = rigidCurve.value
  const geometry = new BufferGeometry()
  rigidCurve.value = 1
  try {
    const pivot = new Vector3(13, 22, 18)
    const world = new Matrix4().setPosition(pivot)
    addCurvePivots(geometry, 2)
    writeCurvePivot(geometry, 0, world)
    writeCurvePivot(geometry, 1, world, true)
    expect(Array.from(geometry.getAttribute('curvePivot').array)).toEqual([13, 22, 18, 1, 13, 22, 18, 2])
    updateCurve(new Vector3(2, 4, 3), SIZE)
    const bend = new Vector3(2, 3, 1 / curveRadius(SIZE, curveParam.value))
    const hitch = new Vector3(14, 21, 20)
    const flatEnd = curveAttachment(pivot, hitch.clone(), true)
    const drawnEnd = flatEnd.clone().add(curveOffsetAt(bend, flatEnd.x, flatEnd.y, flatEnd.z, new Vector3()))
    const drawnHitch = hitch.clone().applyMatrix4(rigidCurveMatrix(bend, pivot, new Matrix4(), true))
    expect(drawnEnd.distanceTo(drawnHitch)).toBeLessThan(1e-8)
  } finally {
    geometry.dispose()
    rigidCurve.value = initial
  }
})

describe('planet radius', () => {
  it('is the radius of the sphere with the same surface area as the world tile', () => {
    expect(planetRadius(SIZE)).toBeCloseTo(R, 9)
    expect(4 * Math.PI * planetRadius(4096) ** 2).toBeCloseTo(4096 * 4096, 3)
    expect(curveRadius(SIZE, 1)).toBeCloseTo(R, 9)
    // Every point of the tile fits on the near side of the far pole, corners included.
    expect(SIZE * Math.SQRT1_2).toBeLessThan(Math.PI * R)
  })
  it('is flat at 0, flatter than true below 1, and the tile-circumference ball at sqrt(pi)', () => {
    expect(curveRadius(SIZE, 0)).toBe(Infinity)
    expect(curveRadius(SIZE, NaN)).toBe(Infinity)
    expect(curveRadius(SIZE, 0.5)).toBeCloseTo(2 * R, 9)
    expect(2 * Math.PI * curveRadius(SIZE, Math.sqrt(Math.PI))).toBeCloseTo(SIZE, 6)
    // Drawn round but larger than true by default, so the centre's mountain shows from the
    // spawn pads. The exact value is the owner's to tune (tools/terrainlab/pad-view.ts).
    expect(curveParam.def.default).toBeGreaterThan(0)
    expect(curveParam.def.default).toBeLessThan(1)
  })
})

describe('rigid bodies on the round planet', () => {
  it.each([0, 400, 1200])('preserves all three dimensions and the chase distance at %i m', height => {
    const center = new Vector3(130, height, -260)
    const arm = new Vector3(7, 4, -10)
    const eye = center.clone().add(arm)
    placeCurvedCamera(center, eye, R)
    const bend = new Vector3(eye.x, eye.z, 1 / R)
    const matrix = rigidCurveMatrix(bend, center, new Matrix4())
    const drawn = center.clone().applyMatrix4(matrix)
    const offset = new Vector3()
    curveOffsetAt(bend, center.x, height, center.z, offset)
    expect(drawn.distanceTo(center.clone().add(offset))).toBeLessThan(1e-8)
    expect(drawn.distanceTo(eye)).toBeCloseTo(arm.length(), 8)
    for (const axis of [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)]) {
      expect(center.clone().add(axis).applyMatrix4(matrix).distanceTo(drawn)).toBeCloseTo(1, 8)
    }
    // The wheel directly below the center meets the same spherical ground point.
    curveOffsetAt(bend, center.x, height - 1, center.z, offset)
    const wheel = center.clone().add(new Vector3(0, -1, 0))
    expect(wheel.clone().applyMatrix4(matrix).distanceTo(wheel.add(offset))).toBeLessThan(1e-8)
  })
  it('keeps both axles within a centimetre of sea-level ground in a chase view', () => {
    const bend = new Vector3(4, 10, 1 / R)
    const matrix = rigidCurveMatrix(bend, new Vector3(0, 1, 0), new Matrix4())
    for (const x of [-1, 1]) for (const z of [-2, 2]) {
      const wheel = new Vector3(x, 0, z), ground = new Vector3()
      curveOffsetAt(bend, x, 0, z, ground)
      expect(wheel.clone().applyMatrix4(matrix).distanceTo(ground.add(wheel))).toBeLessThan(0.01)
    }
  })
  it('enables rigid drawing by default', () => {
    expect(rigidCurve.def.default).toBe(1)
  })
})

describe('sphere mapping', () => {
  const o = { x: 0, y: 0, z: 0 }
  it('leaves everything alone when flat', () => {
    curveParam.value = 0
    updateCurve(new Vector3(10, 50, -20), SIZE)
    expect(curveFactor()).toBe(0)
    expect(curveOffset(500, 30, 500, o)).toEqual({ x: 0, y: 0, z: 0 })
  })
  it('puts points on the sphere: same distance from the centre, right angle round it', () => {
    curveParam.value = 1
    updateCurve(new Vector3(0, 80, 0), SIZE)
    expect(curveFactor()).toBeCloseTo(1 / R, 12)
    for (const [x, y, z] of [[100, 0, 0], [0, 25, 300], [-400, 120, 250], [700, 0, -100]]) {
      curveOffset(x, y, z, o)
      const px = x + o.x, py = y + o.y, pz = z + o.z
      // Distance from the planet's centre (0, -R, 0) is R plus the height.
      expect(Math.hypot(px, py + R, pz)).toBeCloseTo(R + y, 6)
      // The angle from the up axis is the ground distance over the radius.
      const d = Math.hypot(x, z)
      expect(Math.acos((py + R) / (R + y))).toBeCloseTo(d / R, 6)
      // The compass bearing does not change.
      expect(Math.atan2(pz, px)).toBeCloseTo(Math.atan2(z, x), 9)
    }
    // Under the camera nothing moves; a quarter of the way round the ground is one radius down.
    const QUARTER = (Math.PI / 2) * R
    expect(curveDrop(0, 0)).toBeCloseTo(0, 9)
    expect(curveDrop(QUARTER, 0)).toBeCloseTo(R, 6)
    // Half way round, and anything beyond, is the far pole.
    expect(curveDrop(Math.PI * R, 0)).toBeCloseTo(2 * R, 6)
    expect(curveDrop(SIZE, 0)).toBeCloseTo(2 * R, 6)
    curveParam.value = curveParam.def.default
  })
})

describe('static curve subtree pruning', () => {
  it('skips unchanged static subtrees on steady frames and resyncs on rebuild, round toggle, or skip', async () => {
    const { Group, Mesh, MeshStandardMaterial, BoxGeometry } = await import('three/webgpu')
    const { markStaticCurveTree, syncCurveObject } = await import('../../src/world/curve')

    const geom = new BoxGeometry(1, 1, 1)
    const root = new Group()
    const staticGroup = new Group()
    for (let i = 0; i < 40; i++) {
      staticGroup.add(new Mesh(geom, new MeshStandardMaterial()))
    }
    markStaticCurveTree(staticGroup)

    const dynamicMesh = new Mesh(geom, new MeshStandardMaterial())
    const skippedGroup = new Group()
    for (let i = 0; i < 10; i++) {
      skippedGroup.add(new Mesh(geom, new MeshStandardMaterial()))
    }

    root.add(staticGroup, dynamicMesh, skippedGroup)
    const skipSky = (node: unknown) => node === skippedGroup

    const initialVisited = syncCurveObject(root, true, skipSky)
    const steadyVisited = syncCurveObject(root, true, skipSky)
    expect(initialVisited).toBeGreaterThanOrEqual(42)
    expect(steadyVisited).toBeLessThan(10)

    // Adding more static children and bumping the static marker re-syncs once, then settles back.
    for (let i = 0; i < 40; i++) {
      staticGroup.add(new Mesh(geom, new MeshStandardMaterial()))
    }
    markStaticCurveTree(staticGroup)

    const rebuildVisited = syncCurveObject(root, true, skipSky)
    const postRebuildSteady = syncCurveObject(root, true, skipSky)
    expect(rebuildVisited).toBeGreaterThanOrEqual(82)
    expect(postRebuildSteady).toBe(steadyVisited)

    // Toggling roundness forces one full re-sync of static subtrees, then settles again.
    const toggleVisited = syncCurveObject(root, false, skipSky)
    const postToggleSteady = syncCurveObject(root, false, skipSky)
    expect(toggleVisited).toBeGreaterThanOrEqual(82)
    expect(postToggleSteady).toBe(steadyVisited)
  })

  it('keeps curved sprite position and scale graphs out of the fragment shader under fog', async () => {
    const T = await import('three/webgpu')
    const { attribute, positionWorld, uniform, vec2, vec3 } = await import('three/tsl')
    const { heightFog, weatherFog } = await import('../../src/world/weather/fog')
    const { applyCurve } = await import('../../src/world/curve')

    const geo = new T.PlaneGeometry(1, 1)
    geo.setAttribute('aSpritePos', new T.InstancedBufferAttribute(new Float32Array(12), 3))
    geo.setAttribute('aSpriteScale', new T.InstancedBufferAttribute(new Float32Array(4), 1))
    const mat = new T.SpriteNodeMaterial({ transparent: true })
    mat.positionNode = attribute('aSpritePos', 'vec3').mul(2)
    mat.scaleNode = vec2(attribute('aSpriteScale', 'float'))
    applyCurve(mat)
    const mesh = new T.InstancedMesh(geo, mat, 4)
    const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    Object.assign(renderer, { _bindings: undefined })
    renderer.hasFeature = () => false
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as {
      camera: unknown; scene: unknown; fogNode: unknown; build(): void; vertexShader: string; fragmentShader: string
    }
    b.camera = new T.PerspectiveCamera()
    b.scene = new T.Scene()
    b.fogNode = weatherFog(heightFog(vec3(0.6, 0.7, 0.8).mul(positionWorld.y.mul(0).add(1)), uniform(0.002)))
    b.build()
    expect(b.vertexShader).toMatch(/aSpritePos/)
    expect(b.fragmentShader).not.toMatch(/aSpritePos|aSpriteScale/)
    expect(b.vertexShader).not.toMatch(/= aSpritePos;|= aSpriteScale;/)
  })
})
