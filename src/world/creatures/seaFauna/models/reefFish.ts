import * as THREE from 'three/webgpu'
import { schoolEye } from './schoolEye'

export const REEF_FISH_LENGTH = [.18, .09, .14] as const

// Stations from the snout to the tips of the caudal fin, in fractions of total length.
// Distance, dorsal height, belly depth, half beam. The last ring folds into a fork.
const profiles = [
  [ // Yellow tang, steep forehead and two tall sails
    [.06,.033,.04,.03],[.12,.086,.097,.052],[.17,.153,.146,.066],[.21,.202,.18,.077],
    [.25,.245,.213,.083],[.34,.304,.248,.092],[.46,.345,.268,.095],[.58,.315,.244,.078],
    [.68,.226,.177,.053],[.755,.066,.052,.029],[.82,.046,.042,.018],[1,.138,.128,.006],
  ],
  [ // Blue-green chromis, low shoulders and a very deep tail fork
    [.045,.042,.036,.03],[.085,.069,.067,.049],[.12,.095,.081,.059],[.16,.115,.107,.066],
    [.20,.13,.117,.072],[.31,.155,.144,.085],[.425,.171,.139,.082],[.53,.147,.112,.068],
    [.63,.109,.091,.045],[.726,.04,.033,.023],[.78,.028,.028,.017],[1,.186,.176,.005],
  ],
  [ // Butterflyfish, long narrow snout below the eye and a vaulted back
    [.095,.016,.025,.019],[.165,.064,.063,.03],[.21,.148,.094,.046],[.247,.215,.151,.056],
    [.284,.258,.186,.065],[.37,.315,.242,.073],[.49,.341,.267,.076],[.596,.34,.243,.065],
    [.72,.266,.17,.048],[.79,.12,.082,.028],[.84,.054,.049,.016],[1,.116,.108,.006],
  ],
]

const stations = [[0,1,2,3,4,6,8,9,10,11], [1,3,6,8,10,11], [1,3,6,10,11]]
const gold = new THREE.Color(0xffc414), lemon = new THREE.Color(0xfff63d)
const teal = new THREE.Color(0x087489), turquoise = new THREE.Color(0x4bf4d6)
const cream = new THREE.Color(0xfffcdb), ink = new THREE.Color(0x13253b)

export function reefFishGeometry(species: 0 | 1 | 2, level: 0 | 1 | 2) {
  const length = REEF_FISH_LENGTH[species], profile = profiles[species]
  const count = [12, 8, 4][level]
  const positions: number[] = [], colors: number[] = [], indices: number[] = [], uv: number[] = []
  const tint = new THREE.Color()
  const eyes: number[] = []
  const high = Math.max(...profile.map(p => p[1])), low = Math.max(...profile.map(p => p[2]))
  function vertex(u: number, y: number, z: number) {
    positions.push((.5 - u) * length, y * length, z * length)
    colors.push(tint.r, tint.g, tint.b)
    uv.push(u, (y + low) / (high + low))
  }
  const snout = [-.03, 0, -.086][species]
  tint.copy(species === 0 ? gold : species === 1 ? teal : cream)
  vertex(0, snout, 0)

  for (const i of stations[level]) {
    const [u, up, down, width] = profile[i]
    const first = colors.length / 3
    for (let k = 0; k < count; k++) {
      const angle = 2 * Math.PI * k / count
      const h = Math.cos(angle), side = Math.sin(angle)
      const across = Math.abs(k - count / 2)
      const eye = i === 3 && across === count / 4
      const fin = i === 6 && across === Math.max(1, count / 4 - 1)
      const fork = i === 11 ? [ .04, .172, .012 ][species] * (1 - Math.abs(h)) : 0
      // Keep the dorsal and anal edges fine, flaring the paired fins out of the flank.
      let y = h * (h > 0 ? up : down)
      if (i < 5) y += (1 - Math.abs(h)) * (i <= 1 ? snout : .031)
      if (fin) y = -.056
      const z = width * side * (1 - .46 * Math.abs(h)) + (fin ? Math.sign(side) * .071 : 0)
      if (species === 0) {
        tint.lerpColors(lemon, gold, Math.abs(h) * .8 + .14)
        if (i === 9 && Math.abs(h) < .1) tint.copy(cream)
      } else if (species === 1) {
        tint.lerpColors(turquoise, teal, Math.max(0, h))
        if (h < 0) tint.lerp(cream, -.87 * h)
      } else {
        tint.lerpColors(cream, gold, THREE.MathUtils.smoothstep(h, .34, .72))
        if (i === 3 || (i === 4 && h > .7)) tint.copy(ink)
      }
      if (fin) tint.lerp(species === 1 ? teal : gold, .65)
      if (eye && level < 2) eyes.push(first+k)
      vertex(u - fork + (fin ? .08 : 0), y, z)
      const a = first + k, b = first + (k+1) % count
      if (first === 1) indices.push(0, a, b)
      else indices.push(a-count, a, b, a-count, b, b-count)
    }
  }
  const end = positions.length / 3
  vertex([.968,.841,.994][species], 0, 0)
  for (let k = 0; k < count; k++) indices.push(end, end-count+(k+1)%count, end-count+k)
  for (const eye of eyes) schoolEye(positions,colors,uv,indices,eye,.031*length,level===0)
  const mesh = new THREE.BufferGeometry()
  mesh.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  mesh.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3))
  mesh.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
  mesh.setIndex(indices)
  mesh.computeVertexNormals()
  return mesh
}
