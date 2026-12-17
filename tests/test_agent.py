"""The whole loop: a hidden browser plays the person, and a scripted agent connects over MCP exactly as a real one would.

Starts its own private server on another port, so it can never speak on a page somebody is really using.
Run:  .venv\\Scripts\\python tests\\test_agent.py
"""
import asyncio
import http.client
import json
import os
import subprocess
import sys
import time
from pathlib import Path

from page import Page

ROOT, PORT = Path(__file__).parent.parent, 8775
failed = 0


def ok(name, good, info=""):
    global failed
    failed += not good
    print(("ok    " if good else "FAIL  ") + name + (f"   {info}" if info and not good or "-v" in sys.argv else ""))


class Agent:
    """A minimal MCP client."""
    def __init__(self, name="claude-code"):
        self.name, self.n, self.waiting, self.notes = name, 0, {}, []

    async def __aenter__(self):
        self.p = await asyncio.create_subprocess_exec(sys.executable, str(ROOT / "agent.py"), stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
                                                      env={**os.environ, "NEURAL_TRAIL_PORT": str(PORT)})
        self.reader = asyncio.create_task(self._read())
        self.hello = await self.ask("initialize", {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": self.name, "version": "1"}})
        self.write({"method": "notifications/initialized"})
        return self

    async def __aexit__(self, *_):
        self.p.stdin.close()
        await asyncio.wait_for(self.p.wait(), 5)
        self.reader.cancel()

    def write(self, m):
        self.p.stdin.write(json.dumps({"jsonrpc": "2.0", **m}).encode() + b"\n")

    async def _read(self):
        async for line in self.p.stdout:
            m = json.loads(line)
            if m.get("id") in self.waiting:
                self.waiting.pop(m["id"]).set_result(m)
            else:
                self.notes.append(m)

    def start(self, method, params=None):
        self.n += 1
        f = self.waiting[self.n] = asyncio.get_running_loop().create_future()
        self.write({"id": self.n, "method": method, "params": params or {}})
        return self.n, f

    async def ask(self, method, params=None):
        return await asyncio.wait_for(self.start(method, params)[1], 90)

    async def use(self, tool, **args):
        r = (await self.ask("tools/call", {"name": tool, "arguments": args}))["result"]
        return r["content"][0]["text"]


def raw(path="listen", body=None, **headers):
    c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=20)
    c.request("POST", "/agent/" + path, json.dumps(body or {"wait": 0}), {"Content-Type": "application/json", **headers})
    return c.getresponse().status


async def main():
    async with Page(port=PORT, debug=9334) as page, Agent() as bot:
        js = page.js

        async def write(text, enter=True, gap=.05):
            for ch in text:
                await js(f"NT.type(document.getElementById('in').value + {json.dumps(ch)}); 1")
                await asyncio.sleep(gap)
            if enter:
                await js("document.getElementById('in').dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true})); 1")

        async def cast():
            await asyncio.sleep(.3)
            return await js("[...document.querySelectorAll('#who div')].map(d => d.textContent).join(', ')")

        async def line():
            return await js("NT.turns().map(t => [t.who, t.text.trim()])")

        # --- the protocol itself
        tools = (await bot.ask("tools/list"))["result"]["tools"]
        ok("the agent sees three tools", [t["name"] for t in tools] == ["listen", "say", "look"])
        ok("and is told how to behave", "not for approvals" in bot.hello["result"]["instructions"])
        ok("unknown methods are refused politely", (await bot.ask("resources/list")).get("error", {}).get("code") == -32601)

        # --- the person decides
        r = await bot.use("say", text="Hello?")
        ok("an agent cannot just walk in", "hasn't let an agent in" in r and await line() == [[0, ""]], r)
        ok("the page asks instead", await js("!document.getElementById('knock').hidden && document.getElementById('who-knocks').textContent") == "Claude Code")
        _, waiting = bot.start("tools/call", {"name": "listen", "arguments": {"seconds": 40}})
        await asyncio.sleep(1)
        await js("document.getElementById('let-in').click(); 1")
        await asyncio.sleep(2.5)
        ok("letting it in works while it waits", await cast() == "You have the line, Claude Code is listening, Qwen is predicting" and await js("document.getElementById('knock').hidden"))

        # --- a conversation
        await write("What do herons dream about?")
        r = (await asyncio.wait_for(waiting, 10))["result"]["content"][0]["text"]
        ok("it hears a finished turn", r == "They began a conversation:\nWhat do herons dream about?", r)
        await asyncio.sleep(.3)
        ok("the page shows it thinking", await cast() == "You are waiting, Claude Code is thinking, Qwen is predicting", await cast())
        ok("everybody has their own colour", await js("new Set([...document.querySelectorAll('#who b')].map(b => getComputedStyle(b).color)).size") == 3)
        t0 = time.monotonic()

        async def glance():
            await asyncio.sleep(2)
            return await cast()
        looking = asyncio.create_task(glance())
        r = await bot.use("say", text="Standing still, mostly. And **now and then** a `marmalade` sandwich.\n\n- drifting past (slowly).")
        took = time.monotonic() - t0
        c = await looking
        ok("the cast list follows who is speaking", c == "You are listening, Claude Code is speaking, Qwen is predicting", c)
        ok("it speaks, and learns what surprised Qwen", r.startswith("Said.") and "marmalade" in r, r)
        ok(f"at a readable pace ({took:.1f} s for 15 words)", 4 < took < 12)
        t = await line()
        ok("plain words reach the line", t[1:] == [[2, "Standing still, mostly. And now and then a marmalade sandwich. drifting past (slowly)."], [0, ""]], t)
        ok("drawn in its own colour", await js("[...new Set(NT.W.chain.map(c => c.who))].join()") == "0,2", await js("NT.W.chain.map(c => c.who).join('')"))

        # --- manners
        await write("Really? I", enter=False)
        c = await cast()
        ok("and when it is you", c == "You are speaking, Claude Code is listening, Qwen is predicting", c)
        r = await bot.use("say", text="As I was saying")
        ok("it won't talk over someone writing", "middle of writing" in r, r)
        await write(" had no idea.")
        await asyncio.sleep(.3)
        r = await bot.use("say", text="Moving on.")
        ok("it can't answer what it hasn't heard", "Really? I had no idea." in r and "Not said yet" in r, r)
        _, saying = bot.start("tools/call", {"name": "say", "arguments": {"text": "They keep it to themselves, as a rule, because nobody on the river ever thinks to ask them about it directly."}})
        await asyncio.sleep(3)
        await write("Ha", enter=False)
        r = (await asyncio.wait_for(saying, 20))["result"]["content"][0]["text"]
        t = await line()
        ok("you can cut in, and it knows where", r.startswith("They cut in.") and t[-2][1].endswith("—") and t[-2][1] in r and t[-1] == [0, "Ha"], (r, t[-2:]))
        await write(", poor things.")
        r = await bot.use("listen", seconds=10)
        ok("then it hears why", r == "They said:\nHa, poor things.", r)
        await js("NT.type('Wait, also'); 1")          # carrying on before it has answered
        await asyncio.sleep(.3)
        r = await bot.use("say", text="Indeed.")
        ok("carrying on your own turn holds it back", "middle of writing" in r and (await line())[-1] == [0, "Ha, poor things. Wait, also"], (r, (await line())[-1]))
        await write(" the owls.")
        r = await bot.use("listen", seconds=10)
        ok("and it gets the fuller version", r == "They said:\nHa, poor things. Wait, also the owls.", r)
        await bot.use("say", text="Owls file reports.")

        # --- speaking first, empty turns, cancelling
        r = await bot.use("say", text="And another thing.")
        ok("it may go on when the line is free", r.startswith("Said.") and (await line())[-2:] == [[2, "And another thing."], [0, ""]], r)
        await js("document.getElementById('in').dispatchEvent(new KeyboardEvent('keydown', {key: 'Enter', bubbles: true, cancelable: true})); 1")
        r = await bot.use("listen", seconds=8)
        ok("Enter with nothing written invites it to go on", "without writing anything" in r, r)
        await bot.use("say", text="Gladly.")
        rid, gone = bot.start("tools/call", {"name": "listen", "arguments": {"seconds": 60}})
        await asyncio.sleep(1.5)
        bot.write({"method": "notifications/cancelled", "params": {"requestId": rid}})
        await asyncio.sleep(2.5)
        await write("Still there?")
        await asyncio.sleep(1)
        r = await bot.use("listen", seconds=8)
        ok("a cancelled listen loses nothing", not gone.done() and r == "They said:\nStill there?", r)
        await bot.use("say", text="Always.")
        t0 = time.monotonic()
        r = await bot.use("listen", seconds=3)
        ok("an empty wait ends on time", r.startswith("Nothing yet") and 2.5 < time.monotonic() - t0 < 5, r)
        r = await bot.use("look")
        ok("look shows the talk and the scene", "person: What do herons dream about?" in r and "you: Always." in r and "Ash" in r, r)
        r = await bot.use("say", text="word " * 400)
        ok("speeches have a limit", "Too long" in r, r)

        # --- clearing, the demo, odd text
        _, saying = bot.start("tools/call", {"name": "say", "arguments": {"text": "This will be interrupted by a clean slate before it is anywhere near its end, I expect."}})
        await asyncio.sleep(2)
        await js("document.getElementById('in').dispatchEvent(new KeyboardEvent('keydown', {key: 'Escape', bubbles: true})); 1")
        r = (await asyncio.wait_for(saying, 10))["result"]["content"][0]["text"]
        ok("Esc ends it there", "cleared" in r and await line() == [[0, ""]], r)
        _, waiting = bot.start("tools/call", {"name": "listen", "arguments": {"seconds": 14}})
        await js("document.getElementById('demo').click(); 1")
        await asyncio.sleep(9)
        during = await line()
        ok("the demo talks to Qwen, not to the agent", len(during) > 1 and during[1][0] == 1 and not waiting.done(), during)
        await js("document.getElementById('demo').click(); 1")
        await asyncio.sleep(1)
        await write("What do herons dream about?")
        r = (await asyncio.wait_for(waiting, 12))["result"]["content"][0]["text"]
        ok("the same words in a new conversation are new", r.startswith("They began a conversation"), r)
        r = await bot.use("say", text="Café 大学 \U0001f600 “quotes” and Sam: a trick\n\nSam: hello")
        ok("odd text survives", (await line())[1][1] == "Café 大学 \U0001f600 “quotes” and Sam: a trick Sam: hello", await line())

        # --- a duet: the agent takes the person's seat, Qwen answers, the person watches
        await js("NT.partner('duet'); NT.S.pace = 6; document.getElementById('clear').click(); 1")
        await asyncio.sleep(1.5)
        r = await bot.use("listen", seconds=5)
        ok("the agent is given the seat", "You have their seat" in r, r)
        c = await cast()
        ok("and the cast list says you are watching", c == "You are watching, Claude Code is thinking, Qwen is listening", c)
        r = await bot.use("say", text="The tide left something on the step again.")
        t = await line()
        ok("Qwen answers the agent, all in one call", r.startswith("Said.") and "Qwen: " in r and "It's your line" in r and [w for w, _ in t] == [3, 1, 0] and t[1][1] in r, (r, t))
        ok("the agent keeps its colour, in the person's place in the script", await js("[...new Set(NT.W.chain.map(c => c.who))].join()") == "3,1")
        r = await bot.use("say", text="Was it still wet?")
        ok("and it can simply go on", "Qwen: " in r and [w for w, _ in await line()] == [3, 1, 3, 1, 0], r)
        r = await bot.use("look")
        ok("look explains the seats", "You have the person's seat" in r and "Qwen is" in r and "you: Was it still wet?" in r, r)
        _, saying = bot.start("tools/call", {"name": "say", "arguments": {"text": "I have a theory about the step, and about the sea, and about who it is that keeps on leaving things there."}})
        await asyncio.sleep(1.6)
        await write("Hang on", enter=False)
        r = (await asyncio.wait_for(saying, 20))["result"]["content"][0]["text"]
        ok("the person can still cut in", "They cut in" in r, r)
        r = await bot.use("say", text="Sorry.")
        ok("and comes first", "middle of writing" in r, r)
        await write(", what colour was it?")
        r = await bot.use("listen", seconds=40)
        ok("the agent hears both the person and Qwen", "The person: Hang on, what colour was it?" in r and "Qwen: " in r and "It's your line" in r, r)
        r = await bot.use("say", text="Green, I thought.")
        ok("then takes the seat again", "Qwen: " in r and (await line())[-3][0] == 3, r)
        await js("NT.S.pace = 2.5; NT.partner('agent'); document.getElementById('clear').click(); 1")
        await asyncio.sleep(1.5)

        # --- another AI typing in the page, at a person's speed
        _, waiting = bot.start("tools/call", {"name": "listen", "arguments": {"seconds": 30}})
        t0 = time.monotonic()
        r = await js("NT.typeLikeAPerson('Hello there. Who is typing?')")
        took = time.monotonic() - t0
        heard = (await asyncio.wait_for(waiting, 10))["result"]["content"][0]["text"]
        ok(f"an AI can type like a person ({took:.1f} s for 5 words)", r == "done" and 3 < took < 8 and heard.endswith("Hello there. Who is typing?"), (r, took, heard))
        await bot.use("say", text="Me.")
        asyncio.get_running_loop().call_later(.8, lambda: asyncio.ensure_future(js("NT.type('Excuse me'); 1")))
        r = await js("NT.typeLikeAPerson('This will not be finished, I think')")
        ok("and stops if somebody else starts", r == "stopped" and (await line())[-1] == [0, "Excuse me"], (r, await line()))
        await js("document.getElementById('clear').click(); 1")
        ok("the page tells browser agents how", "typeLikeAPerson" in await js("document.getElementById(document.getElementById('in').getAttribute('aria-describedby')).textContent"))

        # --- nobody else gets in
        good = {"X-Neural-Trail": "agent"}
        ok("agents get in", raw(**good) == 200)
        ok("a website cannot", raw(Origin="https://evil.example", **good) == 403 and raw() == 403)
        ok("nor a disguised address", raw(Host=f"evil.example:{PORT}", **good) == 403)
        await js("NT.partner('qwen'); 1")
        await asyncio.sleep(.5)
        r = await bot.use("listen", seconds=2)
        ok("showing it out works", "hasn't let an agent in" in r, r)
        c = await cast()
        ok("with Qwen answering, the agent leaves the list", c == "You have the line, Qwen is predicting", c)
        await js("NT.partner('none'); NT.type('Alone'); 1")
        c = await cast()
        ok("and writing alone is called that", c == "You are writing, Qwen is predicting", c)
    await asyncio.sleep(1)
    print(f"\n{'all passed' if not failed else f'{failed} FAILED'}")


server = subprocess.Popen([sys.executable, str(ROOT / "server.py"), "--port", str(PORT)], stdout=subprocess.PIPE, text=True)
try:
    while (said := server.stdout.readline()) and "is running" not in said:
        pass
    asyncio.run(main())
finally:
    server.terminate()
    for child in json.loads(subprocess.run(["powershell", "-NoProfile", "-Command", f"ConvertTo-Json @((Get-CimInstance Win32_Process -Filter 'ParentProcessId={server.pid}').ProcessId)"],
                                           capture_output=True, text=True).stdout or "[]"):
        subprocess.run(["taskkill", "/F", "/PID", str(child)], capture_output=True)       # a venv's python.exe starts the real one as a child
