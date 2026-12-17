"""A hidden Edge showing Neural Trail, driven over the DevTools protocol.  Needs the server running."""
import asyncio
import json
import socket
import subprocess
import sys
import tempfile
from pathlib import Path

import aiohttp

EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
SEED = """(() => { let s = 12345; Math.random = () => { s |= 0; s = s + 0x6D2B79F5 | 0; let t = Math.imul(s ^ s >>> 15, 1 | s);
 t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; })();"""


class Page:
    def __init__(self, size=(1920, 1080), port=8774, debug=9333, audible=False):      # audible: let it use the real speakers
        self.audible = audible
        self.size, self.port, self.debug, self.n, self.waiting = size, port, debug, 0, {}

    async def __aenter__(self):
        with socket.socket() as probe:
            if probe.connect_ex(("127.0.0.1", self.debug)) == 0:
                raise SystemExit(f"port {self.debug} is taken: an earlier test browser is still running")
        self.dir = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
        w, h = self.size
        self.proc = subprocess.Popen([EDGE, "--headless=new", f"--remote-debugging-port={self.debug}", f"--user-data-dir={self.dir.name}",
                                      "--use-angle=d3d11", "--enable-gpu", "--no-first-run", *([] if self.audible else ["--mute-audio"]), f"--window-size={w},{h}", "about:blank"],
                                     stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.http = aiohttp.ClientSession()
        for _ in range(80):
            try:
                async with self.http.get(f"http://127.0.0.1:{self.debug}/json") as r:
                    tab = next(t for t in await r.json() if t["type"] == "page")
                    break
            except (aiohttp.ClientError, StopIteration):
                await asyncio.sleep(.25)
        self.ws = await self.http.ws_connect(tab["webSocketDebuggerUrl"], max_msg_size=1 << 28)
        self.reader = asyncio.create_task(self._read())
        await self.call("Runtime.enable")
        await self.call("Emulation.setDeviceMetricsOverride", width=w, height=h, deviceScaleFactor=1, mobile=False)
        await self.call("Page.addScriptToEvaluateOnNewDocument", source=SEED)
        await self.call("Page.navigate", url=f"http://127.0.0.1:{self.port}/")
        await asyncio.sleep(1.5)
        return self

    async def __aexit__(self, *_):
        try:                                # terminate() alone leaves Edge running, and the next run would reuse it
            await self.ws.send_json({"id": 10 ** 6, "method": "Browser.close"})
            await asyncio.sleep(.5)
        finally:
            self.reader.cancel()
            await self.http.close()
            self.proc.terminate()

    async def _read(self):
        async for raw in self.ws:
            m = json.loads(raw.data)
            if m.get("method") == "Runtime.exceptionThrown":
                print("PAGE ERROR", json.dumps(m["params"])[:700])
            elif m.get("id") in self.waiting:
                self.waiting.pop(m["id"]).set_result(m)

    async def call(self, method, **params):
        self.n += 1
        self.waiting[self.n] = f = asyncio.get_running_loop().create_future()
        await self.ws.send_json({"id": self.n, "method": method, "params": params})
        m = await f
        if "error" in m:
            raise RuntimeError(m["error"])
        return m["result"]

    async def js(self, code):
        r = await self.call("Runtime.evaluate", expression=code, awaitPromise=True, returnByValue=True)
        if "exceptionDetails" in r:
            raise RuntimeError(json.dumps(r["exceptionDetails"])[:900])
        return r["result"].get("value")


class PrivateServer:
    """A Neural Trail server of the tests' own, on another port, so they can never disturb a page somebody is using."""
    def __init__(self, port=8775):
        self.port = port

    def __enter__(self):
        root = Path(__file__).parent.parent
        self.p = subprocess.Popen([sys.executable, str(root / "server.py"), "--port", str(self.port)], stdout=subprocess.PIPE, text=True)
        while (said := self.p.stdout.readline()) and "is running" not in said:
            pass
        return self

    def __exit__(self, *_):
        ask = f"(Get-CimInstance Win32_Process -Filter 'ParentProcessId={self.p.pid}').ProcessId"       # a venv's python.exe starts the real one as a child
        kids = subprocess.run(["powershell", "-NoProfile", "-Command", ask], capture_output=True, text=True).stdout.split()
        self.p.terminate()
        for k in kids:
            subprocess.run(["taskkill", "/F", "/PID", k], capture_output=True)
