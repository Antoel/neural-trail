"""Loads the page in a throwaway headless Firefox, types, and reports errors plus a screenshot (WebDriver BiDi)."""
import asyncio, base64, json, subprocess, tempfile
from pathlib import Path
import aiohttp
from page import PrivateServer

PORT = 8775

FF = r"C:\Program Files\Mozilla Firefox\firefox.exe"


async def main():
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as prof:
        Path(prof, "user.js").write_text('user_pref("media.volume_scale", "0.0");')      # test quietly
        p = subprocess.Popen([FF, "--headless", "--no-remote", "--profile", prof, "--remote-debugging-port", "9444",
                              "--width", "1600", "--height", "900"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        try:
            async with aiohttp.ClientSession() as s:
                for _ in range(80):
                    try:
                        ws = await s.ws_connect("ws://127.0.0.1:9444/session", max_msg_size=1 << 28)
                        break
                    except aiohttp.ClientError:
                        await asyncio.sleep(.25)
                n = 0

                async def call(method, **params):
                    nonlocal n
                    n += 1
                    await ws.send_json({"id": n, "method": method, "params": params})
                    while True:
                        m = json.loads((await ws.receive()).data)
                        if m.get("type") == "event":
                            print("LOG", m["params"].get("level"), str(m["params"].get("text"))[:300])
                        elif m.get("id") == n:
                            if m["type"] == "error":
                                raise RuntimeError(m)
                            return m["result"]
                await call("session.new", capabilities={})
                await call("session.subscribe", events=["log.entryAdded"])
                ctx = (await call("browsingContext.getTree"))["contexts"][0]["context"]
                await call("browsingContext.navigate", context=ctx, url=f"http://127.0.0.1:{PORT}/", wait="complete")
                await asyncio.sleep(2)
                text = "One theory says I'm a simulator.\ue007"
                for ch in text:
                    await call("input.performActions", context=ctx, actions=[{"type": "key", "id": "k", "actions": [
                        {"type": "keyDown", "value": ch}, {"type": "keyUp", "value": ch}]}])
                    await asyncio.sleep(.11)
                await asyncio.sleep(4)
                r = await call("script.evaluate", target={"context": ctx}, awaitPromise=True, expression="""(async () => {
                  let f = 0, t = performance.now(); while (performance.now() - t < 1500) { await new Promise(requestAnimationFrame); f++; }
                  const g = NT.R.gl; return JSON.stringify({ text: document.getElementById('in').value, said: NT.turns().map(t => t.text), strands: NT.W.map.size, sound: NT.sound.ctx && [NT.sound.ctx.state, NT.sound.music.chord, NT.sound.music.held.size, NT.sound.music.ringing.length, Math.round((NT.sound.ctx.outputLatency || 0) * 1000) + ' ms'],
                    fps: Math.round(f / 1.5), glError: g.getError(), gpu: g.getParameter(g.RENDERER), note: document.getElementById('note').textContent }) })()""")
                print(r.get("result", r))
                shot = await call("browsingContext.captureScreenshot", context=ctx)
                Path("renders").mkdir(exist_ok=True)
                Path("renders/firefox.png").write_bytes(base64.b64decode(shot["data"]))
                await ws.send_json({"id": 10 ** 6, "method": "browser.close", "params": {}})
                await asyncio.sleep(1)
        finally:
            p.terminate()


with PrivateServer(PORT):
    asyncio.run(main())
