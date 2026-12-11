"""Kept spans by sound: log-mel and chroma correlation of each kept span against the base, with a
control (the same span against a different take, 401, at the same musical position) and level steps
in the base at the same points as the edit's seams.
    .venv/bin/python -I kept_similarity.py <edited> <base> <control take>"""
import json, sys
import librosa, numpy as np
ed, bd, cd = sys.argv[1:4]
SR = 22050
y, _ = librosa.load(f"{ed}/track.wav", sr=SR, mono=True)
yb, _ = librosa.load(f"{bd}/track.wav", sr=SR, mono=True)
yc, _ = librosa.load(f"{cd}/track.wav", sr=SR, mono=True)
m = json.load(open(f"{ed}/map.json"))["chunks"]
seg = lambda x, a, b: x[int(a * SR):int(b * SR)]
def feats(x):
    mel = librosa.power_to_db(librosa.feature.melspectrogram(y=x, sr=SR, n_mels=64, hop_length=512))
    ch = librosa.feature.chroma_cqt(y=x, sr=SR, hop_length=512)
    return mel, ch
def corr(a, b):
    n = min(a.shape[1], b.shape[1]); return float(np.corrcoef(a[:, :n].ravel(), b[:, :n].ravel())[0, 1])
rms = lambda x: 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-9)
out = []
for c in m:
    if c["kind"] != "keep": continue
    a, b = c["from"] + 0.5, c["to"] - 0.5
    E = feats(seg(y, c["at"] + 0.5, c["at"] + 0.5 + (b - a))); B = feats(seg(yb, a, b)); C = feats(seg(yc, a, b))
    out.append({"base": [round(c["from"], 2), round(c["to"], 2)], "melVsBase": round(corr(E[0], B[0]), 3), "chromaVsBase": round(corr(E[1], B[1]), 3),
                "control_melOther": round(corr(C[0], B[0]), 3), "control_chromaOther": round(corr(C[1], B[1]), 3)})
steps = []
for i, c in enumerate(m[1:], 1):
    t = c["at"]; prev = m[i - 1]
    bt = c["from"] if c["kind"] == "keep" else (prev["to"] if prev["kind"] == "keep" else None)
    es = rms(seg(y, t, t + 0.5)) - rms(seg(y, t - 0.5, t))
    bs = None if bt is None else rms(seg(yb, bt, bt + 0.5)) - rms(seg(yb, bt - 0.5, bt))
    steps.append({"at": round(t, 2), "editStepDb": round(float(es), 2), "baseStepAtSamePointDb": None if bs is None else round(float(bs), 2)})
print(json.dumps({"kept": out, "seamSteps": steps}, indent=1))
