"""Neural Trail - prediction engine.

Runs a small Qwen3 base model directly (no transformers library) and keeps a
*tree* of possible futures after the typed text.

Key ideas
---------
* Every token in the tree owns one "slot" in a single preallocated KV cache.
  An ancestor matrix says which slots each token may attend to, so many
  branches share one cache and one whole level of the tree is one forward pass.
* Text is split into  committed + pending.  `committed` ends at the last
  finished word; `pending` is the word being typed (with its leading space).
  The tree is rooted at the end of `committed`, and pending letters only
  *filter* it - so most keystrokes need little or no model work.
* If the letters rule out the visible branches, hidden words that still fit
  are pulled out of the full vocabulary scores already computed ("sprouting").
* In a conversation the text is a list of turns.  The model reads a transcript
  with the speakers' names in it; those tokens are in the chain but `hidden`,
  so the page never sees them.  Qwen's turn is planned a few words ahead along
  branches of the same tree (`plan_reply`), and ends where it would start a new
  paragraph.
"""
import bisect
import heapq
import itertools
import json
import math
import random
import re
import time
from pathlib import Path

import torch
import torch.nn.functional as F
from safetensors.torch import load_file
from tokenizers import Tokenizer

HERE = Path(__file__).parent
WORDY = re.compile(r"^ ?[A-Za-zÀ-ÖØ-öø-ÿ'’]+$")
PUNCT = re.compile(r"^(?:[.,;:!?]|\.\.\.|…| ?—| ?–|'|’| \"| “|\"|”)$")
DIGIT = re.compile(r"^ ?\d$")
CRUDE = re.compile(r"^ ?(?:\w*fuck\w*|\w*shit\w*|\w*asshole\w*|bitch\w*|cunt\w*|nigg\w*|fag|fagg\w*|retard(?:ed|s)?|whore\w*|slut\w*|rap(?:e|ed|ist|ists)|porn\w*)$", re.I)
STOP = set("""a an the of to in on at by for with from as is was are were be been being it its
this that these those and or but if so not no i you he she we they me him her us them my your his
our their has have had do does did will would can could there which who what when where how""".split())


class Qwen3:
    """Minimal Qwen3 forward pass with slot-addressed KV cache and tree attention."""

    def __init__(self, path, device, dtype, max_slots):
        cfg = json.loads((path / "config.json").read_text())
        self.L, self.H = cfg["num_hidden_layers"], cfg["num_attention_heads"]
        self.KVH, self.D = cfg["num_key_value_heads"], cfg["head_dim"]
        self.eps, self.device, self.dtype = cfg["rms_norm_eps"], device, dtype
        self.max_slots = max_slots
        sd = load_file(str(path / "model.safetensors"), device=str(device))
        sd = {k.removeprefix("model."): v.to(dtype) for k, v in sd.items()}
        self.emb = sd["embed_tokens.weight"]
        self.head = sd.get("lm_head.weight", self.emb) if not cfg["tie_word_embeddings"] else self.emb
        self.norm = sd["norm.weight"]
        names = {"in": "input_layernorm", "post": "post_attention_layernorm",
                 "q": "self_attn.q_proj", "k": "self_attn.k_proj", "v": "self_attn.v_proj",
                 "o": "self_attn.o_proj", "qn": "self_attn.q_norm", "kn": "self_attn.k_norm",
                 "gate": "mlp.gate_proj", "up": "mlp.up_proj", "down": "mlp.down_proj"}
        self.layers = [{a: sd[f"layers.{i}.{b}.weight"] for a, b in names.items()} for i in range(self.L)]
        theta = cfg.get("rope_theta") or cfg["rope_parameters"]["rope_theta"]
        inv = 1.0 / theta ** (torch.arange(0, self.D, 2, device=device).float() / self.D)
        t = torch.arange(max_slots, device=device).float()[:, None] * inv[None]
        self.cos = torch.cat([t, t], -1).cos().to(dtype)
        self.sin = torch.cat([t, t], -1).sin().to(dtype)
        shape = (self.L, self.KVH, max_slots, self.D)
        self.K = torch.zeros(shape, device=device, dtype=dtype)
        self.V = torch.zeros(shape, device=device, dtype=dtype)
        self.anc = torch.zeros((max_slots, max_slots), device=device, dtype=torch.bool)

    def rms(self, x, w):
        return F.rms_norm(x, (x.shape[-1],), w, self.eps)

    def rope(self, x, cos, sin):
        a, b = x.chunk(2, -1)
        return x * cos + torch.cat([-b, a], -1) * sin

    @torch.inference_mode()
    def forward(self, toks, pos, slots, top):
        """toks/pos/slots: 1-D long tensors. `top` = highest slot in use + 1."""
        n = toks.shape[0]
        x = self.emb[toks]
        cos, sin = self.cos[pos][None], self.sin[pos][None]
        mask = self.anc[slots][:, :top][None, None]
        rep = self.H // self.KVH
        for i, w in enumerate(self.layers):
            h = self.rms(x, w["in"])
            q = self.rms(F.linear(h, w["q"]).view(n, self.H, self.D), w["qn"]).transpose(0, 1)
            k = self.rms(F.linear(h, w["k"]).view(n, self.KVH, self.D), w["kn"]).transpose(0, 1)
            v = F.linear(h, w["v"]).view(n, self.KVH, self.D).transpose(0, 1)
            self.K[i].index_copy_(1, slots, self.rope(k, cos, sin))
            self.V[i].index_copy_(1, slots, v)
            kk = self.K[i, :, :top].repeat_interleave(rep, 0)
            vv = self.V[i, :, :top].repeat_interleave(rep, 0)
            o = F.scaled_dot_product_attention(self.rope(q, cos, sin)[None], kk[None], vv[None], attn_mask=mask)
            x = x + F.linear(o[0].transpose(0, 1).reshape(n, -1), w["o"])
            h = self.rms(x, w["post"])
            x = x + F.linear(F.silu(F.linear(h, w["gate"])) * F.linear(h, w["up"]), w["down"])
        return F.linear(self.rms(x, self.norm), self.head)


