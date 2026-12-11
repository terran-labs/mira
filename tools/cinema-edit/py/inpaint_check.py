"""Check an inpainted song against its base: kept spans unchanged, seams clean.

    .venv/bin/python -I inpaint_check.py <edited archive dir> <base archive dir>

Writes <edited>/align-brief.json and <edited>/align-plan.json (sections rebuilt from the chunk map so
py/lyrics_align.py can measure joins by section) and prints, as JSON:
  kept: per kept span, the best correlation of the edited audio against the base (after a +-60 ms
        alignment search), the lag found, and the level difference in dB;
  seams: per chunk boundary, the level step (RMS of 0.5 s before vs after, dB), the beat spacing on
        each side (s), and the chroma similarity (0..1) of 2 s before vs after.
"""
import json
import sys

import librosa
import numpy as np

ed, bd = sys.argv[1], sys.argv[2]
SR = 22050
y, _ = librosa.load(f"{ed}/track.wav", sr=SR, mono=True)
yb, _ = librosa.load(f"{bd}/track.wav", sr=SR, mono=True)
m = json.load(open(f"{ed}/map.json"))["chunks"]
brief = json.load(open(f"{ed}/brief.json"))
base_brief = json.load(open(f"{bd}/brief.json"))
bar = 240 / base_brief["tempo"]


def seg(x, a, b):
    return x[max(0, int(a * SR)):max(0, int(b * SR))]


def rms_db(x):
    return 20 * np.log10(np.sqrt(np.mean(x ** 2)) + 1e-9)


kept = []
for c in m:
    if c["kind"] != "keep":
        continue
    # Compare the middle of the span (edges blend into neighbours by design).
    pad = min(0.5, c["length"] / 4)
    b0, b1 = c["from"] + pad, c["to"] - pad
    e0 = c["at"] + pad
    ref = seg(yb, b0, b1)
    best = (-2, 0)
    for lag in range(-int(0.06 * SR), int(0.06 * SR) + 1, 11):
        cand = seg(y, e0 + lag / SR, e0 + lag / SR + (b1 - b0))
        n = min(len(cand), len(ref))
        if n < SR:
            continue
        r = float(np.corrcoef(ref[:n], cand[:n])[0, 1])
        if r > best[0]:
            best = (r, lag)
    cand = seg(y, e0 + best[1] / SR, e0 + best[1] / SR + (b1 - b0))
    kept.append({"base": [round(c["from"], 2), round(c["to"], 2)], "at": round(c["at"], 2), "correlation": round(best[0], 4),
                 "lagMs": round(best[1] / SR * 1000, 1), "levelDb": round(float(rms_db(cand) - rms_db(ref)), 2)})

tempo, beats = librosa.beat.beat_track(y=y, sr=SR, units="time")
chroma = librosa.feature.chroma_cqt(y=y, sr=SR, hop_length=512)
ct = librosa.frames_to_time(np.arange(chroma.shape[1]), sr=SR, hop_length=512)


def chroma_mean(a, b):
    sel = (ct >= a) & (ct < b)
    v = chroma[:, sel].mean(axis=1)
    return v / (np.linalg.norm(v) + 1e-9)


seams = []
for c in m[1:]:
    t = c["at"]
    bb = beats[(beats > t - 4) & (beats < t)]
    ba = beats[(beats > t) & (beats < t + 4)]
    seams.append({"at": round(t, 2), "into": c.get("name") or f"kept {c['from']:.2f}",
                  "levelStepDb": round(float(rms_db(seg(y, t, t + 0.5)) - rms_db(seg(y, t - 0.5, t))), 2),
                  "beatBefore": round(float(np.median(np.diff(bb))), 3) if len(bb) > 2 else None,
                  "beatAfter": round(float(np.median(np.diff(ba))), 3) if len(ba) > 2 else None,
                  "chromaSimilarity": round(float(chroma_mean(t - 2, t) @ chroma_mean(t, t + 2)), 3)})

# Word timings: the reply times only the new chunks; kept spans take the base's own timings, moved to
# where the span now sits. Written to merged-response.json for alignment, cues and pitch.
import os
bw = json.load(open(f"{bd}/merged-response.json" if os.path.exists(f"{bd}/merged-response.json") else f"{bd}/response.json"))["metadata"]["words_timestamps"]
nw = (json.load(open(f"{ed}/response.json")).get("metadata") or {}).get("words_timestamps") or []
merged = []
for c in m:
    a, b = c["at"] * 1000, (c["at"] + c["length"]) * 1000
    if c["kind"] == "new":
        merged += [dict(w, source="new") for w in nw if a - 50 <= w["start_ms"] < b]
    else:
        d = (c["at"] - c["from"]) * 1000
        merged += [dict(w, start_ms=round(w["start_ms"] + d), end_ms=round(w["end_ms"] + d), source="base")
                   for w in bw if c["from"] * 1000 <= w["start_ms"] < c["to"] * 1000]
strays = [w["word"] for w in nw if not any(c["kind"] == "new" and c["at"] * 1000 - 50 <= w["start_ms"] < (c["at"] + c["length"]) * 1000 for c in m)]
json.dump({"metadata": {"words_timestamps": merged}, "note": "new-chunk words from the reply, kept-span words from the base, moved", "strayReplyWords": strays}, open(f"{ed}/merged-response.json", "w"), indent=1)

# Sections for alignment: new chunks are their own section (glide is new); kept chunks split by the
# section each line came from; neighbours with the same section name merge.
structure = []
for s in brief["structure"]:
    if s.get("new"):
        groups = [(s["name"], s["lines"])]
    else:
        groups = []
        for line, sec in zip(s["lines"], s.get("sectionOf", [])):
            if groups and groups[-1][0] == sec:
                groups[-1][1].append(line)
            else:
                groups.append((sec, [line]))
    for name, lines in groups:
        if structure and structure[-1]["name"] == name:
            structure[-1]["lines"] += lines
        else:
            structure.append({"name": name, "lines": list(lines)})
json.dump({**brief, "structure": structure}, open(f"{ed}/align-brief.json", "w"), indent=2)
json.dump({"barSeconds": bar, "sections": [{"name": s["name"], "fromBar": 0} for s in structure]}, open(f"{ed}/align-plan.json", "w"), indent=2)
print(json.dumps({"replyWordsOutsideNewChunks": strays, "durationS": round(len(y) / SR, 2), "tempo": round(float(np.atleast_1d(tempo)[0]), 2), "kept": kept, "seams": seams}, indent=1))
