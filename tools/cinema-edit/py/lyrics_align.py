"""Align a song's returned word timings with its lyric sheet.

    python3 -I py/lyrics_align.py <brief.json> <response.json> <plan.json> [shift_seconds]

The brief holds the lyric lines per section; the response holds Eleven Music's words_timestamps (what
the service says it sang and when). Words are matched in order after normalising case and punctuation.
Reports the share of lyric words found, words the service added, each line's start and end, and how far
each section's first line lands from the section's planned start. `shift_seconds` is subtracted from
every timing (a whole-bar correction that removed the opening). The timings are the service's own
alignment: they say nothing about whether a word is clearly sung. Prints JSON.
"""
import difflib
import json
import re
import sys

brief = json.load(open(sys.argv[1]))
resp = json.load(open(sys.argv[2]))
plan = json.load(open(sys.argv[3]))
shift = float(sys.argv[4]) if len(sys.argv) > 4 else 0.0
norm = lambda w: re.sub(r"[^a-z0-9]", "", w.lower().replace("’", "'").replace("'", ""))

sheet = []  # (section, line index, word)
lines = []
for sec in brief["structure"]:
    for li, line in enumerate(sec.get("lines", [])):
        lines.append({"section": sec["name"], "text": line})
        for w in line.split():
            if norm(w):
                sheet.append((len(lines) - 1, norm(w)))
raw = [w for w in ((resp.get("metadata") or {}).get("words_timestamps") or []) if norm(w["word"])]
# A word returned with no duration was listed but not sung (seen in week 50: whole lines stacked at one
# instant). Those count as missing.
unsung = [w["word"] for w in raw if w["end_ms"] - w["start_ms"] < 20]
words = [w for w in raw if w["end_ms"] - w["start_ms"] >= 20]
sung = [norm(w["word"]) for w in words]
sm = difflib.SequenceMatcher(a=[s for _, s in sheet], b=sung, autojunk=False)
hit = {}
for a, b, size in sm.get_matching_blocks():
    for k in range(size):
        hit[a + k] = b + k
for i, line in enumerate(lines):
    idx = [j for j, (li, _) in enumerate(sheet) if li == i]
    found = [hit[j] for j in idx if j in hit]
    line["words"] = len(idx)
    line["matched"] = len(found)
    if found:
        line["start"] = round(words[min(found)]["start_ms"] / 1000 - shift, 2)
        line["end"] = round(words[max(found)]["end_ms"] / 1000 - shift, 2)
matched_b = set(hit.values())
extra = [w["word"] for k, w in enumerate(words) if k not in matched_b]
sections = []
bar = plan["barSeconds"]
for s in plan["sections"]:
    first = next((l for l in lines if l["section"] == s["name"] and "start" in l), None)
    planned = s["fromBar"] * bar
    sections.append({"section": s["name"], "planned": round(planned, 2),
                     "firstLineAt": first["start"] if first else None,
                     "offset": round(first["start"] - planned, 2) if first else None})
# Joins: the gap from each line's last word to the next line's first word; between sections it must be at
# least 0.5 s and never negative (the owner heard sections clipped together).
timed = [l for l in lines if "start" in l]
joins = []
for a_, b_ in zip(timed, timed[1:]):
    gap = round(b_["start"] - a_["end"], 2)
    joins.append({"from": a_["text"], "to": b_["text"], "between": "sections" if a_["section"] != b_["section"] else "lines", "gap": gap})
bad = [j for j in joins if j["between"] == "sections" and j["gap"] < 0.5] + [j for j in joins if j["gap"] < 0]
print(json.dumps({
    "matchRate": round(len(hit) / max(1, len(sheet)), 3), "lyricWords": len(sheet), "matchedWords": len(hit),
    "returnedWords": len(words), "extraWords": extra[:40], "extraCount": len(extra),
    "missingLines": [l["text"] for l in lines if l["matched"] == 0],
    "lines": lines, "sections": sections,
    "unsungWords": len(unsung), "joins": joins, "joinFailures": bad, "joinsOk": not bad and not unsung,
}))