class Node:
    __slots__ = ("id", "parent", "tok", "text", "p", "slot", "depth", "kids", "row", "cand", "used",
                 "hidden", "who", "endp", "fold", "gone")
    ids = itertools.count(1)

    def __init__(self, parent, tok, text, p, hidden=False, who=0):
        self.id = next(Node.ids)
        self.parent, self.tok, self.text, self.p = parent, tok, text, p
        self.slot = -1            # cache slot once evaluated
        self.depth = parent.depth + 1 if parent else 0
        self.kids = []
        self.row = None           # log-probs over the display vocabulary (on device)
        self.cand = None          # likeliest continuations [(logp, vocab index)]
        self.used = set()
        self.hidden = hidden      # a speaker's name or a paragraph break: context only, never drawn
        self.who = who            # 0 the person, 1 Qwen, 2 an agent answering, 3 an agent in the person's seat
        self.endp = 0.0           # chance that the paragraph ends right here
        self.fold = None          # {punctuation: share of it that carried the line break with it}
        self.gone = False

    def walk(self):
        stack = [self]
        while stack:
            n = stack.pop()
            yield n
            stack.extend(n.kids)


DEFAULTS = {"temperature": 1.15, "branches": 10, "depth": 7, "budget": 140, "primer": "",
            "talk": False, "you": "Sam", "other": "Wren"}
SPEAK_COOLER = 0.7     # Qwen chooses its own words at this fraction of the display temperature
SPEAK_TOP_P = 0.92
CONTEXT = 9000         # characters of talk the model keeps in mind
NO_REPEAT = 5          # never say the same five tokens in a row that were already said
TURN_SOFT, TURN_HARD = 55, 90      # tokens: after the first, stop at a sentence end; after the second, stop


