"""Checks Qwen's side of a conversation: turns end by themselves, planning survives interruption, nothing hidden leaks.

Run:  .venv\\Scripts\\python tests\\test_talk.py [--quiet]
"""
import json
import re
import sys
import time
from pathlib import Path

ROOT = Path(__file__).parent.parent
sys.path.insert(0, str(ROOT))
import engine as E

PRESETS = json.loads((ROOT / "web" / "presets.js").read_text(encoding="utf-8").split("=", 1)[1].strip().rstrip(";"))
show = "--quiet" not in sys.argv
e = E.Engine()


def speakers(scene):
    names = list(dict.fromkeys(re.findall(r"^([A-Z][\w' -]{0,24}):", scene, re.M)))
    return names[0], names[1]


def last(turns, speak=False):
    st = None
    for st in e.update(turns, speak):
        yield st


def reply(turns):
    """Let Qwen speak the way the page does: type the planned words one letter at a time."""
    said, waits, first = " ", [], None
    while True:
        t0 = time.perf_counter()
        say = None
        for st in e.update(turns + [(1, said)], True):
            if "say" in st:
                say = st["say"]
                if len(say["text"]) > len(said) or say["end"]:
                    break
        waits.append((time.perf_counter() - t0) * 1000)
        assert st["text"] == "".join(t for _, t in turns) + said, "hidden words leaked into the text"
        assert "".join(c.text for c in e.chain if not c.hidden) == st["text"][:st["committed"]]
        full = say["text"]
        assert full.startswith(said) or said == " ", (full, said)
        if len(full) > len(said):
            said = full[:len(said) + 1]
        elif say["end"]:
            return said, waits
        else:
            raise AssertionError(f"plan stalled at {said!r} / {full!r}")


total = ended = broken = 0
lengths, waits = [], []
for name, scene in PRESETS["scenes"].items():
    you, other = speakers(scene)
    e.set_params({"primer": scene, "talk": True, "you": you, "other": other})
    if show:
        print(f"\n=== {name}  ({you} / {other})")
    for lines in (["One theory says I'm a simulator.", "Then who is telling the story?", "Nobody asked the marmalade.", "What did I say first?"],
                  ["My grandmother kept bees.", "She talked to them every morning.", "Do you think they listened?"],
                  ["What happens to the words you don't say?", "All of them?", "I should go to bed soon."]):
        turns = []
        for line in lines:
            turns.append((0, " " + line))
            text, w = reply(turns)
            turns.append((1, text))
            total += 1
            words = len(text.split())
            lengths.append(words)
            ended += e.reply["count"] < E.TURN_SOFT
            waits += w
            broken += text.strip()[-1:] not in tuple('.!?\u2026\u2014"\u201d')
            if show:
                print(f"  {you}: {line}\n      {other}: {text.strip()}")
        if show:
            print()
waits.sort()
print(f"{ended}/{total} turns ended by themselves, {broken} stopped in mid-sentence; words per reply: median {sorted(lengths)[total // 2]}, longest {max(lengths)}")
print(f"letter to planned words: median {waits[len(waits) // 2]:.0f} ms, p99 {waits[int(len(waits) * .99)]:.0f} ms, worst {waits[-1]:.0f} ms")

# Interrupting: cut Qwen off at every possible letter, then carry on.
turns = [(0, " Tell me about the river.")]
full, _ = reply(turns)
for cut in range(1, min(len(full), 60), 3):
    part = full[:cut].rstrip()
    after = turns + ([(1, part + "—")] if part else []) + [(0, " Wait")]
    for st in e.update(after):
        pass
    assert st["text"] == "".join(t for _, t in after) and "say" not in st
    for st in e.update(turns + [(1, full[:cut])], True):       # and back again, mid-word
        pass
    assert st["say"]["text"].startswith(full[:cut].rstrip()), (st["say"], full[:cut])
print("interrupted and resumed cleanly")

# Who said what must survive the trip to the page.
for st in e.update([(0, " One"), (1, " two"), (0, " three four")]):
    pass
print("speakers:", [(c[2], c[4], c[5]) for c in st["chain"]], "| opens:", st["opens"])
