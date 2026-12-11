import { loadWorld } from '../cinema-scout/world'
const w = loadWorld({ kind: 'alpine', seed: 27 })
for (const [x, y, z] of process.argv.slice(2).map(s => s.split(',').map(Number))) console.log(x, z, 'body', y, 'ground', w.ground(x, z).toFixed(2), 'body over ground', (y - w.ground(x, z)).toFixed(2))
