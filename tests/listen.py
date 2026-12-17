"""Hold a conversation, tape its music, play the tape into a WAV file and measure it.

  .venv\\Scripts\\python tests\\listen.py OUT.wav [--solo] [--pace 2.5] [--stems]

Uses its own private server.  Time is stepped by hand but kept close to real time, so the model keeps up as it would live.
"""
import argparse
import asyncio
import base64
import json
import struct
import zlib
from pathlib import Path

import numpy as np

from page import Page, PrivateServer

TALK = [(0, "Hello. I found a door in the garden this morning."), (1, None), (0, "Was it there yesterday, do you think?"), (1, None),
        (2, "It was. You walked past it, carrying the marmalade, and neither of you said a word."), (0, "Then I should go back and knock."),
        (2, "Take your time. It has been waiting longer than we have.")]
SOLO = "The old lighthouse keeper never told anyone what he had seen. He wrote it down, once, on the back of a tide table. Then he ate the marmalade, and slept. In the morning the sea was exactly where he had left it."
TAPE = """(async () => { NT.sound.tape = []; NT.manual = true; NT.S.pace = PACE; return 1; })()"""


def png(path, a):
    h, w, _ = a.shape
    raw = b"".join(b"\0" + a[y].tobytes() for y in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d))
    Path(path).write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b""))


