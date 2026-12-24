/** A folded wool carrier. +X is forward. All cloth measurements are adult metres. */
import * as THREE from 'three/webgpu'
import { wovenWool } from './yetiWool'
import { grip, restOf, type Hold } from '../worldFauna/skin'
import { joint, sides, smooth } from '../worldFauna/sculpt'
import type { YetiSkeleton } from './yetiSkeleton'

const V = THREE.Vector3
const { sin, PI, abs } = Math
const angleZ = (angle: number) => .312 + .174 * Math.max(0, sin(angle)) ** 2

/** The same paths press the pile down and locate the two shoulder bands. */
export function packPressure(x: number, y: number, z: number, width: number): number {
  if (y < 1.51 || y > 2.57) return 0
  const side = abs(z)
  const band = 1 - smooth(abs(side - width * angleZ(Math.atan2(y - 1.86, x))), .071, .119)
  const tie = x > 0 ? (1 - smooth(abs(y - 1.725), .06, .103)) * (1 - smooth(side, .32, .42)) : 0
  const back = x < 0 ? (1 - smooth(side, .29, .41)) * (1 - smooth(y, 2.26, 2.47)) : 0
  return Math.max(band, tie, back) * smooth(y, 1.51, 1.655) * (1 - smooth(y, 2.43, 2.57))
}

const wool = new THREE.Color(0xaa8e70), reed = new THREE.Color(0x81664f)
const cream = new THREE.Color(0xe2cfad), ash = new THREE.Color(0x887e70)

/** Fit against the already sculpted torso, before adding the hairs. Search
 * from outside so the band follows the rounded shoulder as well as the neck. */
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

export function makePack(b: YetiSkeleton, flank: Hold, width: number, mobile: boolean, detail: number) {
  const load = joint(b.chest, 'Sling', -.46 * width, .15)
  const bones = [...flank.bones, load]
  const skeleton = new THREE.Skeleton(bones as THREE.Bone[], bones.map(j => restOf(j, b.root).invert()))
  const cloth = wovenWool(mobile, { dyedVertices: true })
  const meshes: THREE.SkinnedMesh[] = []
  const triangles = [0, 0, 0]
  const fit = (skin: THREE.BufferGeometry, level: number) => {
    if (level === 2) return
    const simple = level === 1 || (mobile && !detail)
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
        if (suspended) shares.set(load, 1)
        else flank.weigh(p, 1, shares)
        grip(shares, bones, slots, weights)
        if (i && j) indices.push(index-cols-2, index-cols-1, index, index-cols-2, index, index-1)
      }
    }

    const onSkin = fitter(skin)
    const border = (_t: number, u: number) => u === 0 || u === 1 ? reed : u === .5 ? wool : cream
    for (const s of sides) {
      strip(simple ? 10 : 24, simple ? 2 : 6, (t, u) => {
        const a = -.407 + t * (PI + .83)
        return onSkin(a, s * (width * angleZ(a) + (u - .5) * .145), (simple ? .053 : .032) + .012 * sin(PI*u))
      }, border, 1.86, .145)
    }
    // The left end of a broad belt threads through a folded loop on the right.
    strip(simple ? 6 : 14, simple ? 1 : 4, (t, u) => {
      const z = (t - .5) * .76 * width
      const a = Math.atan2(-.135 + (u - .5) * .118, .52 * width * Math.sqrt(1 - (z / (.595 * width)) ** 2))
      return onSkin(a, z, .063 + .014 * sin(PI * u))
    }, border, .81, .118)
    if (!simple) strip(6, 4, (t, u) => onSkin(-.425 + .38 * t, (u - .5) * .085, .075 + .046 * sin(PI * t)), () => cream, .23, .085)

    // A narrow saddle beneath the hips flares into a deep U at the back.
    // The two cutaways below its wings are left open for the legs.
    const x0 = -.46 * width
    const rows = [
      [.02, .01, .094, 1.966], [-.23, .018, .109, 2.005],
      [-.395, .065, .166, 2.018], [-.502, .13, .216, 2.085],
      [-.52, .23, .249, 2.153], [-.504, .46, .268, 2.242],
      [-.48, .53, .271, 2.304],
    ]
    const curve = (t: number, u: number) => {
      const [back, reach, half, y] = rows[Math.round(t * (rows.length - 1))]
      const v = 2 * u - 1
      return new V(x0 + back + reach * v*v, y + .018 * v*v, half * sin(v * PI / 2))
    }
    const segments = simple ? 6 : 18
    strip(6, segments, curve, (t, u) => u === 0 || u === 1 ? reed : t < .4 ? ash : wool, .82, .96, true)
    strip(segments, simple ? 4 : 8, (t, u) => {
      const p = curve(1, t), v = t * 2 - 1
      const outward = new V(-Math.cos(v * PI / 2), 0, v).normalize()
      p.y += .037 * sin(u * 2 * PI)
      return p.addScaledVector(outward, .037 * Math.cos(u * 2 * PI))
    }, (_t, u) => u === .5 ? reed : cream, 1.23, .23, true)
    for (const s of sides) {
      // Bind the underside of each opening back into the shoulder strap.
      strip(simple ? 2 : 6, simple ? 1 : 3, (t, u) => new V(
        x0 - .413 + .55 * t, 2.056 - .24 * t + .058 * (u - .5), s * (.164 + .19 * t + .116 * sin(PI * t))),
      () => reed, .64, .058, true)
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
    const mesh = new THREE.SkinnedMesh(geo, cloth)
    mesh.name = b.root.name + (level ? ', middle wool pack' : ', near wool pack')
    mesh.bind(skeleton, new THREE.Matrix4())
    mesh.frustumCulled = false
    mesh.castShadow = mesh.receiveShadow = !mobile
    mesh.visible = level === 0
    b.root.add(mesh)
    meshes.push(mesh)
  }
  return {
    fit, triangles, meshes, load,
    show(level: number) { meshes.forEach((m, i) => { m.visible = i === level }) },
    dispose() {
      for (const mesh of meshes) { mesh.removeFromParent(); mesh.geometry.dispose() }
      skeleton.dispose()
      cloth.dispose()
    },
  }
}

export type YetiPack = ReturnType<typeof makePack>
