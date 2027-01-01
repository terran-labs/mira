/** A folded wool carrier. +X is forward. All cloth measurements are adult metres. */
import * as THREE from 'three/webgpu'
import { retire } from '../../../core/retire'
import { wovenWool } from './yetiWool'
import { keepsake } from '../keepsakes'
import type { ShieldEllipsoid } from '../worldFauna/batch'
import { useAnimalLight } from '../worldFauna/coatLight'
import { grip, restOf, skinPlacer } from '../worldFauna/skin'
import { joint, scenery, sides, smooth } from '../worldFauna/sculpt'
import type { YetiSkeleton } from './yetiSkeleton'

const V = THREE.Vector3
const { sin, PI, abs } = Math
// Guide the middle of a continuous band around the shoulder. The outer
// normal turns from the front to the top, then round the ribs under the arm.
// Looking for this line with a ray can hit the hood on the way to the chest.
const guides = [
  [.444, 1.737, .354, 1, 0, .55], [.448, 1.90, .404, 1, .12, .52],
  [.382, 2.063, .47, .86, .36, .47], [.261, 2.177, .536, .53, .84, .34],
  [.085, 2.252, .565, .21, 1, .25], [-.078, 2.255, .565, -.24, 1, .25],
  [-.226, 2.19, .529, -.62, .81, .34], [-.347, 2.104, .45, -.9, .4, .59],
  [-.46, 1.975, .35, -1, .16, .56], [-.457, 1.82, .324, -1, -.05, .61],
  [-.378, 1.68, .369, -.85, -.13, .65], [-.22, 1.594, .484, -.49, -.05, .86],
  [-.027, 1.572, .557, -.11, 0, 1], [.164, 1.573, .548, .23, 0, 1],
  [.315, 1.613, .471, .61, -.1, .8], [.403, 1.658, .394, .83, -.09, .6],
]
const breadth = .128
function shoulder(side: number, width: number, simple: boolean) {
  const path = new THREE.CatmullRomCurve3(guides.map(([x, y, z]) => new V(x*width, y, side*z*width)), true)
  const normals = new THREE.CatmullRomCurve3(guides.map(([, , , x, y, z]) => new V(x, y, side*z)), true)
  return (t: number, u: number, lift = 0) => {
    const along = path.getTangent(t)
    const across = new V().crossVectors(along, normals.getPoint(t)).normalize()
    const out = new V().crossVectors(across, along)
    return path.getPoint(t).addScaledVector(across, side * (u - .5) * breadth)
      .addScaledVector(out, lift + (simple ? .018 : .005) + .006 * sin(PI * u))
  }
}

/** The same paths press the pile down and locate the two shoulder bands. */
export function packPressure(x: number, y: number, z: number, width: number): number {
  if (y < 1.46 || y > 2.36) return 0
  const side = abs(z)
  const rise = smooth(y, 1.77, 2.22)
  const under = 1 - smooth(y, 1.56, 1.72)
  const zBand = .349 + .217 * rise + .18 * under
  const band = 1 - smooth(abs(side - width * zBand), .06, .124)
  const tie = x > 0 ? (1 - smooth(abs(y - 1.725), .06, .103)) * (1 - smooth(side, .35, .44)) : 0
  const back = x < 0 ? (1 - smooth(side, .29, .41)) * (1 - smooth(y, 2.26, 2.47)) : 0
  return Math.max(band, tie, back) * smooth(y, 1.46, 1.57) * (1 - smooth(y, 2.24, 2.36))
}

const wool = new THREE.Color(0xaa8e70), reed = new THREE.Color(0x81664f)
const cream = new THREE.Color(0xe2cfad), ash = new THREE.Color(0x887e70)

