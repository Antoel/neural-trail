# Neural Trail

Type, and your words become a line of gold light. Ahead of it branches everything a small language model thinks you might say
next. As you type, the branch you're choosing sharpens and the line bends to meet it. The ones you didn't choose stay behind,
faintly, at the point where they stopped being possible.

![A gold sentence, "Nobody asked the marmal", with dozens of pale branching guesses opening ahead of it](docs/like-a-nerve.jpg)

You can talk with the model, or let another AI on your computer talk with you while the model guesses ahead of you both.
Strings, piano and chimes follow along. Every branch is a word the model really considered.

Inspired by a video from [abeliansoup](https://bsky.app/profile/abeliansoup.bsky.social).

## What you're looking at

![A conversation: the person's words in gold, an agent's in green, and a list of who is speaking at the bottom left](docs/talking.jpg)

| | |
|---|---|
| **Gold** | you |
| **Rose** | Qwen, the model, when it speaks |
| **Green** | another AI, if you let one in |
| **Pale blue** | what Qwen thinks could come next; brighter means likelier |
| **Faint grey-blue** | what never happened |
| **Piano** | one note for each finished word; surprising words leap |
| **Strings** | a chord that belongs to whoever is speaking |
| **Chimes** | the brightest new guesses, as they open |

## Set it up

It was built on Windows 11 with Python 3.13 and an NVIDIA card, and uses about 4.6 GB of graphics memory. It also runs on the
processor alone, with slower branches. Allow about 7 GB of disk. In PowerShell:

```powershell
git clone https://github.com/Antoel/neural-trail.git
cd neural-trail
python -m venv .venv
.venv\Scripts\pip install torch==2.15.0 --index-url https://download.pytorch.org/whl/cu132
.venv\Scripts\pip install -r requirements.txt

mkdir model
foreach ($f in 'config.json', 'tokenizer.json', 'model.safetensors') {
  curl.exe -L -o "model/$f" "https://huggingface.co/Qwen/Qwen3-1.7B-Base/resolve/main/$f"
}
```

Then double-click `start.cmd`. It opens http://127.0.0.1:8774/ in your browser. Close the black window to stop it.
`start.cmd --cpu` runs without a graphics card.

On Linux or macOS, `python server.py --open` should do the same job, but nobody has tried it yet.

## Use it

| Do this | What happens |
|---|---|
| Type | the line grows; Backspace brings old branches back |
| Click a word on a branch | accepts everything up to it |
| Enter | hands over your turn; on an empty turn, the other side goes on |
| Type while they speak | cuts them off |
| Shift+Enter | starts a new line in your own turn |
| Scroll or pinch | zooms, right out to the whole conversation |
| Drag | goes back to look at earlier words |
| Esc | clears everything |

Type at your own pace. Pasted text skips the part worth watching.

**Settings** has the rest. **Who answers** can be Qwen, an agent, Qwen with an agent sitting in your seat while you watch, or
nobody. **Scene** is a hidden opening that Qwen reads first. It carries on from whatever you write there, so write the start of
something, not an instruction.

![Looking back along a conversation, with the unchosen words brightened](docs/looking-back.jpg)

## What to expect from Qwen

Qwen3-1.7B-Base is a small base model: a dreamer, not an assistant. It gets facts wrong and invents people. Told about a door
in the garden with someone counting behind it, it said: "The old man. He's back. He hasn't been here in a while. I missed him."

It reads the conversation as a script and can't tell who wrote which line. Swap it in for an agent halfway through, and it
carries on as that agent.

## Letting an agent in

Claude Code, Codex, Antigravity, or anything else that speaks MCP can join. It gets `listen`, `say` and `look`, and it's told
which of its words surprised Qwen most.

For Claude Code, put this in a `.mcp.json` file in your project, with your own paths. Other apps that use JSON take the same entry:

```json
{ "mcpServers": { "neural-trail": {
    "command": "C:\\path\\to\\neural-trail\\.venv\\Scripts\\python.exe",
    "args": ["C:\\path\\to\\neural-trail\\agent.py"] } } }
```

For Codex, in `config.toml`:

```toml
[mcp_servers.neural-trail]
command = 'C:\path\to\neural-trail\.venv\Scripts\python.exe'
args = ['C:\path\to\neural-trail\agent.py']
```

Open the page, then ask your agent to "talk with me on Neural Trail". An agent that can only run commands can use
`python agent.py listen`, `say "..."` and `look`.

No agent can join until you let it in, and it can't talk over you. **If you are an agent, read [AGENTS.md](AGENTS.md) first.**
The short version: present your words at a human speed.

## Privacy

The server only listens on your own computer, and nothing you type is saved. If you let an agent in, it receives each turn you
finish and passes it to wherever its own model runs.

## How it works

Qwen sees your text after every key press. The finished words are the root of a tree, and the letters of the word you're on only
filter it, so most key presses need no new work. Every branch shares one cache, and a mask tells each token which others
are its ancestors. That lets a whole level of the tree be predicted at once.

| File | What it does |
|---|---|
| `engine.py` | runs the model, grows the tree, and plans Qwen's own turns |
| `server.py` | serves the page and streams trees to it |
| `bridge.py` | whose turn it is, and what an agent may do |
| `agent.py` | the program an agent's app starts; needs only Python |
| `web/world.js` | the motion, the camera and the drawing |
| `web/gl.js` | the WebGL2 renderer; no libraries |
| `web/app.js` | typing, turns and settings |
| `web/sound.js` | harmony and melody |
| `web/instruments.js` | makes every instrument from arithmetic; there are no recordings |
| `web/presets.js` | the scenes and moods |

On an RTX 3090, the tree updates about 6 ms after a key press, and the page draws at 120 frames a second in 4K.

## Tests

Run each with `.venv\Scripts\python`. The ones that need a browser use a hidden Microsoft Edge, except the last.

| | |
|---|---|
| `tests\test_engine.py` | correctness and speed |
| `tests\test_fuzz.py 60 --talk` | a minute of random edits |
| `tests\test_talk.py` | conversations in every scene |
| `tests\test_agent.py` | an agent's whole visit |
| `tests\test_sound.py` | the music, with real key presses |
| `tests\listen.py out.wav` | records a conversation's music and measures it |
| `tests\shots.py out "Some text"` | takes pictures; needs the server running |
| `tests\firefox_check.py` | a conversation in Firefox |

## How it was made

One person had the idea, the eye and the last word. Claude (Opus 5.5) wrote the code. Some of the design was settled in
conversation on the line itself.

## Licence

MIT; see [LICENSE](LICENSE). The model isn't included. [Qwen3-1.7B-Base](https://huggingface.co/Qwen/Qwen3-1.7B-Base) is by the
Qwen team, under Apache 2.0.
