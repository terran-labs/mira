"""splice.py <base track.wav> <edited track.wav> <s0> <s1> <out.wav> : base everywhere except [s0, s1], where
the edited track is used, with 30 ms equal-power crossfades at both ends. Prints the identity check."""
import sys, numpy as np, soundfile as sf
b, sr = sf.read(sys.argv[1], always_2d=True, dtype='float64'); e, sr2 = sf.read(sys.argv[2], always_2d=True, dtype='float64')
assert sr == sr2
s0, s1, out = float(sys.argv[3]), float(sys.argv[4]), sys.argv[5]
X = int(0.03 * sr); a, z = int(s0 * sr), int(s1 * sr)
n = max(len(b), z + X) if s1 < len(b) / sr else len(e)
o = np.zeros((max(len(b), len(e)) if s1 >= len(b) / sr - 0.01 else len(b), b.shape[1]))
o[:len(b)] = b
w = np.sin(np.linspace(0, np.pi / 2, X))[:, None]
o[a:a + X] = b[a:a + X] * np.cos(np.linspace(0, np.pi / 2, X))[:, None] + e[a:a + X] * w
end = min(z, len(e)) if s1 < len(b) / sr - 0.01 else len(e)
o[a + X:end] = e[a + X:end]
if s1 < len(b) / sr - 0.01:
    o[z:z + X] = e[z:z + X] * np.cos(np.linspace(0, np.pi / 2, X))[:, None] + b[z:z + X] * w
    o = o[:len(b)]
else:
    o = o[:len(e)]
sf.write(out, o, sr, subtype='PCM_24')
y, _ = sf.read(out, always_2d=True, dtype='int32'); r, _ = sf.read(sys.argv[1], always_2d=True, dtype='int32')
n0 = min(len(y), len(r))
same_before = bool(np.array_equal(y[:a], r[:a]))
same_after = bool(np.array_equal(y[z + X:n0], r[z + X:n0])) if s1 < len(r) / sr - 0.01 else None
print(f'wrote {out}: {len(y) / sr:.3f} s; identical to base before {s0} s: {same_before}; after {s1 + 0.03:.2f} s: {same_after}')
