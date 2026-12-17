"""Neural Trail - the bridge between an agent on this PC and the page.

The page tells us, with every key press, whose turn it is.  An agent (through agent.py) can wait for the
person's finished turn, and can speak when it is its turn or when the line is free.  The manners live here:
an agent never talks over someone who is writing, and has to be let in by the person first.

In a duet the agent sits in the person's seat instead: it speaks, Qwen answers, and the person watches.  They can
still cut in whenever they like, and the agent hears about it.
"""
import asyncio
import itertools
import re
import time

from aiohttp import web

YOU, QWEN, AGENT, PROD = 0, 1, 2, 3       # PROD: an agent in the person's seat
OPEN = ("agent", "duet")             # the choices that let an agent in
LONGEST = 1500                      # characters in one go; longer belongs in the agent's own chat


def clean(text):
    """One flowing line of plain speech: no line breaks, no markdown furniture, no control characters."""
    text = re.sub(r"```.*?```", " ", str(text), flags=re.S)
    text = re.sub(r"^\s*(?:#{1,6}|[-*+]|\d+\.)\s+", "", text, flags=re.M)
    text = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", text)
    text = re.sub(r"\*\*|__|`", "", text)
    text = "".join(" " if c.isspace() else c for c in text if c.isspace() or c.isprintable())
    return re.sub(r" {2,}", " ", text).strip()


def nice_name(raw):
    raw = re.sub(r"[^\w .-]", "", str(raw or ""))[:40].strip()
    for key, name in (("claude-code", "Claude Code"), ("claude", "Claude"), ("codex", "Codex"), ("antigravity", "Antigravity"), ("gemini", "Gemini")):
        if key in raw.lower():
            return name
    return raw.replace("-", " ").title() or "An agent"


