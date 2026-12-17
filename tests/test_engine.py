"""Checks the engine: correctness of tree attention, then speed while 'typing'.

Run:  .venv\\Scripts\\python tests\\test_engine.py
"""
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent))
import torch
from engine import Engine

dev = "cpu" if "--cpu" in sys.argv else "cuda"
e = Engine(device=dev)

# 1. Greedy continuation must be fluent: proves weights, RoPE and norms are wired correctly.
def greedy(text, n=24):
    from engine import Node
    ids = e.tok.encode(text).ids
    node, chain = None, []
    for t in ids:
        node = Node(node, t, "", 1.0)
        chain.append(node)
    e.evaluate(chain)
    out = []
    for _ in range(n):
        node = Node(node, e.ids[node.cand[0][1]], "", 1.0)
        out.append(node.tok)
        e.evaluate([node])
    return e.tok.decode(out)

for t in ["The capital of Australia is", "Once upon a time, in a forest at the edge of the world,"]:
    print(repr(t), "->", repr(greedy(t)))
e.reset()

# 2. A branch scored inside the tree must equal the same text scored on its own.
def final(text):
    state = None
    for state in e.update(text):
        pass
    return state

st = final("One theory says I'm a ")
deep = max((n for n in e.root.walk() if n.row is not None), key=lambda n: n.depth)
path, n = [], deep
while n:
    path.append(n)
    n = n.parent
path.reverse()
from engine import Node
solo, prev = [], None
for p in path:
    prev = Node(prev, p.tok, "", 1.0)
    solo.append(prev)
e.evaluate(solo)
a, b = deep.row.float(), solo[-1].row.float()
print(f"tree vs alone: depth {deep.depth}, max prob difference {(a.exp() - b.exp()).abs().max():.4f}, "
      f"same top word: {int(a.argmax()) == int(b.argmax())}")
e.reset()

# 3. Simulated typing, one character at a time.
text = "One theory says I'm a simulator. Nobody asked the marmalade, though."
firsts, totals, misses = [], [], 0
if dev == "cuda":
    torch.cuda.synchronize()
for i in range(1, len(text) + 1):
    t0 = time.perf_counter()
    first = None
    for st in e.update(text[:i]):
        if first is None:
            first = time.perf_counter() - t0
    firsts.append(first * 1000)
    totals.append((time.perf_counter() - t0) * 1000)
    live = [x for x in st["nodes"] if x[4] > -14]
    tops = sorted((x for x in st["nodes"] if x[1] == st["root"]), key=lambda x: -x[4])[:6]
    if text[i - 1] in " s" or i % 9 == 0:
        print(f"{text[:i][-26:]!r:30} {firsts[-1]:5.0f}/{totals[-1]:4.0f} ms  live {len(live):3}  "
              + "  ".join(f"{x[2]!r}:{2**x[4]:.2f}" for x in tops))
firsts_s, totals_s = sorted(firsts[1:]), sorted(totals[1:])
print(f"\nfirst response: median {firsts_s[len(firsts_s)//2]:.0f} ms, worst {firsts_s[-1]:.0f} ms")
print(f"full tree:      median {totals_s[len(totals_s)//2]:.0f} ms, worst {totals_s[-1]:.0f} ms")
print(f"cache slots used {len(e.inuse)}")
if dev == "cuda":
    print(f"GPU memory {torch.cuda.max_memory_allocated() / 1e9:.1f} GB")

# 4. Backspacing must bring back the very same branches.
before = {x[0] for x in final("One theory says I'm a ")["nodes"]}
final("One theory says I'm a dream ")
after = {x[0] for x in final("One theory says I'm a ")["nodes"]}
print(f"backspace keeps {len(before & after)} of {len(before)} branches")

# 5. Awkward input must not crash.
for t in ["", " ", "\n", "a  b", "café naïve \U0001f600 ok ", "x" * 60, "Hello\nworld", "I'm", "1234 + 5 = ",
          "大 ", "The end. " * 40, "Tab\there", "One"]:
    s = final(t)
    print(f"ok {t[:24]!r:30} chain {len(s['chain']):3} nodes {len(s['nodes'])}")