def spectrum(x, path):
    """A picture of the sound: time across, pitch up (40 Hz to 12 kHz, evenly by octave)."""
    n, hop = 8192, 1200
    win = np.hanning(n)
    mono = np.pad(x.mean(1), (n // 2, n // 2))
    cols = np.abs(np.fft.rfft(np.stack([mono[i:i + n] * win for i in range(0, len(mono) - n, hop)]), axis=1))
    f = np.geomspace(40, 12000, 520)
    db = 20 * np.log10(cols[:, np.clip((f * n / 48000).round().astype(int), 0, n // 2)] + 1e-6).T[::-1]
    v = np.clip((db - db.max() + 75) / 75, 0, 1)[..., None]
    png(path, (np.clip(v * np.array([1.3, 1.05, .8]) - np.array([.25, .05, 0]) * (1 - v), 0, 1) * 255).astype(np.uint8))


def loud(x):
    return 20 * np.log10(np.sqrt((x ** 2).mean()) + 1e-9)


def centre(x):
    s = np.abs(np.fft.rfft(x.mean(1))) ** 2
    f = np.fft.rfftfreq(len(x), 1 / 48000)
    return float((s * f).sum() / s.sum())


async def main(a):
    async with Page((1280, 800), port=8775, debug=9336) as page:
        js = page.js
        await js(TAPE.replace("PACE", str(a.pace)))

        async def run(s):
            for _ in range(round(s / .05)):
                await js("NT.run(.05); 1")
                await asyncio.sleep(.02)

        async def write(text):
            for ch in text:
                await js(f"NT.type(document.getElementById('in').value + {json.dumps(ch)}); 1")
                await run(.5 if ch in ".?!" else .3 if ch == "," else .15 if ch == " " else .1)
        await js(f"NT.partner({json.dumps('none' if a.solo else 'qwen')}); 1")
        await run(2)
        await js("NT.sound.tape.length = 0; NT.T0 = NT.W.time; 1")
        if a.solo:
            await write(SOLO + " ")
        else:
            for n, (who, text) in enumerate(TALK):
                if who == 0:
                    await write(text)
                    continue
                await js(f"NT.partner({json.dumps('agent' if who == 2 else 'qwen')}); NT.enter(); 1")
                if who == 2:
                    await run(1.5)
                    await js(f"NT.W.say = {{text: {json.dumps(' ' + text)}, end: true}}; 1")
                for _ in range(900):
                    await run(.1)
                    if await js("NT.turns().at(-1).who") == 0:
                        break
                await run(1.2)
        await run(3)
        print("SAID", await js("NT.turns().map(t => ['you', 'Qwen', 'agent'][t.who] + ': ' + t.text.trim()).join('\\n     ')"))
        await js("NT.TAPE = NT.sound.tape.map(([t, ...r]) => [t - NT.T0 + .1, ...r]); NT.END = NT.W.time - NT.T0 + 5; 1")

        async def play(mix):
            r = json.loads(await js("(async () => { const {audio, log} = await NT.record(NT.TAPE, NT.END, %s), L = audio.getChannelData(0), R = audio.getChannelData(1), o = new Float32Array(2 * L.length);"
                                    "for (let i = 0; i < L.length; i++) { o[2 * i] = L[i]; o[2 * i + 1] = R[i]; } const b = new Uint8Array(o.buffer); let s = ''; for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode(...b.subarray(i, i + 32768));"
                                    "return JSON.stringify({log, wav: btoa(s)}); })()" % json.dumps(mix)))
            return np.frombuffer(base64.b64decode(r["wav"]), np.float32).reshape(-1, 2), r["log"]
        full, log = await play({})
        out = Path(a.out)
        out.parent.mkdir(parents=True, exist_ok=True)

        def save(path, x):
            pcm = (np.clip(x, -1, 1) * 32767).astype("<i2").tobytes()
            Path(path).write_bytes(b"RIFF" + struct.pack("<I", 36 + len(pcm)) + b"WAVEfmt " + struct.pack("<IHHIIHH", 16, 1, 2, 48000, 192000, 4, 16) + b"data" + struct.pack("<I", len(pcm)) + pcm)
        save(out, full)
        spectrum(full, out.with_suffix(".png"))
        print(f"\nwhole: {len(full) / 48000:.0f} s, loudness {loud(full):.1f} dB, peak {20 * np.log10(abs(full).max()):.1f} dB, centre of its tone {centre(full):.0f} Hz")
        for part in ("strings", "piano", "chimes"):
            x, _ = await play({p: float(p == part) for p in ("strings", "piano", "chimes")})
            if a.stems:
                save(out.with_name(f"{out.stem}-{part}.wav"), x)
            print(f"  {part:8} loudness {loud(x):6.1f} dB, peak {20 * np.log10(abs(x).max()):6.1f} dB, centre {centre(x):5.0f} Hz")
        names = "C Db D Eb E F Gb G Ab A Bb B".split()
        name = lambda m: f"{names[m % 12]}{m // 12 - 1}"
        line, chord, words, rung = "", None, [], []
        for t, what, r, c in log:
            if c != chord:
                line += f"\n  {t:5.1f}s [{c}] "
                chord = c
            if what == "word" and r:
                words.append(r)
                line += name(r["m"]) + ("* " if r["odd"] > .45 else " ")
            if what == "branch" and r:
                rung.append(r["t"])
        print("\nMELODY (* = a surprise)", line)
        chords = json.loads(await js("JSON.stringify(NT.CHORDS)"))
        sour = [(name(w["m"]), c) for _, what, w, c in log if what in ("word", "branch") and w and any(abs(w["m"] - s) == 1 or w["m"] - s == 13 for s in chords[c]["strings"])]
        tune = [w["m"] for w in words]
        print(f"\nnotes rubbing against the strings: {sour or 'none'}; repeated straight away: {sum(a == b for a, b in zip(tune, tune[1:]))} of {len(tune)}; range {name(min(tune))} to {name(max(tune))}")
        edge = np.abs(np.diff(full, axis=0)).max()
        sub = np.abs(np.fft.rfft(full.mean(1))) ** 2
        f = np.fft.rfftfreq(len(full), 1 / 48000)
        print(f"steepest step between samples {edge:.3f} (a click would be above .2); share of energy under 45 Hz {100 * sub[f < 45].sum() / sub.sum():.2f}%, above 5 kHz {100 * sub[f > 5000].sum() / sub.sum():.3f}%")
        asked = sum(w == "branch" for _, w, *_ in log)
        gaps = np.diff([w["t"] for w in words])
        print(f"\n{len(words)} piano notes, closest together {gaps.min():.2f} s; {asked} branches opened, {len(rung)} chimed; busiest second had {max(sum(u <= t < u + 1 for t in rung) for u in rung)} chimes")

ap = argparse.ArgumentParser()
ap.add_argument("out")
ap.add_argument("--solo", action="store_true")
ap.add_argument("--stems", action="store_true")
ap.add_argument("--pace", type=float, default=2.5)
args = ap.parse_args()
with PrivateServer():
    asyncio.run(main(args))
