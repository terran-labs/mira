"""One-line, measured description of a music candidate, for a listener choosing between tracks.

    .venv/bin/python -I py/describe.py <track.wav> <analysis.json>

Prints JSON: length, tempo from a straight-line fit of the downbeats (and how far bars stray from
it), the drop (where the kick returns after the longest low-end break, else the strongest hit), and
where the sound ends. Nothing here listens; it measures.
"""
import json
import sys

import numpy as np
import soundfile as sf
from scipy.signal import butter, sosfiltfilt

wav, analysis = sys.argv[1], sys.argv[2]
a = json.load(open(analysis))
y, sr = sf.read(wav)
y = y.mean(axis=1) if y.ndim > 1 else y
d = np.array(a["downbeats"])
# Tempo from the beats (a downbeat tracker can slip a beat and fake a drift); bpm = 60 / beat period.
# A break with no kick can make it skip beats instead. Fit both and keep the steadier: one beat per
# step for beats, four for downbeats.
b = np.array(a["beats"])
fits = []
for times, per in ((b, 1), (d, 4)):
    f = np.polyfit(np.arange(len(times)), times, 1)
    fits.append((float(np.abs(times - np.polyval(f, np.arange(len(times)))).max()), f[0] / per))
drift, period = min(fits)
res = np.array([drift])
fit = [period]

# Low-end breaks: 50 ms windows of the 35 to 130 Hz band more than 6 dB under the track's typical level.
low = sosfiltfilt(butter(4, [35, 130], "bandpass", fs=sr, output="sos"), y)
hop = int(0.05 * sr)
n = len(low) // hop
env = np.array([20 * np.log10(np.sqrt(np.mean(low[i * hop:(i + 1) * hop] ** 2)) + 1e-9) for i in range(n)])
typical = np.median(env[int(n * 0.2):int(n * 0.85)])
quiet = env < typical - 6
gaps, i = [], 0
end_zone = n * 0.88  # ignore the outro's decay
while i < n:
    if quiet[i]:
        j = i
        while j < n and quiet[j]:
            j += 1
        if (j - i) * 0.05 >= 0.3 and j < end_zone and i > 1:
            gaps.append((i * 0.05, j * 0.05))
        i = j
    else:
        i += 1
snap = lambda t: float(d[np.argmin(np.abs(d - t))])
drop, how = None, ""
if gaps:
    g = max(gaps, key=lambda g: g[1] - g[0])
    drop, how = snap(g[1]), f"kick returns after a {g[1] - g[0]:.1f} s break"
elif a.get("hits"):
    drop, how = a["hits"][0]["t"], "strongest hit (no clear break)"
audible = np.nonzero(np.abs(y) > 10 ** (-60 / 20))[0]
print(json.dumps({
    "length": round(len(y) / sr, 2),
    "bpm": round(60 / fit[0], 2),
    "beatDriftMs": round(float(np.abs(res).max()) * 1000),
    "drop": round(drop, 2) if drop is not None else None,
    "dropHow": how,
    "breaks": [[round(g0, 2), round(g1, 2)] for g0, g1 in gaps],
    "soundEnds": round(audible[-1] / sr, 2) if len(audible) else None,
}))
