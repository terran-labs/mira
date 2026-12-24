// Which part of a spring mouth's apron is bare (#819)? For each surveyed outlet, build the near volume
// and report where hillside vertices lose their cover, and how much of the skin that is.
//   npx tsx tools/spring-apron.mts ice:7 alpine:894493
const root = process.cwd()
const { applyPlanet } = await import(root + '/src/world/planets.ts')
const { generateTerrain } = await import(root + '/src/world/terrain/generate.ts')
const { sealSeam } = await import(root + '/src/world/terrain/sampler.ts')
const { currentTerrainSettings } = await import(root + '/src/world/terrain/settings.ts')
const { toLocal, floorAt, rockField, centreline } = await import(root + '/src/world/terrain/caves/cavernShape.ts')
const { smoothstep } = await import(root + '/src/world/terrain/noise.ts')
const { applyRealHoleOpenings } = await import(root + '/src/world/terrain/caves/realHoles.ts')
const { buildCavernVolume } = await import(root + '/src/world/terrain/caves/cavernVolume.ts')

const range = () => ({ lo: Infinity, hi: -Infinity })
const grow = (r: { lo: number; hi: number }, v: number) => { if (v < r.lo) r.lo = v; if (v > r.hi) r.hi = v }
const show = (r: { lo: number; hi: number }) => `${r.lo.toFixed(1)}..${r.hi.toFixed(1)}`

for (const arg of process.argv.slice(2)) {
  const [type, seeds] = arg.split(':')
  for (const seed of seeds.split(',').map(Number)) {
    applyPlanet(type, seed, { fresh: true, nameSeed: 165886336, resetWorld: true })
    const data = generateTerrain(seed, currentTerrainSettings())
    sealSeam(data); applyRealHoleOpenings(data)
    for (const c of data.caverns ?? []) {
      if (!c.springSurvey) continue
      const v = buildCavernVolume(data, c, 1)
      const g = v.ground, cover = g.cover
      if (!cover) { console.log(type, seed, 'no cover'); continue }
      const local = { s: 0, t: 0 }, sample = { value: 0, skin: 0 }
      // The trench in front of the roof: upward rock faces before the portal, by the material they draw with
      // (the terrain's above the split, cave rock below it).
      {
        const r = v.rock
        let asHill = 0, asRock = 0
        for (let i = 0; i < r.indices.length; i += 3) {
          const ia = r.indices[i], ib = r.indices[i + 1], ic = r.indices[i + 2]
          const ny = (r.normals[ia * 3 + 1] + r.normals[ib * 3 + 1] + r.normals[ic * 3 + 1]) / 3
          if (ny < 0.38) continue
          toLocal(c, r.positions[ia * 3] + c.centreX, r.positions[ia * 3 + 2] + c.centreZ, local)
          if (local.s > c.portal + 2) continue
          const a = ia * 3, b2 = ib * 3, d = ic * 3
          const ux = r.positions[b2] - r.positions[a], uy = r.positions[b2 + 1] - r.positions[a + 1], uz = r.positions[b2 + 2] - r.positions[a + 2]
          const vx = r.positions[d] - r.positions[a], vy = r.positions[d + 1] - r.positions[a + 1], vz = r.positions[d + 2] - r.positions[a + 2]
          const tri = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
          if ((r.skin[ia] + r.skin[ib] + r.skin[ic]) / 3 >= 0.14) asHill += tri
          else asRock += tri
        }
        console.log(`${type} ${seed} outlet at ${c.x.toFixed(0)},${c.z.toFixed(0)} trench floor: ${asHill.toFixed(0)} m2 in the terrain's material, ${asRock.toFixed(0)} m2 in cave rock`)
      }
      // What the field alone called bare, before the distance to the real cut edge was applied.
      const old = new Float32Array(cover.length).fill(1)
      for (let i = 0; i < cover.length; i++) {
        const wx = g.positions[i * 3] + c.centreX, wy = g.positions[i * 3 + 1], wz = g.positions[i * 3 + 2] + c.centreZ
        toLocal(c, wx, wz, local)
        const height = wy - floorAt(c, local.s), s = local.s
        if (!(s > -6 && s < c.portal + 2 && height > -3 && height < 6.1)) continue
        const d = rockField(c, s, local.t, wy, wy + 8, sample).value
        old[i] = 1 - smoothstep(0.9, 0.25, d) * smoothstep(-3, -0.3, height) * smoothstep(6.1, 4.55, height) * smoothstep(-6, -2, s)
      }
      // Bands: any loss, and loss past the split that hands a triangle to the cave's rock material.
      for (const [label, limit] of [['any', 1], ['bare', 0.45]] as const) {
        const S = range(), T = range(), H = range(), D = range()
        let n = 0, under = 0, roof = 0
        for (let i = 0; i < cover.length; i++) {
          if (cover[i] >= limit) continue
          n++
          const wx = g.positions[i * 3] + c.centreX, wy = g.positions[i * 3 + 1], wz = g.positions[i * 3 + 2] + c.centreZ
          toLocal(c, wx, wz, local)
          const height = wy - floorAt(c, local.s)
          grow(S, local.s); grow(T, local.t - centreline(c, local.s)); grow(H, height)
          grow(D, rockField(c, local.s, local.t, wy, wy + 8, sample).value)
          if (height < 0.3) under++
          if (height > 3) roof++
        }
        let area = 0, total = 0, before = 0
        for (let i = 0; i < g.indices.length; i += 3) {
          const a = g.indices[i] * 3, b = g.indices[i + 1] * 3, d = g.indices[i + 2] * 3
          const ux = g.positions[b] - g.positions[a], uy = g.positions[b + 1] - g.positions[a + 1], uz = g.positions[b + 2] - g.positions[a + 2]
          const vx = g.positions[d] - g.positions[a], vy = g.positions[d + 1] - g.positions[a + 1], vz = g.positions[d + 2] - g.positions[a + 2]
          const tri = 0.5 * Math.hypot(uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx)
          total += tri
          if (Math.min(cover[g.indices[i]], cover[g.indices[i + 1]], cover[g.indices[i + 2]]) < limit) area += tri
          if (Math.min(old[g.indices[i]], old[g.indices[i + 1]], old[g.indices[i + 2]]) < limit) before += tri
        }
        console.log(`${type} ${seed} outlet at ${c.x.toFixed(0)},${c.z.toFixed(0)} half=${c.tunnelHalf.toFixed(1)} portal=${c.portal} ${label}: verts=${n} area=${area.toFixed(0)}m2 (field only ${before.toFixed(0)}) of ${total.toFixed(0)} s=${show(S)} t=${show(T)} height=${show(H)} d=${show(D)} underFloor=${under} aboveThree=${roof}`)
      }
    }
  }
}
