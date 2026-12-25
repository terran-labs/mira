import * as THREE from 'three/webgpu'
import { rng } from '../../../terrain/noise'

// The two cheeks share one generated pattern. A single filtered read keeps
// the small speckles from flickering as the whole colony bends in the sun.
export function gardenEelCoat() {
  const w = 64, h = 512, data = new Uint8Array(w*h*4), random = rng(1065)
  const pixel = (x: number, y: number, rgb: number) => {
    const i = (y*w + x)*4
    data[i] = rgb >> 16
    data[i+1] = rgb >> 8
    data[i+2] = rgb
    data[i+3] = 255
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) pixel(x,y,0xfff5ce)

  // Vertical coordinates are millimetres above the foot of the eel.
  function mark(u: number, mm: number, rx: number, ry: number, shade: number) {
    const cx = u*w, cy = mm*h/400, a = rx*w, b = ry*h/400
    for (let y = Math.max(0, Math.floor(cy-b)); y < Math.min(h,cy+b); y++) {
      for (let x = Math.max(0, Math.floor(cx-a)); x < Math.min(w,cx+a); x++) {
        if (((x+.5-cx)/a)**2 + ((y+.5-cy)/b)**2 < 1) pixel(x,y,shade)
      }
    }
  }
  for (let i = 0; i < 360; i++) {
    const u = random(), mm = random()*396, size = 1.1 + 1.85*random()
    if (mm > 355 && u > .45) continue
    mark(u, mm, size / (mm > 342 ? 78 : 44), size, i%3 ? 0x483128 : 0x86704e)
  }
  for (const [u,y,r] of [[.38,88,8],[.56,213,9],[.47,309,8.5]]) mark(u,y,r/38,r,0x211e27)

  // From the neck up the pattern is projected across the side of the head.
  // Keep the iris round and tip both ends of the mouth up a little.
  const cheek = (x: number, y: number, r: number, shade: number) => mark((x+12)/78,y,r/78,r,shade)
  cheek(32,375,12,0xffedb3)
  cheek(32,375,10.8,0x402620)
  cheek(32,375,9.3,0xe9a349)
  cheek(32,375,7.7,0x121524)
  cheek(35,379,2.4,0xffffff)
  for (let x = 46; x <= 65; x++) cheek(x,382 + .045*(x-53)**2,1.2,0x65372a)

  const map = new THREE.DataTexture(data,w,h)
  map.colorSpace = THREE.SRGBColorSpace
  map.magFilter = THREE.LinearFilter
  map.minFilter = THREE.LinearMipmapLinearFilter
  map.generateMipmaps = true
  map.needsUpdate = true
  return map
}

// Height, forward offset, fore and aft radius, width and drop at the chin.
// More of the cuts are in the neck and snout, where the silhouette turns.
export function gardenEelGeometry(level: 0 | 1 | 2) {
  const stations = [
    [.002, 0, .016, .016, 0],
    [.091,-.002, .017, .017, 0],
    [.184,-.005, .017, .016, 0],
    [.267,-.004, .016, .015, 0],
    [.313, .001, .016, .015, .002],
    [.340, .007, .018, .017, .006],
    [.358, .016, .021, .020, .010],
    [.373, .029, .021, .023, .015],
    [.383, .043, .016, .021, .014],
    [.390, .053, .010, .013, .009],
  ]
  const rows = [[0,1,2,3,4,5,6,7,8,9],[0,2,4,6,7,9],[0,4,7]][level]
  const count = [10,6,4][level]
  const positions: number[] = [], colors: number[] = [], uv: number[] = [], indices: number[] = []
  function vertex(x: number, y: number, z: number, across: number) {
    positions.push(x,y,z)
    const cheek = THREE.MathUtils.smoothstep(y,.302,.345)
    uv.push(THREE.MathUtils.lerp(across,(x+.012)/.078,cheek), y/.4)
    colors.push(.95+.05*across,.85+.15*across,.7+.3*across)
  }
  vertex(0,0,0,.5)
  for (const row of rows) {
    const [height,offset,radius,width,drop] = stations[row]
    const start = positions.length / 3
    for (let i = 0; i < count; i++) {
      const angle = 2*Math.PI*i/count
      const front = Math.cos(angle), side = Math.sin(angle)
      vertex(offset+front*radius, height-front*drop, -side*width, .5+.5*front)
      const a = start+i, b = start+(i+1)%count
      if (start === 1) indices.push(0,b,a)
      else indices.push(a-count,b-count,b, a-count,b,a)
    }
  }
  const tip = positions.length/3, last = tip-count
  vertex(.059,.4,0,.5)
  for (let i = 0; i < count; i++) indices.push(tip,last+i,last+(i+1)%count)

  // Tangents across opposite neighbours keep each ring lit symmetrically.
  // Triangle averages pulled the highlight diagonally down the long neck.
  const normals = [0,-1,0]
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3()
  for (let i = 1; i < tip; i++) {
    const first = i - (i-1)%count
    a.fromArray(positions,3*(first+(i-first+1)%count)).sub(c.fromArray(positions,3*(first+(i-first+count-1)%count)))
    b.fromArray(positions,3*Math.min(tip,i+count)).sub(c.fromArray(positions,3*Math.max(0,i-count)))
    a.cross(b).normalize().toArray(normals,normals.length)
  }
  normals.push(.6,.8,0)
  const mesh = new THREE.BufferGeometry()
  mesh.setAttribute('position',new THREE.Float32BufferAttribute(positions,3))
  mesh.setAttribute('color',new THREE.Float32BufferAttribute(colors,3))
  mesh.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2))
  mesh.setAttribute('normal',new THREE.Float32BufferAttribute(normals,3))
  mesh.setIndex(indices)
  return mesh
}