/** Fit the chest tie to the skin before grooming. */
function fitter(skin: THREE.BufferGeometry) {
  const index = skin.index!.array, pos = skin.attributes.position
  const a = new V(), b = new V(), c = new V(), hit = new V(), ray = new THREE.Ray()
  return (angle: number, z: number, lift: number) => {
    const dx = Math.cos(angle), dy = sin(angle)
    ray.origin.set(dx * 1.2, 1.86 + dy * 1.2, z)
    ray.direction.set(-dx, -dy, 0)
    let radius = 0
    for (let k = 0; k < index.length; k += 3) {
      const i = index[k], j = index[k + 1], l = index[k + 2]
      const az = pos.getZ(i), bz = pos.getZ(j), cz = pos.getZ(l)
      if (z < Math.min(az, bz, cz) || z > Math.max(az, bz, cz)) continue
      a.fromBufferAttribute(pos, i)
      b.fromBufferAttribute(pos, j)
      c.fromBufferAttribute(pos, l)
      if (ray.intersectTriangle(a, b, c, false, hit)) radius = Math.max(radius, dx * hit.x + dy * (hit.y - 1.86))
    }
    const r = (radius || .36) + lift
    return new V(dx * r, 1.86 + dy * r, z)
  }
}

/** What a sling is cut to, once for the coat it is fitted on. */
interface Cut { geometry: THREE.BufferGeometry[]; loops: { start: number; rows: number; cols: number }[][]; triangles: number[]; dispose(): void }
const newCut = (): Cut => {
  const geometry: THREE.BufferGeometry[] = []
  return { geometry, loops: [[], [], []], triangles: [0, 0, 0], dispose() { for (const g of geometry) g?.dispose() } }
}

