// ASCII map of free water for a submerged run: '.' free (deep enough, clear of kelp), '#' too shallow
// or dry, 'k' within the kelp margin, 'K' a kelp stalk, '*' a path point. 2 m a character.
import { loadWorld } from '../cinema-scout/world'
import { scenery } from '../cinema-scout/scenery'
const [x0, z0, x1, z1] = [-360, 280, -160, 380]
const w = loadWorld({ kind: 'alpine', seed: 7 }), sc = scenery(w)
const minDepth = 3.5, kelpR = 5.3
for (let z = z0; z <= z1; z += 2) {
  let row = ''
  for (let x = x0; x <= x1; x += 2) {
    const d = w.depth(x, z), near = sc.kelp.near(x, z, kelpR)
    row += sc.kelp.near(x, z, 1).length ? 'K' : d < minDepth ? (d > 0 ? ':' : '#') : near.length ? 'k' : '.'
  }
  console.log(String(z).padStart(4), row)
}
console.log('x from', x0, 'to', x1, 'step 2; channel -237.9,325.5 to -286.1,338.5')