class Engine:
    KEEP = 18          # committed tokens whose untaken branches stay alive
    MAX_SLOTS = 6144
    BATCH = 24

    def __init__(self, model_dir=HERE / "model", device="cuda", seed=None):
        self.device = torch.device(device)
        dtype = torch.bfloat16
        t0 = time.time()
        self.tok = Tokenizer.from_file(str(model_dir / "tokenizer.json")).compile()
        self.m = Qwen3(model_dir, self.device, dtype, self.MAX_SLOTS)
        self._build_vocab()
        self.params = dict(DEFAULTS)
        self.rng = random.Random(seed)            # None: a different conversation every time
        self.evals = self.eval_tokens = 0
        self.chain, self.synced = [], []
        self.spelling = {}         # how finished stretches of text were split into tokens, so a restart splits them alike
        self.cut, self.gone, self.tell_all = 0, (), False
        self.reset()
        print(f"engine ready on {device} in {time.time() - t0:.1f}s, {len(self.words)} display tokens", flush=True)

    # ---------------------------------------------------------------- vocab
    def _build_vocab(self):
        n = self.tok.get_vocab_size(with_added_tokens=False)
        items = []
        for i in range(n):
            s = self.tok.decode([i], skip_special_tokens=False)
            if "�" in s or not (WORDY.match(s) or PUNCT.match(s) or DIGIT.match(s)):
                continue
            core = s.strip()
            if CRUDE.match(s):                             # can be typed, is never suggested
                continue
            if len(core) > 3 and core.isupper():           # SHOUTING / code constants
                continue
            if re.search(r"[a-z][A-Z]", core):             # camelCase
                continue
            items.append((s, i))
        items.sort()
        self.words = [s for s, _ in items]
        self.ids = [i for _, i in items]
        self.index = {s: k for k, s in enumerate(self.words)}
        # Line endings.  "." and the break after it are usually ONE token (".\n\n"), so those are folded
        # back into "." for display, and remembered as "the paragraph may end here".
        fold, ends = [], [self.tok.token_to_id(t) for t in ("<|endoftext|>", "<|im_end|>")]
        for i in range(n):
            s = self.tok.decode([i], skip_special_tokens=False)
            if "\n" in s:
                if not s.strip():
                    ends.append(i)
                elif s.rstrip() in self.index and "\n" in s[len(s.rstrip()):]:
                    fold.append((i, self.index[s.rstrip()]))
        self.bases = sorted({b for _, b in fold})
        self.n_fold = len(fold)
        self.fold_to = torch.tensor([b for _, b in fold], device=self.device)
        self.bases_t = torch.tensor(self.bases, device=self.device)
        self.sel = torch.tensor(self.ids + [i for i, _ in fold] + ends, device=self.device)

    def span(self, prefix):
        """Range of display tokens starting with `prefix` (vocabulary is text-sorted)."""
        return bisect.bisect_left(self.words, prefix), bisect.bisect_left(self.words, prefix + "\U0010ffff")

    def pieces(self, text):
        """Tokenise, pairing each token with the exact characters it covers."""
        ids, out, end, held = self.tok.encode(text).ids, [], 0, []
        for n, t in enumerate(ids):
            held.append(t)
            s = self.tok.decode(held, skip_special_tokens=False)
            if n == len(ids) - 1:
                out.append((t, text[end:]))
            elif "\ufffd" in s:                     # half an emoji: wait for the rest
                out.append((t, ""))
            else:
                out.append((t, text[end:end + len(s)]))
                end, held = end + len(s), []
        return out

    # ---------------------------------------------------------------- slots
    def remember_spelling(self):
        """Keep the exact tokens of the text so far.  After a reset the page can then match old words to new ones."""
        i, seg, self.spelling = 0, [], {}
        for node in self.chain:
            if i >= len(self.synced):
                break
            seg.append((node.tok, node.text))
            if sum(len(t) for _, t in seg) >= len(self.synced[i][0]):
                self.spelling[self.synced[i]] = seg
                i, seg = i + 1, []

    def reset(self):
        self.remember_spelling()
        self.free = list(range(self.MAX_SLOTS))
        heapq.heapify(self.free)
        self.inuse = set()
        toks = [self.tok.token_to_id("<|endoftext|>")]
        for para in re.split(r"\n\s*\n", self.params["primer"].strip()):
            if para.strip():                        # breaks stand alone here, exactly as they do between turns
                toks += self.tok.encode(para.strip()).ids + self.tok.encode("\n\n").ids
        node = None
        chain = []
        for t in toks:
            node = Node(node, t, "", 1.0)
            if chain:
                chain[-1].kids.append(node)
            chain.append(node)
        self.base = node           # everything the user types hangs off this
        self.evaluate(chain, keep=1)
        self.chain = []            # committed nodes, in order
        self.synced = []           # the segments they spell
        self.reply = None          # what Qwen has decided to say next

    @property
    def root(self):
        return self.chain[-1] if self.chain else self.base

    def _alloc(self, node):
        if not self.free:
            raise MemoryError("cache slots exhausted")
        s = heapq.heappop(self.free)
        node.slot = s
        self.inuse.add(s)
        return s

    def drop(self, node):
        """Forget a subtree and give its cache slots back."""
        if node.parent:
            node.parent.kids = [k for k in node.parent.kids if k is not node]
            node.parent.used.discard(node.text)
        for n in list(node.walk()):
            if n.slot >= 0:
                self.inuse.discard(n.slot)
                heapq.heappush(self.free, n.slot)
            n.slot, n.row, n.gone = -1, None, True

    # ----------------------------------------------------------- evaluation
    @torch.inference_mode()
    def evaluate(self, nodes, keep=None):
        """Run the model on nodes whose parents are evaluated or earlier in the list."""
        # (a node can hold a slot but no scores: an old word we dropped to save memory and came back to)
        nodes = [n for n in nodes if n.slot < 0 or n.row is None]
        for a in range(0, len(nodes), 64):
            part = nodes[a:a + 64]
            slots = [n.slot if n.slot >= 0 else self._alloc(n) for n in part]
            top = max(self.inuse) + 1
            st = torch.tensor(slots, device=self.device)
            par = [n.parent.slot if n.parent else -1 for n in part]
            inside = set(slots)
            if not any(p in inside for p in par) and min(par) >= 0:
                self.m.anc[st] = self.m.anc[torch.tensor(par, device=self.device)]
                self.m.anc[st, st] = True
            else:                                   # a chain: rows depend on each other
                for s, p in zip(slots, par):
                    if p >= 0:
                        self.m.anc[s] = self.m.anc[p]
                    else:
                        self.m.anc[s] = False
                    self.m.anc[s, s] = True
            logits = self.m.forward(
                torch.tensor([n.tok for n in part], device=self.device),
                torch.tensor([n.depth for n in part], device=self.device), st, top)
            self.evals += 1
            self.eval_tokens += len(part)
            D, t, sel = len(self.ids), self.params["temperature"], logits[:, self.sel].float()
            prob = torch.softmax(sel / t, -1)
            shown = prob[:, :D].index_add(1, self.fold_to, prob[:, D:D + self.n_fold])
            lp = (shown / shown.sum(-1, keepdim=True)).clamp_min(1e-30).log()
            vals, idx = lp.topk(60, -1)
            vals, idx = vals.tolist(), idx.tolist()
            cool = torch.softmax(sel / (t * SPEAK_COOLER), -1)
            endp = cool[:, D + self.n_fold:].sum(-1).tolist()
            broke = torch.zeros_like(cool[:, :D]).index_add(1, self.fold_to, cool[:, D:D + self.n_fold])[:, self.bases_t]
            share = (broke / (broke + cool[:, self.bases_t]).clamp_min(1e-30)).tolist()
            for j, n in enumerate(part):
                n.row = lp[j].to(torch.float16).clone()
                n.cand = list(zip(vals[j], idx[j]))
                n.endp, n.fold = endp[j], share[j]

    # ------------------------------------------------------------- children
    def add_child(self, node, text, lp):
        for k in node.kids:
            if k.text == text and not k.hidden:
                return k
        kid = Node(node, self.ids[self.index[text]], text, math.exp(lp))
        node.kids.append(kid)
        node.used.add(text)
        return kid

    def grow_children(self, node, count, explore):
        """Give an evaluated node up to `count` children: likely ones, plus some variety."""
        need = count - sum(not k.hidden for k in node.kids)
        if need <= 0 or not node.cand:
            return
        seen = {k.text.strip().lower() for k in node.kids}
        pool = []
        for lp, i in node.cand:
            w = self.words[i]
            key = w.strip().lower()
            if key in seen or not key:
                continue
            seen.add(key)
            pool.append((lp, w))
        if not pool:
            return
        pick = []
        if explore:                                # sampled without replacement, min-p cut
            cut = pool[0][0] + math.log(0.03)
            keyed = [(lp - math.log(-math.log(self.rng.random() + 1e-12) + 1e-12), lp, w)
                     for lp, w in pool if lp > cut]
            keyed.sort(reverse=True)
            pick = [(lp, w) for _, lp, w in keyed[:need]]
        else:                                      # top words, then content words
            first = math.ceil(need * 0.6)
            pick = pool[:first]
            rest = [c for c in pool[first:] if c[1].strip().lower() not in STOP and len(c[1].strip()) > 2]
            pick += rest[:need - first]
        for lp, w in pick:
            self.add_child(node, w, lp)

    # ------------------------------------------------------- matching typing
    def mass(self, node, rem, memo):
        """Probability that the text after `node` starts with `rem`."""
        if not rem:
            return 1.0
        key = (node.id, rem)
        if key in memo:
            return memo[key]
        if node.row is None:
            return 0.15 ** len(rem)
        lo, hi = self.span(rem)
        m = float(node.row[lo:hi].float().exp().sum()) if hi > lo else 0.0
        for k in node.kids:
            if len(k.text) < len(rem) and rem.startswith(k.text) and not k.hidden:
                m += k.p * self.mass(k, rem[len(k.text):], memo)
        memo[key] = m
        return m

    def weigh(self, pending, start=None):
        """Posterior of every active node given the letters typed so far."""
        memo, out = {}, {}
        stack = [(start or self.root, pending, 1.0)]
        while stack:
            node, rem, w = stack.pop()
            total = self.mass(node, rem, memo) if rem else 1.0
            for k in node.kids:
                if k.hidden:
                    continue
                if rem:
                    if k.text.startswith(rem):
                        kw, kr = k.p, ""
                    elif rem.startswith(k.text):
                        kr = rem[len(k.text):]
                        kw = k.p * self.mass(k, kr, memo)
                    else:
                        kw, kr = 0.0, None
                else:
                    kw, kr = k.p, ""
                kw = w * kw / total if total > 0 else 0.0
                out[k.id] = (k, kw, kr)
                if kr is not None:
                    stack.append((k, kr, kw))
        return out

    def sprout(self, pending):
        """Make sure some visible branches agree with the letters typed so far."""
        frontier, rounds = [(self.root, pending)], 0
        while frontier and rounds < 5:
            rounds += 1
            self.evaluate([n for n, _ in frontier])
            nxt = []
            for node, rem in frontier:
                if not rem:
                    continue
                typed = len(rem.strip())
                want = self.params["branches"] if typed == 0 else max(2, 7 - typed)
                fits = [k for k in node.kids if k.text.startswith(rem) and not k.hidden]
                lo, hi = self.span(rem)
                direct = 0.0
                if hi > lo:
                    seg = node.row[lo:hi].float()
                    direct = float(seg.exp().sum())
                    if len(fits) < want:
                        vals, idx = seg.topk(min(want + 4, hi - lo))
                        have = {k.text.strip().lower() for k in fits}
                        for lp, i in zip(vals.tolist(), idx.tolist()):
                            w = self.words[lo + i]
                            if len(fits) >= want:
                                break
                            if w.strip().lower() in have or (typed and lp < vals[0] + math.log(1e-3)):
                                continue
                            have.add(w.strip().lower())
                            fits.append(self.add_child(node, w, lp))
                if typed:                         # words spelled from several tokens
                    parts = []
                    for j in range(1, len(rem)):
                        i = self.index.get(rem[:j])
                        if i is not None and rem[:j].strip():
                            parts.append((float(node.row[i]), rem[:j]))
                    parts.sort(reverse=True)
                    for lp, t in parts[:2]:
                        if math.exp(lp) > direct * 0.5 or (direct < 1e-7 and t == parts[0][1]):
                            nxt.append((self.add_child(node, t, lp), rem[len(t):]))
            frontier = nxt

    # ---------------------------------------------------------- committing
    def split(self, text):
        i = max(text.rfind(" "), text.rfind("\n"), text.rfind("\t"))
        if i < 0:
            return "", text
        return (text[:i], text[i:]) if text[i] == " " else (text[:i + 1], text[i + 1:])

    def spell(self, node, text, hidden, who, known=None):
        """The nodes that spell `text` after `node`: branches that exist where possible, new ones where not."""
        path, fresh = [], []
        weights = self.weigh(text, node) if not hidden and not known else {}
        while text and not hidden and not known:
            best = None
            for k in node.kids:
                if k.id in weights and k.text and text.startswith(k.text):
                    w = weights[k.id][1]
                    if w > 0 and self._spells(k, text[len(k.text):]) and (best is None or w > best[0]):
                        best = (w, k)
            if not best:
                break
            node = best[1]
            path.append(node)
            text = text[len(node.text):]
        for t, piece in known or (self.pieces(text) if text else []):     # words the tree has never heard of
            kid = next((k for k in node.kids if k.tok == t and k.text == piece and k.hidden == hidden), None)
            if kid is None:
                kid = Node(node, t, piece, 1.0 if hidden else 0.0, hidden, who)
                node.kids.append(kid)
                fresh.append(kid)
            path.append(kid)
            node = kid
        for k in path:
            k.who = who
        self.evaluate([k for k in path if k.slot < 0 or (k.row is None and k in fresh)])
        if not hidden:
            odd = []
            for k in fresh:
                i = self.index.get(k.text)
                if i is not None and self.ids[i] == k.tok and k.parent.row is not None:
                    k.p = math.exp(float(k.parent.row[i]))
                else:
                    odd.append(k)
            self.score(odd)
        return path

    @torch.inference_mode()
    def score(self, kids):
        """Exact likelihood of tokens outside the display vocabulary: brackets, symbols, emoji, crude words."""
        for a in range(0, len(kids), 64):
            part = kids[a:a + 64]
            par = [k.parent for k in part]         # run again in their own slots, which changes nothing
            slots = torch.tensor([n.slot for n in par], device=self.device)
            logits = self.m.forward(torch.tensor([n.tok for n in par], device=self.device),
                                    torch.tensor([n.depth for n in par], device=self.device), slots, max(self.inuse) + 1)
            prob = torch.softmax(logits.float() / self.params["temperature"], -1)
            got = prob[torch.arange(len(part), device=self.device), torch.tensor([k.tok for k in part], device=self.device)]
            for k, p in zip(part, got.tolist()):
                k.p = max(p, 1e-9)

    def surprise(self, who):
        """[(word, bits)] for the last turn `who` took: how unlikely each word was to Qwen."""
        line = list(self.chain)
        while line and (line[-1].hidden or line[-1].who != who):
            line.pop()
        words = []
        while line and not line[-1].hidden and line[-1].who == who:
            words.append(line.pop())
        out = []
        for n in reversed(words):
            bits = -math.log2(max(n.p, 1e-9))
            if n.text.startswith(" ") or not out:
                out.append([n.text.strip(), bits])
            else:
                out[-1] = [out[-1][0] + n.text, out[-1][1] + bits]
        return out

    def sync(self, segs):
        """Move the root so the chain spells exactly these segments: [(text, hidden, who)]."""
        segs = [g for g in segs if g[0]]
        if segs == self.synced:
            return
        i = off = n = 0                            # how much of the chain is still right?
        for node in self.chain:
            if node.text:
                while i < len(segs) and off >= len(segs[i][0]):
                    i, off = i + 1, 0
                if i == len(segs) or (node.hidden, node.who) != segs[i][1:] or not segs[i][0].startswith(node.text, off):
                    break
                off += len(node.text)
            n += 1
        while n and not self.chain[n - 1].text:    # never stop in the middle of an emoji
            n -= 1
        back = n < len(self.chain)
        self.chain = self.chain[:n]
        for text, hidden, who in segs[i:]:
            if text[off:]:
                known = self.spelling.get((text, hidden, who)) if not off else None
                self.chain += self.spell(self.root, text[off:], hidden, who, known)
            off = 0
        self.synced = segs
        recent = self.chain[-self.KEEP:]
        for c in recent[:-1]:                      # pasted words still show roads not taken
            if len(c.kids) < 4 and not any(k.hidden for k in c.kids):
                self.grow_children(c, 4, False)
        self.trim(self.KEEP)
        keep = self.KEEP
        while len(self.free) < 900 and keep > 2:   # running short: forget older roads sooner
            keep -= 3
            self.trim(keep)
        if back:                                   # the words just deleted left a big old future:
            for k in list(self.root.walk()):       # thin it, so every branch gets a share of the budget
                hop = k.depth - self.root.depth
                if hop >= 1 and not k.gone and len(k.kids) > (2 if hop < 4 else 0):
                    for q in sorted(k.kids, key=lambda q: -q.p)[2 if hop < 4 else 0:]:
                        self.drop(q)

    def trim(self, keep):
        """Drop untaken branches of committed tokens older than the last `keep`."""
        line = [self.base] + self.chain
        for a, b in zip(line[:-keep - 1], line[1:]):
            for k in [k for k in a.kids if k is not b]:
                self.drop(k)
            if a is not self.base:
                a.row = a.cand = None

    def _spells(self, node, rem):
        if not rem:
            return True
        return any(rem.startswith(k.text) and k.text and self._spells(k, rem[len(k.text):]) for k in node.kids) \
            or self._room(rem)

    @staticmethod
    def _room(rem):
        return rem[0] in " .,;:!?'’—…\"\n"

    # --------------------------------------------------------------- update
    def set_params(self, params):
        new = {k: type(DEFAULTS[k])(v) for k, v in params.items() if k in DEFAULTS}
        old, self.params = self.params, {**self.params, **new}
        if old["primer"] != self.params["primer"]:
            self.reset()
        elif old["talk"] != self.params["talk"]:
            self.reset()
        elif old["temperature"] != self.params["temperature"]:
            self.retune(old["temperature"] / self.params["temperature"])

    @torch.inference_mode()
    def retune(self, ratio):
        """Temperature moved: rescale the scores already held and regrow the futures."""
        self.reply = None
        for k in [k for k in self.root.kids if not k.hidden]:
            self.drop(k)
        for n in [self.base] + self.chain:
            if n.row is not None:
                lp = F.log_softmax(n.row.float() * ratio, -1)
                vals, idx = lp.topk(60)
                n.row, n.cand = lp.to(torch.float16), list(zip(vals.tolist(), idx.tolist()))

    def segments(self, turns):
        """Turns as the model reads them: names and breaks are hidden, what was said is not."""
        if not self.params["talk"]:
            return [(text, False, who) for who, text in turns]
        out = []
        for n, (who, text) in enumerate(turns):
            out.append((("\n\n" if n else "") + self.params["other" if who in (1, 2) else "you"] + ":", True, who))
            out.append((text, False, who))
        return out

    def update(self, turns, speak=False, whole=False):
        """Generator: yields a state after each stage, so the caller can stop early.

        `turns` is plain text, or [(who, text)] where the last one is still being written.
        `whole` asks for every word of the line in the first state, not just the recent ones."""
        turns = [(0, turns)] if isinstance(turns, str) else turns
        turns = [(who, re.sub(r"[\ud800-\udfff]", "\ufffd", text)) for who, text in turns]      # half an emoji would break the tokenizer
        if tuple(turns[:self.cut]) != self.gone:
            self.cut = 0
        size = lambda: sum(len(t) + 12 for _, t in turns[self.cut:])
        if size() > CONTEXT:                       # a very long talk: the model forgets the beginning, half at a time
            self.remember_spelling()
            while len(turns) - self.cut > 2 and size() > CONTEXT // 2:
                self.cut += 1
        self.gone = tuple(turns[:self.cut])
        self.skipped = sum(len(t) for _, t in self.gone)
        turns = turns[self.cut:]
        self.tell_all = whole
        if len(self.free) < 600:
            self.reset()
        committed, pending = self.split(turns[-1][1])
        self.sync(self.segments(turns[:-1] + [(turns[-1][0], committed)]))
        text = "".join(t for _, t in turns)
        r = self.reply
        if r and not (speak and r["before"] == tuple(turns[:-1]) and r["text"].startswith(turns[-1][1].rstrip())):
            self.reply = None                      # a plan for some other moment
        root = self.root
        self.evaluate([root])
        if not pending.strip():
            self.grow_children(root, self.params["branches"], False)
        self.sprout(pending)
        if sum(1 for _ in root.walk()) > 500:      # many rewrites from one spot: clear the misfits
            weights = self.weigh(pending)
            for k in [k for k in root.kids if not k.hidden and weights[k.id][2] is None]:
                self.drop(k)
        yield self.state(text, pending)
        if speak:
            self.plan_reply(tuple(turns[:-1]), turns[-1][1], pending)
            yield self.state(text, pending)

        limit, budget = self.params["depth"], self.params["budget"]
        for _ in range(24):
            weights = self.weigh(pending)
            live = [(k, w, r) for k, w, r in weights.values() if r is not None and w > 1e-12]
            hops = {root.id: 0}
            for k, w, r in sorted(live, key=lambda t: t[0].depth):
                hops[k.id] = 0 if r else hops.get(k.parent.id, 0) + 1
            if len(live) >= budget:
                break
            todo = []
            for k, w, r in live:
                h = hops[k.id]
                if h > limit:
                    continue
                want = 1 + (w > 0.008 and h <= 3) + (w > 0.05) + (w > 0.12) + (w > 0.35) * 2 + (w > 0.7) * (self.params["branches"] // 2)
                if h == limit:
                    want = 1
                if len(k.kids) < want:
                    score = 0.45 * math.log(w) - 0.55 * h
                    todo.append((score, k, want))
            if not todo:
                break
            todo.sort(key=lambda t: -t[0])
            todo = todo[:self.BATCH]
            self.evaluate([k for _, k, _ in todo])
            grew = 0
            for _, k, want in todo:
                before = len(k.kids)
                self.grow_children(k, want, explore=hops[k.id] >= 1)
                grew += len(k.kids) - before
                if len(k.kids) == before:
                    k.cand = []
            yield self.state(text, pending)
            if not grew:
                break

    # --------------------------------------------------------- Qwen's own turn
    def plan_reply(self, before, said, pending):
        """Decide the next few words of Qwen's turn: a walk along real branches of the tree."""
        r = self.reply
        if not said.strip():
            said = ""
        if not r or r["before"] != before or not r["text"].startswith(said) or any(n.gone for n in r["nodes"]):
            start = self.spell(self.root, pending, False, 1)[-1] if said and pending else self.root
            r = self.reply = {"before": before, "start": start, "nodes": [], "text": said, "end": False,
                              "count": len(self.tok.encode(said).ids) if said else 0}
            line, node = [], self.root             # everything read so far, scene included
            while node:
                line.append(node.tok)
                node = node.parent
            line.reverse()
            r["heard"] = {tuple(line[i:i + NO_REPEAT]) for i in range(len(line) - NO_REPEAT + 1)}
        while not r["end"] and r["text"].count(" ", len(said)) < 4:
            node = r["nodes"][-1] if r["nodes"] else r["start"]
            self.evaluate([node])
            kid = self.choose(node, r["count"], r["heard"])
            if kid is None:
                r["end"] = True
            else:
                r["nodes"].append(kid)
                r["text"] += kid.text
                r["count"] += 1
                run, n = [], kid                   # this reply counts as heard, too
                while n and len(run) < NO_REPEAT:
                    run.insert(0, n.tok)
                    n = n.parent
                r["heard"].add(tuple(run))

    def choose(self, node, count, heard):
        """Sample the next token, or None where the turn ends."""
        if count:
            broke = 0.0
            if node.parent.fold and node.text in self.index and self.index[node.text] in self.bases:
                broke = node.parent.fold[self.bases.index(self.index[node.text])]
            sentence = node.text.strip()[-1:] in tuple(".!?\u2026")
            stop = 1 - (1 - broke) * (1 - node.endp)
            if not sentence and stop < 0.25:       # tiny chances add up: don't trail off in mid-sentence by accident
                stop = 0.0
            if self.rng.random() < stop or count >= TURN_HARD or (count >= TURN_SOFT and sentence):
                return None
        lo, hi = self.span(" ") if not count else (0, len(self.words))
        vals, idx = (node.row[lo:hi].float() / SPEAK_COOLER).topk(200)
        prob, idx = torch.softmax(vals, -1).tolist(), idx.tolist()
        if count >= 2:                             # small models love to parrot: no repeated lines, nor openings
            run, n = [], node
            while len(run) < NO_REPEAT - 1:
                run.insert(0, n.tok)
                n = n.parent
            fresh = [(p, i) for p, i in zip(prob, idx) if (*run, self.ids[lo + i]) not in heard]
            if fresh:
                prob, idx = [p / sum(p for p, _ in fresh) for p, _ in fresh], [i for _, i in fresh]
        total = pick = 0.0
        cut = next((n for n in range(len(prob)) if (total := total + prob[n]) >= SPEAK_TOP_P), len(prob) - 1) + 1
        pick = self.rng.random() * sum(prob[:cut])
        for p, i in zip(prob[:cut], idx):
            pick -= p
            if pick <= 0:
                break
        return self.add_child(node, self.words[lo + i], float(node.row[lo + i]))

    @staticmethod
    def seen(node):
        """The nearest thing the page can see: the last drawn token at or before this one."""
        while node.hidden:
            node = node.parent
        return node

    def state(self, text, pending):
        """What the page draws.  Hidden tokens are skipped over: their branches hang off the last drawn word."""
        weights, root = self.weigh(pending), self.root
        # only branches that agree with the typing; the page keeps the others as ghosts
        nodes = [[k.id, self.seen(k.parent).id, k.text, round(k.p, 7), round(math.log2(w), 2), self._opens(k)]
                 for k, w, r in weights.values() if r is not None and w > 1e-12]
        drawn = [c for c in self.chain if not c.hidden]
        recent, whole = (drawn if self.tell_all else drawn[-60:]), self.tell_all
        self.tell_all = False
        mine = {id(c) for c in self.chain}
        side = [[k.id, c.id, k.text, round(k.p, 7), -20, 0]
                for c in ([self.base] + self.chain)[-self.KEEP:-1] if not c.hidden
                for k in c.kids if id(k) not in mine and not k.hidden]
        out = {"text": text, "committed": len(text) - len(pending), "skip": self.skipped,
               "root": self.seen(root).id, "opens": int(root.hidden and self.seen(root) is not self.base),
               "chain": [[c.id, self.seen(c.parent).id, c.text, round(c.p, 6), c.who, self._opens(c)] for c in recent],
               "nodes": nodes, "side": side, "whole": whole}
        if self.reply:
            say = self.reply["text"]               # only whole words: the last one may still grow an ending
            out["say"] = {"text": say if self.reply["end"] else say[:max(0, say.rfind(" "))], "end": self.reply["end"]}
        return out

    def _opens(self, node):
        """Does this token start a new speaker's turn (other than the first)?"""
        return int(node.parent.hidden and self.seen(node.parent) is not self.base)