/** `worn`: the coat under it is one already sculpted, so it is not fitted again: it hangs as it was cut then. */
export function makePack(b: YetiSkeleton, width: number, mobile: boolean, detail: number, worn = false) {
  const load = joint(b.chest, 'Sling', -.46 * width, .09)
  // The child rides this point in the taut bag. The cloth slackens only
  // after the child's legs have cleared the rim.
  const offset = -.236
  b.seat.position.set(-.46 * width + offset, .088, 0)
  const bones: THREE.Object3D[] = [b.ribs, b.chest, load]
  // The rig tests follow the loops' edges to check both seams and strain through each pose.
  const cut = keepsake('sling', newCut), { loops, triangles } = cut
  const skeleton = new THREE.Skeleton(bones as THREE.Bone[], bones.map(j => restOf(j, b.root).invert()))
  const cloth = keepsake('sling wool', () => wovenWool(mobile, { dyedVertices: true }))
  const plain = keepsake('plain sling wool', () => {
    const made = scenery(new THREE.MeshStandardNodeMaterial({ side: THREE.DoubleSide, roughness: .95, vertexColors: true }), mobile)
    useAnimalLight(made)
    return made
  })
  const meshes: THREE.SkinnedMesh[] = []
  const fit = (skin: THREE.BufferGeometry, level: number) => {
    const far = level === 2
    const simple = level > 0 || (mobile && !detail)
    const positions: number[] = [], slots: number[] = [], weights: number[] = []
    const colors: number[] = [], coords: number[] = [], indices: number[] = []
    const shares = new Map<THREE.Object3D, number>()
    // A continuous strip, either on the torso or suspended from the load.
    function strip(rows: number, cols: number, point: (t: number, u: number) => THREE.Vector3,
      dye: (t: number, u: number) => THREE.Color, length: number, breadth: number, suspended = false) {
      for (let i = 0; i <= rows; i++) for (let j = 0; j <= cols; j++) {
        const t = i / rows, u = j / cols, p = point(t, u)
        const index = positions.length / 3
        positions.push(p.x, p.y, p.z)
        coords.push(t * length, u * breadth)
        const color = dye(t, u)
        colors.push(color.r, color.g, color.b)
        shares.clear()
        const loose = suspended ? smooth(-p.x, .42 * width, .67 * width) : 0
        // The return slides with the top of the strap as the chest folds.
        // Share the bend down to the underarm. A short handoff at the sternum
        // pulled two rows of the back strap apart in the huddle.
        const band = .52 * (1 - smooth(p.y, 1.52, 2.2))
        // Between the straps the tie rests on the belly. Match the torso's
        // chest cut here, fading back to the strap weights before each seam.
        const tie = p.x > 0 ? 1 - smooth(abs(p.z) / width, .08, .30) : 0
        const ribs = (1 - loose) * THREE.MathUtils.lerp(band, 1 - smooth(p.y, 1.7, 2.18), tie)
        if (ribs) shares.set(b.ribs, ribs)
        if (1 - loose > ribs) shares.set(b.chest, 1 - loose - ribs)
        if (loose) shares.set(load, loose)
        grip(shares, bones, slots, weights)
        if (i && j) indices.push(index-cols-2, index-cols-1, index, index-cols-2, index, index-1)
      }
    }

    loops[level].length = 0
    const onSkin = fitter(skin)
    const border = (_t: number, u: number) => u === 0 || u === 1 ? reed : u === .5 ? wool : cream
    for (const s of sides) {
      const rows = guides.length * (far ? .5 : simple ? 1 : 2), cols = simple ? 1 : 5
      loops[level].push({ start: positions.length / 3, rows, cols })
      strip(rows, cols, shoulder(s, width, simple), border, 2.62, breadth)
    }
    // The left end of a broad belt threads through a folded loop on the right.
    strip(far ? 4 : simple ? 6 : 14, simple ? 1 : 4, (t, u) => {
      const z = (t - .5) * .798 * width
      const a = Math.atan2(-.135 + (u - .5) * .118, .52 * width * Math.sqrt(1 - (z / (.595 * width)) ** 2))
      // The six straight spans of the middle tie cut inside the fitted arc.
      return onSkin(a, z, .063 + (far ? .026 : simple ? .012 : .014 * sin(PI * u)))
    }, border, .81, .118)
    if (!simple) strip(6, 4, (t, u) => onSkin(-.425 + .38 * t, (u - .5) * .085, .075 + .046 * sin(PI * t)), () => cream, .23, .085)

    // A narrow saddle beneath the hips flares into a deep U at the back.
    // The two cutaways below its wings are left open for the legs.
    const x0 = -.46 * width
    const rows = [
      [-.062, .009, .096, 1.905], [-.23, .016, .117, 1.92],
      [-.37, .06, .153, 1.933], [-.442, .092, .198, 2.015],
      [-.457, .21, .224, 2.093], [-.427, .365, .26, 2.176],
      [-.385, .432, .298, 2.234],
    ]
    const curve = (t: number, u: number) => {
      const row = t * (rows.length - 1), i = Math.min(rows.length - 2, Math.floor(row))
      const [back, reach, half, y] = rows[i].map((a, j) => THREE.MathUtils.lerp(a, rows[i+1][j], row-i))
      const v = 2 * u - 1
      return new V(x0 + back + reach * v*v, y + .018 * v*v, half * sin(v * PI / 2))
    }
    const segments = far ? 4 : simple ? 6 : 18
    // Keep the seat beneath the child and its widest row behind the hips.
    // A narrow pale edge replaces the round roll once the weave is too small to read.
    const seatRows = [0, 1/6, 4/6, 1]
    const seat = (t: number, u: number) => curve(far ? seatRows[Math.round(3*t)] : t, u)
    strip(far ? 3 : 6, segments, seat, (t, u) => u === 0 || u === 1 ? reed : t < .4 ? ash : wool, .82, .96, true)
    strip(segments, far ? 1 : simple ? 4 : 8, (t, u) => {
      const p = curve(1, t), v = t * 2 - 1
      if (far) { p.y += .037 * u; return p }
      const outward = new V(-Math.cos(v * PI / 2), 0, v).normalize()
      p.y += .037 * sin(u * 2 * PI)
      return p.addScaledVector(outward, .037 * Math.cos(u * 2 * PI))
    }, (_t, u) => u === .5 ? reed : cream, 1.23, .23, true)
    for (const s of sides) {
      const band = shoulder(s, width, simple)
      // Stitch a short folded tab from the very end of the roll to the
      // outside of the band. Wrap its join flat with a turn of pale yarn.
      strip(far ? 1 : simple ? 2 : 5, simple ? 1 : 3, (t, u) => {
        const start = curve(1, (1 + s * (.94 + .12 * (u - .5))) * .5)
        const end = band((6.65 + .73 * (u - .5)) / guides.length, .54, .009)
        return start.lerp(end, t)
      }, border, .214, .096, true)
      if (!simple) strip(4, 4, (t, u) => band((6.15 + t) / guides.length, u, .008 + .014 * sin(PI * t)),
        (_t, u) => u === .5 ? wool : cream, .146, breadth)
      // The load bears on the lower corner of the pouch, under the thigh.
      // Sink the last stitch into the return side of the closed loop.
      strip(far ? 1 : simple ? 3 : 6, simple ? 1 : 3, (t, u) => {
        const edge = s > 0 ? 1 : 0
        const start = far ? curve(1/6, edge).lerp(curve(4/6, edge), (1 + u) / 3) : curve((2 + u) / 6, edge)
        const end = band((9.28 - .65 * u) / guides.length, .44, .011)
        start.lerp(end, t)
        start.z += s * .085 * sin(PI * t)
        return start
      }, () => reed, .4, .092, true)
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(coords, 2))
    geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(slots, 4))
    geo.setAttribute('skinWeight', new THREE.Float32BufferAttribute(weights, 4))
    geo.setIndex(indices)
    geo.computeVertexNormals()
    triangles[level] = indices.length / 3
    cut.geometry[level]?.dispose()
    cut.geometry[level] = geo
    hang(geo, level)
  }
  function hang(geo: THREE.BufferGeometry, level: number) {
    const mesh = new THREE.SkinnedMesh(geo, level === 2 ? plain : cloth)
    mesh.name = b.root.name + ', ' + ['near', 'middle', 'far'][level] + ' wool pack'
    mesh.bind(skeleton, new THREE.Matrix4())
    mesh.frustumCulled = false
    mesh.castShadow = mesh.receiveShadow = !mobile
    mesh.visible = level === 0
    b.root.add(mesh)
    meshes.push(mesh)
  }
  if (worn) cut.geometry.forEach(hang)
  return {
    fit, triangles, meshes, load, loops,
    pose(level: number, stride: number, pace: number, down: number) {
      meshes.forEach((m, i) => { m.visible = i === level })
      const empty = smooth(down, .32, .52)
      const delayed = 2 * PI * stride - PI / 2
      // The upper roll settles inward against the shoulder blades as the
      // seat loses its depth. Both ends remain stitched into the straps.
      load.rotation.set(.044 * pace * sin(delayed), .082 * pace * Math.cos(delayed), -.155 * empty)
      load.position.y = .09 - .042 * empty + .013 * pace * sin(2 * delayed)
      load.scale.set(1 - .79 * empty, 1 - .18 * empty, 1 - .14 * empty)
      b.seat.position.set(offset, -.002, 0).applyQuaternion(load.quaternion).add(load.position)
      b.seat.quaternion.copy(load.quaternion)
    },
    /** The batch fits the body. Extend its shell to the independent cloth
     * while building the scene, before any frame can show the child. */
    protect(shell: ShieldEllipsoid, poses: readonly (() => void)[]) {
      const point = new V(), inverse = new THREE.Matrix4()
      let factor = 1
      for (const pose of poses) {
        pose()
        b.root.updateMatrixWorld(true)
        inverse.copy(b.root.matrixWorld).invert()
        for (const mesh of meshes) {
          const place = skinPlacer(mesh, inverse)
          for (let i = 0; i < mesh.geometry.attributes.position.count; i++) {
            place(i, point).multiplyScalar(b.root.scale.x)
            factor = Math.max(factor, Math.hypot((point.x - shell.offsetX) / (shell.rx - .05),
              (point.y - shell.offsetY) / (shell.ry - .05), point.z / (shell.rz - .05)))
          }
        }
      }
      shell.rx *= factor
      shell.ry *= factor
      shell.rz *= factor
      shell.radius = Math.max(shell.rx * .85, shell.rz + .12)
    },
    dispose() {
      for (const mesh of meshes) mesh.removeFromParent()
      // Its cloth is kept for the next making, so nothing but this lets go of what the renderer holds for the old meshes.
      retire(...meshes)
      cut.dispose()
      skeleton.dispose()
      cloth.dispose()
      plain.dispose()
    },
  }
}

export type YetiPack = ReturnType<typeof makePack>