class Bridge:
    def __init__(self, engine_call):
        self.engine_call = engine_call      # run something on the model's own thread, in turn
        self.pages = {}                     # socket -> the last thing that page told us
        self.pulse = asyncio.Event()        # set, and replaced, whenever anything changes
        self.heard = None                   # the last finished turn the agent has actually received
        self.seen = (None, 0)               # in a duet: which conversation, and how many of its turns the agent knows about
        self.ids = itertools.count(1)
        self.current = None                 # the speech on the line now: {id, text, done}
        self.talking = asyncio.Lock()
        self.presence = None
        self.knocked = 0.0

    # ------------------------------------------------------------ from the page
    def page_says(self, ws, msg):
        self.pages[ws] = {"turns": msg.get("turns") or [], "partner": msg.get("partner"), "chat": msg.get("chat", 0),
                          "scene": (msg.get("params") or {}).get("primer", ""), "names": [(msg.get("params") or {}).get(k, "") for k in ("you", "other")],
                          "at": time.monotonic()}
        self.beat()

    def page_gone(self, ws):
        if self.pages.pop(ws, None) and self.current and self.current["ws"] is ws:
            self.finish({"id": self.current["id"], "said": "", "gone": True})
        self.beat()

    def finish(self, report):
        if self.current and report.get("id") == self.current["id"] and not self.current["done"].done():
            self.current["done"].set_result(report)
        self.beat()

    def beat(self):
        self.pulse.set()
        self.pulse = asyncio.Event()

    async def change(self, until):
        """Wait for something to change.  False once time is up."""
        left = until - time.monotonic()
        if left <= 0:
            return False
        try:
            await asyncio.wait_for(self.pulse.wait(), left)
        except asyncio.TimeoutError:
            return False
        return True

    # ------------------------------------------------------------- to the page
    async def tell(self, note, only=None):
        for ws in [only] if only else list(self.pages):
            try:
                await ws.send_json({"agent": note})
            except (ConnectionError, RuntimeError):
                pass

    async def show(self, name, doing, ttl):
        self.presence = {"name": name, "doing": doing, "ttl": ttl, "until": time.monotonic() + ttl}
        await self.tell({"name": name, "doing": doing, "ttl": ttl})

    async def greet(self, ws):
        """A page has just connected: is anyone already waiting for it?"""
        p = self.presence
        if p and p["until"] > time.monotonic():
            await self.tell({"name": p["name"], "doing": p["doing"], "ttl": p["until"] - time.monotonic()}, ws)

    # -------------------------------------------------------------- the state
    def page(self):
        """The page to talk to: the one used last, preferring one that has let agents in."""
        ranked = sorted(self.pages.items(), key=lambda i: (i[1]["partner"] in OPEN, i[1]["at"]))
        return ranked[-1] if ranked else (None, None)

    def standing(self, p):
        """(whose move it is, key, text) from what the page last said."""
        turns = p["turns"]
        if not turns:
            return "free", None, ""
        who, text = turns[-1]
        if who == AGENT and not text.strip():
            before = turns[-2] if len(turns) > 1 else [AGENT, ""]
            said = before[1].strip() if before[0] == YOU else ""
            return "yours", f"{p['chat']}:{len(turns)}:{said}", said
        if who == YOU:
            return ("writing" if text.strip() else "free"), None, ""
        return "speaking", None, ""

    def news(self, p):
        """In a duet: finished turns the agent hasn't heard about yet, and the key that marks them as heard."""
        done = p["turns"][:-1] if p["turns"] and not p["turns"][-1][1].strip() else p["turns"]
        known = self.seen[1] if self.seen[0] == p["chat"] and self.seen[1] <= len(done) else 0
        return [[w, t.strip()] for w, t in done[known:] if w in (YOU, QWEN)][-12:], f"duet:{p['chat']}:{len(done)}"

    async def knock(self, name):
        if time.monotonic() - self.knocked > 15:
            self.knocked = time.monotonic()
            await self.tell({"knock": name})

    # --------------------------------------------------------- what agents ask
    async def listen(self, name, wait):
        until, state = time.monotonic() + wait, "quiet"
        while True:
            ws, p = self.page()
            if not p:
                state = "no_page"
            elif p["partner"] not in OPEN:
                state = "not_let_in"
                await self.knock(name)
            elif p["partner"] == "duet":
                move, _, _ = self.standing(p)
                if move == "free":                  # Qwen has finished, or nothing has begun: the next line is the agent's
                    fresh, key = self.news(p)
                    return {"state": "floor", "new": fresh, "key": key, "first": len(p["turns"]) <= 1}
                state = "writing" if move == "writing" else "quiet"
            else:
                move, key, said = self.standing(p)
                if move == "yours" and key != self.heard:
                    return {"state": "said", "text": said, "key": key, "first": p["turns"][0][1].strip() == said and len(p["turns"]) <= 2}
                state = "writing" if move == "writing" else "quiet"
                if not self.presence or self.presence["doing"] != "listening" or self.presence["until"] - time.monotonic() < 15 or self.presence["name"] != name:
                    await self.show(name, "listening", 40)
            if not await self.change(min(until, time.monotonic() + 10)) and time.monotonic() >= until:
                return {"state": state}

    async def got_it(self, name, key):
        """The agent confirms it really received a turn (a cancelled call must not swallow someone's words)."""
        if key.startswith("duet:"):
            chat, count = key[5:].rsplit(":", 1)
            self.seen = (next((p["chat"] for p in self.pages.values() if str(p["chat"]) == chat), None), int(count))
        else:
            self.heard = key
        await self.show(name, "thinking", 240)
        return {"state": "ok"}

    async def say(self, name, text, wait):
        text = clean(text)
        if not text:
            return {"state": "empty"}
        if len(text) > LONGEST:
            return {"state": "too_long", "length": len(text), "longest": LONGEST}
        until = time.monotonic() + wait
        async with self.talking:
            if self.current and not self.current["done"].done():       # still finishing the last thing it said
                if not await self.spoken(until):
                    return {"state": "still_speaking"}
            ws, p = self.page()
            if not p:
                return {"state": "no_page"}
            if p["partner"] not in OPEN:
                await self.knock(name)
                return {"state": "not_let_in"}
            duet = p["partner"] == "duet"
            move, key, said = self.standing(p)
            if move == "yours" and key != self.heard:
                return {"state": "unheard", "text": said, "key": key}
            if duet and move == "free" and (fresh := self.news(p))[0]:
                return {"state": "floor", "new": fresh[0], "key": fresh[1], "first": False, "unsaid": True}
            if move not in ("yours", "free"):
                return {"state": "writing"}
            self.current = {"id": next(self.ids), "ws": ws, "text": text, "done": asyncio.get_running_loop().create_future()}
            await self.show(name, "speaking", 20 + len(text) / 4)
            await self.tell({"say": text, "id": self.current["id"]}, ws)
            if not await self.spoken(until):
                return {"state": "speaking"}
            report = self.current["done"].result()
        if report.get("refused"):
            await self.show(name, "listening", 40)
            return {"state": "writing"}
        if report.get("gone") or report.get("cleared"):
            return {"state": "cleared"}
        await self.show(name, "listening", 40)
        result = {"state": "done", "cut": bool(report.get("cut")), "said": str(report.get("said", "")).strip(),
                  "surprise": await self.weigh(report, PROD if duet else AGENT)}
        if duet and not result["cut"]:              # stay for the answer
            result["duet"] = True
            while True:
                ws, p = self.page()
                if not p or p["partner"] != "duet":
                    break
                if self.standing(p)[0] == "free":
                    result["new"], key = self.news(p)
                    await self.got_it(name, key)
                    break
                if not await self.change(until):
                    break
        return result

    async def spoken(self, until):
        while not self.current["done"].done():
            if not await self.change(until):
                return self.current["done"].done()
        return True

    async def weigh(self, report, who):
        """The words Qwen least expected, once the model has caught up with the whole sentence."""
        said = str(report.get("said", "")).strip()
        for _ in range(12):
            words = await self.engine_call(lambda e: e.surprise(who))
            if " ".join(w for w, _ in words) == said:
                return sorted(([w, round(b, 1)] for w, b in words if b >= 9), key=lambda t: -t[1])[:4]
            await asyncio.sleep(.08)
        return []

    async def look(self, name):
        ws, p = self.page()
        if not p:
            return {"state": "no_page"}
        if p["partner"] not in OPEN:
            await self.knock(name)
            return {"state": "not_let_in"}
        who = {YOU: "person", QWEN: "qwen", AGENT: "you", PROD: "you"}
        move, _, _ = self.standing(p)
        return {"state": "ok", "move": move, "turns": [[who.get(w, "?"), t.strip()] for w, t in p["turns"] if t.strip()][-40:],
                "scene": p["scene"], "names": p["names"], "duet": p["partner"] == "duet"}


def routes(bridge):
    """Local HTTP for agent.py.  A web page in some other tab must never reach this."""
    def guard(handler):
        async def run(request):
            host = request.headers.get("Host", "").rsplit(":", 1)[0]
            if "Origin" in request.headers or request.headers.get("X-Neural-Trail") != "agent" or host not in ("127.0.0.1", "localhost"):
                raise web.HTTPForbidden()
            return web.json_response(await handler(await request.json()))
        return run

    wait = lambda d: max(0.0, min(float(d.get("wait", 5)), 120.0))
    name = lambda d: nice_name(d.get("name"))
    return [web.post("/agent/listen", guard(lambda d: bridge.listen(name(d), wait(d)))),
            web.post("/agent/heard", guard(lambda d: bridge.got_it(name(d), str(d["key"])))),
            web.post("/agent/say", guard(lambda d: bridge.say(name(d), d.get("text", ""), wait(d)))),
            web.post("/agent/look", guard(lambda d: bridge.look(name(d))))]
