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
  for (let i = offset; i < skin.length; i++) skin[i] *= iso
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
