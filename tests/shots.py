"""Full-resolution captures of the real page, typed letter by letter, in headless Edge.

  .venv\\Scripts\\python tests\\shots.py OUTDIR "Text to type" [--at 12,20,31] [--size 1920x1080] [--set pull=1.2]

Needs the server running.  --at lists the character counts to capture after (default: the end).
Time is stepped by hand, so a slow capture never changes the motion.
"""
import argparse
import asyncio
import base64
import json
from pathlib import Path

from page import Page

async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("text")
    ap.add_argument("--at", default="")
    ap.add_argument("--size", default="1920x1080")
    ap.add_argument("--set", action="append", default=[])
    ap.add_argument("--hold", type=float, default=0.0, help="extra seconds before each capture")
    ap.add_argument("--name", default="shot")
    ap.add_argument("--talk", action="store_true", help="conversation mode: each '|' in the text hands over to Qwen and waits for its reply")
    ap.add_argument("--during", default="", help="with --talk: also capture this many seconds into each reply, e.g. 2,4")
    ap.add_argument("--probe", help="JavaScript file to evaluate in the page at the end")
    ap.add_argument("--port", type=int, default=8774)
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    w, h = map(int, a.size.split("x"))
    marks = {int(x) for x in a.at.split(",") if x} or {len(a.text)}
    async with Page((w, h), a.port) as page:
        js = page.js
        await js("NT.manual = true; " + " ".join(f"NT.S.{k.split('=')[0]} = {k.split('=', 1)[1]};" for k in a.set) + " 1")
        if not a.talk:
            await js("NT.partner('none'); 1")
        else:
            await js("NT.type(''); 1")
        await asyncio.sleep(.5)
        await js("NT.run(2.5); 1")

        async def shoot(tag):
            r = await js("document.getElementById('gear').style.display='none'; NT.run(%f); "
                         "document.getElementById('view').toDataURL('image/png')" % max(a.hold, .001))
            f = out / f"{a.name}-{tag}.png"
            f.write_bytes(base64.b64decode(r.split(",", 1)[1]))
            print(f)

        if 0 in marks:
            await shoot("000")
        typed = 0
        for i, ch in enumerate(a.text, 1):
            if ch == "|":
                await js("NT.enter(); 1")
                t, turn, snaps = 0.0, a.text[:i].count("|"), [float(x) for x in a.during.split(",") if x]
                while await js("NT.turns().at(-1).who") == 1 and t < 60:
                    await asyncio.sleep(.04)
                    await js("NT.run(.05); 1")
                    t += .05
                    if snaps and t >= snaps[0]:
                        await shoot(f"turn{turn}-{snaps.pop(0):g}s")
                print("   reply:", await js("NT.turns().at(-2)?.text"), f"({t:.1f} s)")
                typed = i
            else:
                await js(f"NT.type({json.dumps(a.text[typed:i])}); 1")
                await asyncio.sleep(.16)
                await js(f"NT.run({.75 if ch in '.?!' else .28 if ch == ' ' else .12}); 1")
            if i in marks:
                await shoot(f"{i:03}")
        if a.probe:
            print(await js(Path(a.probe).read_text(encoding="utf-8")))
        print(await js("JSON.stringify({strands: NT.W.map.size, said: NT.W.chain.map(c => c.text).join('').slice(-160)})"))


asyncio.run(main())
