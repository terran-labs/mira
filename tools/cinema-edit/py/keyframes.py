"""Measure where a track's musical events land against a shared keyframe plan, and how it changes.

    .venv/bin/python -I py/keyframes.py <track.wav> <plan.json> [analysis.json]

Works on fixed 0.15 s frames rather than detected beats, because a near-silent intro has no beats.
For each keyframe it finds, within two bars either side, the moment where the two bars after differ
most from the two bars before (loudness, low end, brightness and onset activity, each normalised),
and reports its offset and whether energy rises or falls there. It also reports, per planned section,
loudness, low end and brightness, and per bar how much the sound moves from the bar before (a track
that loops without change scores low). Nothing here listens; these are measurements.
Prints JSON.
"""
import json
import sys

import numpy as np
import librosa

wav, plan_path = sys.argv[1], sys.argv[2]
analysis = json.load(open(sys.argv[3])) if len(sys.argv) > 3 else None
plan = json.load(open(plan_path))
bar = plan["barSeconds"]

y, sr = librosa.load(wav, sr=22050, mono=True)
hop = int(0.15 * sr)
rms = librosa.feature.rms(y=y, frame_length=2 * hop, hop_length=hop)[0]
db = 20 * np.log10(rms + 1e-9)
S = np.abs(librosa.stft(y, n_fft=2048, hop_length=hop))
freqs = librosa.fft_frequencies(sr=sr, n_fft=2048)
low = 20 * np.log10(np.sqrt((S[(freqs >= 35) & (freqs <= 150)] ** 2).mean(axis=0)) + 1e-9)
centroid = librosa.feature.spectral_centroid(S=S, sr=sr)[0]
onset = librosa.onset.onset_strength(S=librosa.amplitude_to_db(S), sr=sr, hop_length=hop)
n = min(len(db), len(low), len(centroid), len(onset))
db, low, centroid, onset = db[:n], low[:n], centroid[:n], onset[:n]
t = np.arange(n) * hop / sr


def z(x):
    return (x - np.median(x)) / (np.std(x) + 1e-9)


feats = np.vstack([z(db), z(low), z(centroid), z(onset)])
w = int(round(2 * bar / (hop / sr)))  # two bars of frames


def novelty(i):
    if i - w < 0 or i + w > n:
        return 0.0, 0.0
    a, b = feats[:, i - w:i].mean(axis=1), feats[:, i:i + w].mean(axis=1)
    return float(np.linalg.norm(b - a)), float(db[i:i + w].mean() - db[i - w:i].mean())


keyframes = []
for k in plan["keyframes"]:
    lo = max(w, int((k["seconds"] - 2 * bar) / (hop / sr)))
    hi = min(n - w, int((k["seconds"] + 2 * bar) / (hop / sr)))
    best = max(range(lo, hi + 1), key=lambda i: novelty(i)[0]) if hi > lo else lo
    strength, rise = novelty(best)
    keyframes.append({
        "name": k["name"], "planned": k["seconds"], "measured": round(float(t[best]), 2),
        "offset": round(float(t[best] - k["seconds"]), 2),
        "offsetBeats": round(float((t[best] - k["seconds"]) / plan["beatSeconds"]), 1),
        "change": round(strength, 2), "loudnessChangeDb": round(rise, 1),
    })

sections = []
for s in plan["sections"]:
    a, b = s["fromBar"] * bar, (s["fromBar"] + s["bars"]) * bar
    m = (t >= a) & (t < b)
    if not m.any():
        continue
    sections.append({"name": s["name"], "from": round(a, 1), "to": round(b, 1),
                     "loudnessDb": round(float(db[m].mean()), 1), "lowDb": round(float(low[m].mean()), 1),
                     "brightnessHz": round(float(centroid[m].mean())), "activity": round(float(onset[m].mean()), 2)})

# Movement per bar: distance between each bar's mean features and the bar before.
bars = int(t[-1] // bar)
means = [feats[:, (t >= i * bar) & (t < (i + 1) * bar)].mean(axis=1) for i in range(bars)]
movement = [round(float(np.linalg.norm(means[i] - means[i - 1])), 2) for i in range(1, bars)]

tempo = None
if analysis:
    b = np.array(analysis["beats"])
    d = np.array(analysis["downbeats"])
    fits = []
    for times, per in ((b, 1), (d, 4)):
        if len(times) > 4:
            f = np.polyfit(np.arange(len(times)), times, 1)
            fits.append((float(np.abs(times - np.polyval(f, np.arange(len(times)))).max()), f[0] / per))
    if fits:
        drift, period = min(fits)
        tempo = {"bpm": round(60 / period, 2), "beatDriftMs": round(drift * 1000), "firstDownbeat": round(float(d[0]), 2) if len(d) else None}

audible = np.nonzero(np.abs(y) > 10 ** (-60 / 20))[0]
print(json.dumps({
    "length": round(len(y) / sr, 2),
    "soundStarts": round(audible[0] / sr, 2) if len(audible) else None,
    "soundEnds": round(audible[-1] / sr, 2) if len(audible) else None,
    "firstBarLoudnessDb": round(float(db[t < bar].mean()), 1),
    "tempo": tempo, "keyframes": keyframes, "sections": sections,
    "movementPerBar": movement, "movementMean": round(float(np.mean(movement)), 2),
    "timingError": round(float(np.mean([abs(k["offset"]) for k in keyframes])), 2),
}))
