// Every vehicle in Ride at 2.43 s after a swap, before and after #831.
// node tools/fleet-sheet-831.cjs <sharp module folder> <mira-out folder> <out folder>
const [sharpAt, root, out] = process.argv.slice(2)
const sharp = require(sharpAt), path = require('node:path')
const KINDS = [['rey', 'Rey'], ['buggy', 'Buggy'], ['jet', 'Jet'], ['hovercraft', 'Hovercraft'], ['cyber', 'Cyber'], ['omega', 'Omega']]
const BUILDS = [['before', 'Before: v26.12.2309'], ['after', 'After: the #831 fix']]
const text = (w, h, s, size) => Buffer.from(`<svg width="${w}" height="${h}"><rect width="100%" height="100%" fill="#111"/><text x="8" y="${h - 9}" font-size="${size}" font-family="Helvetica" fill="#fff">${s}</text></svg>`)
async function sheet(size, w, h, across) {
  // Desktop: one row a vehicle, before beside after. Phone: one column a vehicle, before above after.
  const tiles = [], L = 30
  for (const [k, [kind, name]] of KINDS.entries()) for (const [b, [build, label]] of BUILDS.entries()) {
    const left = (across ? b : k) * (w + 6), top = (across ? k : b) * (h + L + 6)
    const file = path.join(root, `fleet831b-${build}-${size}`, `${size}-${kind}-ride-h18.6-f146.png`)
    tiles.push({ input: text(w, L, across ? `${name}. ${label}` : `${name}, ${build}`, 17), left, top }, { input: await sharp(file).resize(w, h).png().toBuffer(), left, top: top + L })
  }
  const width = (across ? 2 : 6) * (w + 6) - 6, height = (across ? 6 : 2) * (h + L + 6) - 6
  await sharp({ create: { width, height, channels: 3, background: '#333' } }).composite(tiles).png().toFile(path.join(out, `fleet831-${size}.png`))
}
Promise.all([sheet('desktop', 800, 450, true), sheet('phone', 260, 563, false)]).then(() => console.log('sheets written'))
