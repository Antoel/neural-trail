"""The music, live: real key presses, a real audio output, and a count of every note.  Uses its own private server.

Run:  .venv\\Scripts\\python tests\\test_sound.py
"""
import asyncio
import json

from page import Page, PrivateServer

failed = 0


def ok(name, good, info=""):
    global failed
    failed += not good
    print(("ok    " if good else "FAIL  ") + name + (f"   {info}" if info and not good else ""))


async def main():
    async with Page((1600, 900), port=8775, debug=9337) as page:
        js = page.js

        async def key(ch):                       # through the browser itself, so that it counts as the person's own
            special = {"\r": ("Enter", 13), "\b": ("Backspace", 8), "\x1b": ("Escape", 27)}.get(ch)
            if special:
                for kind in ("rawKeyDown", "keyUp"):
                    await page.call("Input.dispatchKeyEvent", type=kind, key=special[0], code=special[0], windowsVirtualKeyCode=special[1])
            else:
                await page.call("Input.dispatchKeyEvent", type="keyDown", text=ch, key=ch)
                await page.call("Input.dispatchKeyEvent", type="keyUp", key=ch)

        async def write(text, gap=.07):
            for ch in text:
                await key(ch)
                await asyncio.sleep(gap)
        notes = lambda: js("LOG.filter(l => l[0] === 'word' && l[1]).length")
        chord = lambda: js("NT.sound.music.chord")
        power = lambda: js("(() => { const a = new Float32Array(METER.fftSize); METER.getFloatTimeDomainData(a); return Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length); })()")

        await asyncio.sleep(3)                   # the instruments are being made
        await js("window.LOG = []; { const s = NT.sound, t = s.tell.bind(s); s.tell = (...a) => { const r = t(...a); LOG.push([a[0], r, a[1], s.music && s.music.chord, performance.now()]); return r; }; } 1")
        ok("silent until you touch something", await js("NT.sound.ctx === null"))
        await write("One theory ")
        await asyncio.sleep(1.2)
        ok("a key press wakes it", await js("NT.sound.ctx && NT.sound.ctx.state") == "running")
        await js("window.METER = NT.sound.ctx.createAnalyser(); METER.fftSize = 32768; NT.sound.music.out.connect(METER); 1")
        ok("a note for each finished word", await notes() == 2, await notes())
        ok("your chord is home", await chord() == "Db6/9", await chord())
        await write("says I'm a simul")
        ok("and none for an unfinished one", await notes() == 5, await notes())
        await write("ator.")
        ok("a full stop finishes it at once", await notes() == 6, await notes())
        ok("there is sound", await power() > .003, await power())
        await key("\r")
        await asyncio.sleep(.2)
        ok("Enter gives Qwen its chord", await chord() == "Gbmaj9", await chord())
        for _ in range(300):
            await asyncio.sleep(.1)
            if await js("NT.turns().at(-1).who") == 0:
                break
        said = await js("NT.turns()[1].text.match(/[\\p{L}\\p{N}][\\p{L}\\p{N}'\\u2019-]*/gu).length")
        ok("a note for each of Qwen's words", await notes() == 6 + said, (await notes(), 6 + said))
        ok("your empty turn is only a pause", await chord() == "Gbmaj9")
        await write("T")
        ok("your first letter brings your chord back, varied", await chord() == "Db/F", await chord())
        await write("hen who is it")
        before = await notes()
        await key("\r")
        await asyncio.sleep(.3)
        ok("Enter finishes a word that has no full stop", await notes() == before + 1, (before, await notes()))
        ok("and Qwen moves to its other chord", await chord() == "Ebm7", await chord())
        await write("No", gap=.2)                 # carrying on, or cutting in
        await asyncio.sleep(1)
        await js("NT.partner('agent'); 1")
        await key("\r")
        await asyncio.sleep(.2)
        ok("an agent has a chord of its own", await chord() == "Bbm9", await chord())
        n = await notes()
        await js("NT.W.say = {text: ' Nobody asked the marmalade.', end: true}; 1")
        await asyncio.sleep(5)
        ok("and a note for each of its words", await notes() == n + 4, (n, await notes()))
        rung = await js("LOG.filter(l => l[0] === 'branch' && l[1]).map(l => l[4])")
        ok("chimes ring, but never in a barrage", len(rung) > 12 and max(sum(u <= t < u + 1000 for t in rung) for u in rung) <= 5, len(rung))
        ok("every chime is softer than any piano note", await js("Math.max(...LOG.filter(l => l[0] === 'branch' && l[1]).map(l => l[1].soft))") < .35)

        # --- second thoughts
        await key("\x1b")
        await asyncio.sleep(.5)
        ok("Esc lets it die away", await js("NT.sound.music.chord === null && NT.sound.music.held.size === 0"))
        n = await notes()
        await write("The old man ")
        await write("\b" * 4)
        await write("man ")
        ok("a word typed again sounds again", await notes() == n + 4, (n, await notes()))
        n = await notes()
        await page.call("Input.insertText", text="walked down to the river and sat there until it was dark ")
        await asyncio.sleep(.5)
        ok("a paste is a little run, not a smash", await notes() == n + 3, (n, await notes()))

        # --- the switch, and silence
        await js("document.getElementById('mute').click(); 1")
        await asyncio.sleep(1.5)
        n, q = await notes(), await power()
        await write("and slept ")
        ok("Sound off is off", q < 1e-4 and await notes() == n and await js("document.getElementById('mute').textContent") == "Sound off", (q, n))
        await js("document.getElementById('mute').click(); 1")
        await write("well ")
        await asyncio.sleep(.8)
        ok("and on again", await power() > .003 and await notes() == n + 1, await power())
        await js("NT.sound.still = 200; 1")
        await asyncio.sleep(1.2)
        ok("left alone, the strings fade", await js("NT.sound.music.awake === 0"))
        await write("so ")
        ok("and come back with the next word", await js("NT.sound.music.awake === 1"))

        # --- writing alone
        await js("NT.partner('none'); 1")
        await asyncio.sleep(1.5)
        await write("It rained. Nobody minded. The boats went out. ")
        chords = await js("[...new Set(LOG.filter(l => l[0] === 'word').slice(-8).map(l => l[3]))].length")
        ok("alone, each sentence has its own chord", chords == 3, chords)

        # --- nothing else pays for it
        r = json.loads(await js("(async () => { let n = 0, worst = 0, p = performance.now(), on = true; const t0 = p; (function f() { const t = performance.now(); worst = Math.max(worst, t - p); p = t; n++; if (on) requestAnimationFrame(f); })();"
                                "const b = document.getElementById('in'); for (const ch of 'and the music played while the branches opened all around it ') { NT.type(b.value + ch); await new Promise(r => setTimeout(r, 60)); } on = false;"
                                "return JSON.stringify({fps: Math.round(n / (performance.now() - t0) * 1000), worst: Math.round(worst)}); })()"))
        ok(f"drawing is as smooth as before ({r['fps']} fps, longest frame {r['worst']} ms)", r["fps"] > 100 and r["worst"] < 40)
        lag = await js("(NT.sound.ctx.baseLatency + (NT.sound.ctx.outputLatency || 0)) * 1000")
        ok(f"sound follows the key closely (about {lag:.0f} ms)", lag < 90)
        print(f"\n{'all passed' if not failed else f'{failed} FAILED'}")


with PrivateServer():
    asyncio.run(main())
