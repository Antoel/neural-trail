"""Neural Trail - local web server.  Serves web/ and streams prediction trees over a WebSocket.

Only listens on 127.0.0.1.  Nothing typed leaves this PC or is written to disk, unless you let an
agent in: then the turns you finish go to that agent (see bridge.py), and wherever it runs its model.
"""
import argparse
import asyncio
import json
import os
import socket as socketlib
import traceback
import webbrowser
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from aiohttp import WSMsgType, web

from bridge import Bridge, routes
from engine import Engine

WEB = Path(__file__).parent / "web"
pool = ThreadPoolExecutor(1)            # the model is only ever touched from this one thread
lock = asyncio.Lock()


async def quiet_disconnects(_):
    """Windows reports a page being closed as an error; it isn't one."""
    def handler(loop, ctx):
        if not isinstance(ctx.get("exception"), ConnectionResetError):
            loop.default_exception_handler(ctx)
    asyncio.get_running_loop().set_exception_handler(handler)


async def index(_):
    return web.FileResponse(WEB / "index.html")


@web.middleware
async def no_cache(request, handler):
    resp = await handler(request)
    if not isinstance(resp, web.WebSocketResponse):
        resp.headers["Cache-Control"] = "no-cache"
    return resp


async def socket(request):
    origin = request.headers.get("Origin", "")
    if origin not in (f"http://127.0.0.1:{request.url.port}", f"http://localhost:{request.url.port}"):
        raise web.HTTPForbidden()       # other websites must not be able to talk to the model
    engine, bridge = request.app["engine"], request.app["bridge"]
    ws = web.WebSocketResponse(max_msg_size=1 << 20)
    await ws.prepare(request)
    latest, wake = {}, asyncio.Event()
    loop = asyncio.get_running_loop()

    async def pump():
        while True:
            await wake.wait()
            wake.clear()
            msg = dict(latest)
            try:
                async with lock:
                    await loop.run_in_executor(pool, engine.set_params, msg.get("params", {}))
                    steps = engine.update(msg.get("turns") or msg.get("text", ""), bool(msg.get("speak")), bool(msg.get("whole")))
                    while (state := await loop.run_in_executor(pool, next, steps, None)) is not None:
                        state["seq"] = msg["seq"]
                        await ws.send_str(json.dumps(state, ensure_ascii=False))
                        if wake.is_set():
                            break       # newer typing has arrived; the tree so far is kept
            except (ConnectionError, asyncio.CancelledError):
                raise
            except Exception as err:
                traceback.print_exc()
                if not ws.closed:
                    await ws.send_str(json.dumps({"error": str(err)[:300]}))
                if "CUDA" in str(err) or "device" in str(err).lower():
                    print("graphics card error: restarting the server", flush=True)
                    os._exit(3)         # start.cmd relaunches on code 3
                await loop.run_in_executor(pool, engine.reset)

    task = asyncio.create_task(pump())
    try:
        async for m in ws:
            if m.type == WSMsgType.TEXT:
                msg = json.loads(m.data)
                if "report" in msg:         # how an agent's words went
                    bridge.finish(msg["report"])
                    continue
                new = ws not in bridge.pages
                bridge.page_says(ws, msg)
                if new:
                    await bridge.greet(ws)
                latest.update(msg)
                wake.set()
    finally:
        task.cancel()
        bridge.page_gone(ws)
    return ws


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8774)
    ap.add_argument("--cpu", action="store_true", help="run the model on the processor instead of the graphics card")
    ap.add_argument("--open", action="store_true", help="open the page in the default browser")
    args = ap.parse_args()
    url = f"http://127.0.0.1:{args.port}/"
    with socketlib.socket() as probe:
        probe.settimeout(.5)
        if probe.connect_ex(("127.0.0.1", args.port)) == 0:
            print("Already running at", url, flush=True)
            if args.open:
                webbrowser.open(url)
            return
    app = web.Application(middlewares=[no_cache])
    engine = app["engine"] = Engine(device="cpu" if args.cpu else "cuda")

    async def engine_call(job):
        async with lock:
            return await asyncio.get_running_loop().run_in_executor(pool, job, engine)
    app["bridge"] = Bridge(engine_call)
    app.router.add_routes(routes(app["bridge"]))
    app.on_startup.append(quiet_disconnects)
    app.router.add_get("/", index)
    app.router.add_get("/ws", socket)
    app.router.add_static("/", WEB)
    print("Neural Trail is running at", url, flush=True)
    if args.open:
        webbrowser.open(url)
    web.run_app(app, host="127.0.0.1", port=args.port, print=None)


if __name__ == "__main__":
    main()
