"""Hundreds of random edits: typing, deleting, pasting, clearing, retyping, changing settings, interrupting.

Run:  .venv\\Scripts\\python tests\\test_fuzz.py [seconds]
"""
import random
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
from engine import Engine

TALK = "--talk" in sys.argv         # fuzz a conversation instead of one long text
e, rng = Engine(), random.Random(int(time.time()) if "--random" in sys.argv else 3)
seconds = float(sys.argv[1]) if len(sys.argv) > 1 and sys.argv[1][0] != "-" else 60
base = ("One theory says I'm a simulator. Another says I'm the story it tells. Nobody asked the marmalade, "
        "though it was listening. Caf\u00e9 na\u00efve \U0001f600 \u5927\u5b66 x_y = f(3);\n\nNew  paragraph\tthen \"quotes\" and -- dashes... ")
if TALK:
    e.set_params({"talk": True, "you": "Sam", "other": "Wren", "primer": "Sam: You're quiet.\n\nWren: I was watching the swallows."})
past, text, edits, worst, peak, resets = [], "", 0, 0, 0, 0
start = time.time()
while time.time() - start < seconds:
    r = rng.random()
    if r < .62:
        text += base[len(text) % len(base)] if rng.random() < .7 else rng.choice("abcdefghijklmnopqrstuvwxyz ., '\n")
    elif r < .80:
        text = text[:-rng.randint(1, 4)]
    elif r < .86:
        text = text[:rng.randint(0, len(text))]
    elif r < .90:
        a = rng.randint(0, len(base) - 20)
        text += base[a:a + rng.randint(5, 120)]
    elif r < .92:
        text = ""
    elif r < .93:
        text = (base * 30)[:rng.randint(1000, 9000)]
    elif r < .95:
        e.set_params({"temperature": rng.choice([.7, 1.15, 1.8]), "branches": rng.randint(3, 20), "depth": rng.randint(2, 12)})
    elif r < .955 and not TALK:
        e.set_params({"primer": rng.choice(["", "A pirate speaks."])})
    speak = False
    if TALK:
        r = rng.random()
        if r < .06:
            past, text = past + [(len(past) % 2, " " + text.strip())], " "
        elif r < .08:
            past, text = past[:rng.randint(0, len(past))], " "
        speak = len(past) % 2 == 1
        text = text if text.startswith(" ") else " " + text
        if speak and e.reply and e.reply["text"].startswith(text.rstrip()) and rng.random() < .8:
            text = e.reply["text"][:len(text) + rng.randint(1, 6)]     # mostly let Qwen's own words through
    was, t0 = e.base.id, time.perf_counter()
    stop = rng.random() < .4
    turns = past + [(len(past) % 2, text)]
    whole = "".join(t for _, t in turns)
    for st in e.update(turns, speak):
        assert st["text"] == whole[st["skip"]:]
        if stop:
            break
    worst = max(worst, (time.perf_counter() - t0) * 1000)
    resets += e.base.id != was
    committed = st["text"][:st["committed"]]
    assert "".join(c.text for c in e.chain if not c.hidden) == committed, (committed[-40:], [c.text for c in e.chain][-8:])
    ids = {e.base.id} | {c.id for c in e.chain if not c.hidden}
    assert st["root"] in ids and not any(n[0] in ids for n in st["nodes"])
    if "say" in st:
        assert (st["say"]["text"] + " ").startswith(text.rstrip()) or text.startswith(st["say"]["text"]), (st["say"], text)
    for n in st["nodes"]:
        assert n[1] in ids, "branch arrived before its parent"
        ids.add(n[0])
    slots = [n.slot for n in e.base.walk() if n.slot >= 0]
    assert len(slots) == len(set(slots)), "two branches share a cache slot"
    peak, edits = max(peak, len(e.inuse)), edits + 1
print(f"{edits} edits, no failures. worst single update {worst:.0f} ms, peak slots {peak}/{e.MAX_SLOTS}, world resets {resets}")
