import type { CavernVolume } from './cavernVolume'

/** The remnant of the hillside between a split bed and the water is
 * bare rock even when the terrain normal points straight up. Transfer
 * just those triangles to the existing wall batch before its material
 * split. The terrain collider already owns these exact positions. */
export function exposeSpringBanks(volume: CavernVolume, iso: number): CavernVolume {
  const { ground, rock } = volume
  const cover = ground.cover
  if (!cover) return volume
  const indices = ground.indices
  const remap = new Int32Array(cover.length).fill(-1)
  const bank: number[] = [], vertices: number[] = []
  const hill = new Uint32Array(indices.length)
  let count = 0
  const offset = rock.skin.length
  for (let i = 0; i < indices.length; i += 3) {
    if (Math.min(cover[indices[i]], cover[indices[i + 1]], cover[indices[i + 2]]) === 1) {
      hill[count++] = indices[i]
      hill[count++] = indices[i + 1]
      hill[count++] = indices[i + 2]
      continue
    }
    for (let j = i; j < i + 3; j++) {
      const v = indices[j]
      if (remap[v] < 0) {
        remap[v] = offset + vertices.length
        vertices.push(v)
      }
      bank.push(remap[v])
    }
  }
  if (!bank.length) return volume
  const append = (source: Float32Array, extra: Float32Array | number, stride = 1) => {
    const out = new Float32Array(source.length + vertices.length * stride)
    out.set(source)
    let at = source.length
    for (const v of vertices) {
      for (let k = 0; k < stride; k++) out[at++] = typeof extra === 'number' ? extra : extra[v * stride + k]
    }
    return out
  }
  const skin = append(rock.skin, cover)
  // Keep the uncut side well above the split threshold. Mapping intact
  // terrain to exactly the threshold paints the whole triangle as a
  // transition, including cliff faces many metres beyond the water.
  for (let i = offset; i < skin.length; i++) {
    const v = skin[i]
    skin[i] = v * (iso + (1 - iso) * v * v)
  }
  const joined = new Uint32Array(rock.indices.length + bank.length)
  joined.set(rock.indices)
  joined.set(bank, rock.indices.length)
  return {
    ...volume,
    ground: { ...ground, indices: hill.subarray(0, count), cover: undefined },
    rock: {
      positions: append(rock.positions, ground.positions, 3),
      normals: append(rock.normals, ground.normals, 3),
      volcanic: append(rock.volcanic, ground.volcanic),
      ao: append(rock.ao, ground.ao),
      occlusion: append(rock.occlusion, 1),
      fill: append(rock.fill, 0),
      mouth: append(rock.mouth, 0),
      glow: append(rock.glow, 0),
      indices: joined,
      skin,
    },
  }
}

function distantSpringIndices(positions: Float32Array, skin: Float32Array, indices: Uint32Array): Uint32Array {
  // Cluster only interior vertices. Keep the material split and the lip
  // in place so the hill and the mouth still meet at a distance.
  const bins = new Map<number, number>()
  const remap = new Uint32Array(skin.length)
  for (let i = 0; i < skin.length; i++) {
    if (skin[i] > 0) { remap[i] = i; continue }
    const x = Math.floor(positions[i * 3] / 2)
    const y = Math.floor(positions[i * 3 + 1] / 2)
    const z = Math.floor(positions[i * 3 + 2] / 2)
    const key = (y * 256 + z) * 256 + x
    let rep = bins.get(key)
    if (rep === undefined) { rep = i; bins.set(key, i) }
    remap[i] = rep
  }
  const out = new Uint32Array(indices.length)
  let count = 0
  for (let i = 0; i < indices.length; i += 3) {
    const a = remap[indices[i]], b = remap[indices[i + 1]], c = remap[indices[i + 2]]
    if (a === b || a === c || b === c) continue
    out[count++] = a
    out[count++] = b
    out[count++] = c
  }
  return out.slice(0, count)
}

/** A draw-only index list over the same rock surface. Never decimate
 * the river's collider or the boundary shared with the heightfield. */
export function distantSpring(source: CavernVolume): CavernVolume {
  const start = performance.now()
  const { rock } = source
  const indices = distantSpringIndices(rock.positions, rock.skin, rock.indices)
  return { ...source, rock: { ...rock, indices }, ms: performance.now() - start }
}
