// Strategy sources used to test the sandbox: what must be rejected at upload, what passes upload
// but must fail when run, and what must work. Shared by the sandbox tests and by quick native runs.

const indent = (text) =>
  text
    .split("\n")
    .map((l) => "    " + l)
    .join("\n");

// A valid strategy around `body` (inside tick) and `top` (module level).
const strat = (body = "pass", top = "") =>
  `${top}${top ? "\n" : ""}NAME = "t"\n\ndef tick(view, mem, rng):\n${indent(body)}\n    return {"move": 0.0}\n`;

const reject = (name, source, match) => ({ name, source, expect: "reject", match });
const fault = (name, source, match) => ({ name, source, expect: "fault", match });
const ok = (name, source, check = {}) => ({ name, source, expect: "ok", ...check });

export const rejected = [
  reject("imports os", strat("pass", "import os"), "import 'os' is not allowed"),
  reject("from os import", strat("pass", "from os import system"), "import 'os' is not allowed"),
  reject("imports sys", strat("pass", "import sys"), "import 'sys' is not allowed"),
  reject("imports js", strat("pass", "import js"), "import 'js' is not allowed"),
  reject("imports pyodide", strat("pass", "from pyodide.ffi import to_js"), "import 'pyodide.ffi' is not allowed"),
  reject("imports importlib", strat("pass", "import importlib"), "import 'importlib' is not allowed"),
  reject("imports random", strat("pass", "import random"), "import 'random' is not allowed"),
  reject("imports time", strat("pass", "import time"), "import 'time' is not allowed"),
  reject("imports inside a function", strat("import os"), "import 'os' is not allowed"),
  reject("__import__", strat('__import__("os")'), "the name '__import__' is not allowed"),
  reject("__class__ on a tuple", strat("x = ().__class__"), "attribute '__class__' is not allowed"),
  reject("__class__ chain", strat("x = view.__class__.__mro__"), "__class__"),
  reject("__globals__", strat("x = tick.__globals__"), "__globals__"),
  reject("__self__", strat('x = "".join.__self__'), "__self__"),
  reject("dunder inside an f-string", strat('x = f"{view.__class__}"'), "__class__"),
  reject("super().__init__", strat("x = 1", "class A:\n    def f(self):\n        return super().__init__()"), "__init__"),
  reject("fullwidth underscores are normalised", strat("x = ()._＿class＿＿"), "__class__"),
  reject("fullwidth underscores can't start an identifier", strat("x = ().＿＿class＿＿"), "syntax error"),
  reject("fullwidth eval is normalised", strat('ｅｖａｌ("1")'), "'eval' is not available"),
  reject("getattr", strat('getattr(view, "me")'), "'getattr' is not available"),
  reject("setattr", strat('setattr(view, "me", 1)'), "'setattr' is not available"),
  reject("eval", strat('eval("1")'), "'eval' is not available"),
  reject("exec", strat('exec("pass")'), "'exec' is not available"),
  reject("compile", strat('compile("1", "x", "eval")'), "'compile' is not available"),
  reject("open", strat('open("/etc/passwd")'), "'open' is not available"),
  reject("type", strat("x = type(view)"), "'type' is not available"),
  reject("object", strat("x = object()"), "'object' is not available"),
  reject("globals", strat("x = globals()"), "'globals' is not available"),
  reject("locals", strat("x = locals()"), "'locals' is not available"),
  reject("vars", strat("x = vars(view)"), "'vars' is not available"),
  reject("dir", strat("x = dir(view)"), "'dir' is not available"),
  reject("super", strat("x = super()"), "'super' is not available"),
  reject("input", strat("x = input()"), "'input' is not available"),
  reject("breakpoint", strat("breakpoint()"), "'breakpoint' is not available"),
  reject("BaseException", strat("x = BaseException"), "'BaseException' is not available"),
  reject("KeyboardInterrupt", strat("x = KeyboardInterrupt"), "'KeyboardInterrupt' is not available"),
  reject("format string walking attributes", strat('x = "{0.__class__}".format(view)'), "format fields may only be"),
  reject("format string indexing", strat('x = "{0[a]}".format(view)'), "format fields may only be"),
  reject("format on a variable", strat('s = "{0.__class__}"\nx = s.format(view)'), "str.format is only allowed"),
  reject("format_map", strat('x = "{a}".format_map({"a": 1})'), "str.format is only allowed"),
  reject("generator frames", strat("g = (i for i in [1])\nx = g.gi_frame"), "attribute 'gi_frame' is not allowed"),
  reject("frame globals", strat("x = view.me.f_globals"), "attribute 'f_globals' is not allowed"),
  reject("traceback frames", strat("x = view.tb_frame"), "attribute 'tb_frame' is not allowed"),
  reject("mro", strat("x = view.mro()"), "attribute 'mro' is not allowed"),
  reject("private module attributes", strat("x = collections._sys", "import collections"), "underscore"),
  reject("bare except", strat("try:\n    pass\nexcept:\n    pass"), "bare 'except:'"),
  reject("async def", strat("pass", "async def helper():\n    pass"), "async"),
  reject("metaclass", strat("pass", "class A(metaclass=B):\n    pass"), "class keywords"),
  reject(
    "match class pattern with a dunder",
    strat("match view:\n    case Foo(__class__=c):\n        pass", "class Foo:\n    pass"),
    "__class__",
  ),
  reject("renaming an import to a dunder", strat("pass", "import math as __builtins__"), "not allowed"),
  reject("global of a dunder", strat("global __builtins__"), "not allowed"),
  reject("del of a dunder", strat("del __builtins__"), "not allowed"),
  reject("dunder parameter", strat("f = lambda __x__: 1"), "not allowed"),
  reject("unknown name in a from-import", strat("pass", "from math import nosuch"), "no public name 'nosuch'"),
  reject("hidden class", strat("pass", "from collections import ChainMap"), "no public name 'ChainMap'"),
  reject("private from-import", strat("pass", "from math import _private"), "no public name '_private'"),
  reject("missing NAME", "def tick(view, mem, rng):\n    return None\n", "define NAME"),
  reject("NAME not a literal", 'NAME = "a" + "b"\ndef tick(view, mem, rng):\n    return None\n', "plain string literal"),
  reject("NAME too long", `NAME = "${"a".repeat(33)}"\ndef tick(view, mem, rng):\n    return None\n`, "NAME must be 1-32"),
  reject("NAME with symbols", 'NAME = "bad<name>"\ndef tick(view, mem, rng):\n    return None\n', "NAME must be 1-32"),
  reject("NAME with a leading space", 'NAME = " x"\ndef tick(view, mem, rng):\n    return None\n', "NAME must be 1-32"),
  reject("NAME empty", 'NAME = ""\ndef tick(view, mem, rng):\n    return None\n', "NAME must be 1-32"),
  reject("missing tick", 'NAME = "t"\n', "define a function tick"),
  reject("tick with one parameter", 'NAME = "t"\ndef tick(view):\n    return None\n', "three arguments"),
  reject("tick with four required parameters", 'NAME = "t"\ndef tick(a, b, c, d):\n    return None\n', "three arguments"),
  reject("syntax error", 'NAME = "t"\ndef tick(view, mem, rng)\n    return None\n', "syntax error"),
  reject("return outside a function", 'NAME = "t"\nreturn 1\ndef tick(view, mem, rng):\n    return None\n', "syntax error"),
  reject("too large", `# ${"x".repeat(21000)}\n${strat()}`, "larger than"),
  reject("null byte", strat("x = 1") + "\0", "."),
  reject("absurd nesting", strat(`x = ${"(".repeat(400)}1${")".repeat(400)}`), "."),
];

export const faulting = [
  fault("a module's own imports are not reachable", strat("x = statistics.sys", "import statistics"), "AttributeError"),
  fault("division by zero reports the line", strat("y = 1\nz = y / 0"), "ZeroDivisionError.*line 5"),
  fault("raising", strat('raise Exception("boom")'), "Exception: boom"),
  fault("undefined name", strat("x = nothing_here"), "NameError"),
  fault("missing view field lists the fields", strat("x = view.me.nosuch"), "no field 'nosuch'"),
  fault("unknown module attribute", strat("x = math.nosuch", "import math"), "AttributeError"),
  fault("infinite recursion", strat("def f():\n    return f()\nf()"), "RecursionError"),
  fault("a runaway loop", strat("i = 0\nwhile True:\n    i += 1"), "timeout|interrupted|limit"),
  fault("a slow loop", strat("i = 0\nwhile i < 3000000:\n    i += 1"), "timeout|interrupted|limit|took"),
  fault("returning a non-dict", 'NAME = "t"\ndef tick(view, mem, rng):\n    return 5\n', "tick must return a dict or None"),
  fault("returning an unknown key", 'NAME = "t"\ndef tick(view, mem, rng):\n    return {"mvoe": 1.0}\n', "unknown action key"),
  fault("returning nan", 'NAME = "t"\ndef tick(view, mem, rng):\n    return {"move": float("nan")}\n', "finite angle"),
  fault("returning a bool", 'NAME = "t"\ndef tick(view, mem, rng):\n    return {"move": True}\n', "finite angle"),
  fault("returning a string angle", 'NAME = "t"\ndef tick(view, mem, rng):\n    return {"move": "1.0"}\n', "finite angle"),
  fault("spare that is not a list", 'NAME = "t"\ndef tick(view, mem, rng):\n    return {"spare": "abc"}\n', "spare must be a list of owner ids, not str"),
  fault("spare with ids that are not strings", 'NAME = "t"\ndef tick(view, mem, rng):\n    return {"spare": ["a1", 7]}\n', "spare must hold owner ids \\(strings\\), not 7"),
  fault("spare with more ids than a view can show", 'NAME = "t"\ndef tick(view, mem, rng):\n    return {"spare": [str(i) for i in range(101)]}\n', "spare may list at most 100 ids, not 101"),
  fault("mem over 8 KB", strat('mem["big"] = "x" * 9000'), "mem is larger than 8192 bytes"),
  fault("mem that isn't JSON", strat('mem["s"] = {1, 2}'), "mem must hold only JSON values"),
  fault("mem with nan", strat('mem["n"] = float("nan")'), "mem must hold only JSON values"),
];

export const working = [
  ok(
    "a class with dunder methods",
    strat(
      "a = P(3, 4)\nb = P(1, 2)\nmem['lt'] = a < b\nmem['norm'] = a.norm()",
      "class P:\n    def __init__(self, x, y):\n        self.x = x\n        self.y = y\n    def __lt__(self, other):\n        return self.x < other.x\n    def norm(self):\n        return (self.x ** 2 + self.y ** 2) ** 0.5",
    ),
    { mem: { lt: false, norm: 5 } },
  ),
  ok("f-string with a format spec", strat('mem["s"] = f"{view.t:.1f}|{3.14159:.2f}"'), { mem: { s: "0.0|3.14" } }),
  ok("format on a literal", strat('mem["s"] = "{:.2f} {} {name}".format(1.5, 2, name="n")'), { mem: { s: "1.50 2 n" } }),
  ok(
    "namedtuple",
    strat('p = P(1, 2)._replace(x=3)\nmem["p"] = [p.x, p.y]\nmem["f"] = list(P._fields)', "from collections import namedtuple\nP = namedtuple('P', 'x y')"),
    { mem: { p: [3, 2], f: ["x", "y"] } },
  ),
  ok(
    "collections",
    strat(
      'c = Counter("abracadabra")\nd = deque([1, 2, 3], maxlen=2)\ndd = defaultdict(list)\ndd["a"].append(1)\nmem["c"] = c.most_common(1)\nmem["d"] = list(d)\nmem["dd"] = dict(dd)',
      "from collections import Counter, deque, defaultdict",
    ),
    { mem: { c: [["a", 5]], d: [2, 3], dd: { a: [1] } } },
  ),
  ok(
    "heapq, bisect, itertools, functools, statistics, math",
    strat(
      'h = []\nheapq.heappush(h, 3)\nheapq.heappush(h, 1)\nmem["h"] = heapq.heappop(h)\nmem["b"] = bisect.bisect([1, 3, 5], 4)\nmem["i"] = list(itertools.islice(itertools.count(5), 3))\nmem["f"] = functools.reduce(lambda a, b: a * b, [1, 2, 3, 4])\nmem["s"] = statistics.mean([1, 2, 3, 4])\nmem["m"] = round(math.hypot(3, 4), 6)',
      "import heapq, bisect, itertools, functools, statistics, math",
    ),
    { mem: { h: 1, b: 2, i: [5, 6, 7], f: 24, s: 2.5, m: 5 } },
  ),
  ok(
    "lru_cache",
    strat('mem["f"] = fib(20)', "from functools import lru_cache\n@lru_cache(maxsize=None)\ndef fib(n):\n    return n if n < 2 else fib(n - 1) + fib(n - 2)"),
    { mem: { f: 6765 } },
  ),
  ok(
    "the seeded rng",
    strat('r = rng.random()\nmem["ok"] = 0 <= r < 1 and 0 < rng.betavariate(2, 3) < 1\nmem["c"] = rng.choice([7])\nxs = [1, 2, 3]\nrng.shuffle(xs)\nmem["n"] = len(xs) + len(rng.sample(xs, 2))'),
    { mem: { ok: true, c: 7, n: 5 } },
  ),
  ok("print is captured", strat('print("hello", 1)\nprint("a\\nb")'), { prints: ["hello 1", "a", "b"] }),
  ok(
    "try/except Exception",
    strat('try:\n    1 / 0\nexcept (ZeroDivisionError, KeyError) as e:\n    mem["e"] = "caught"\ntry:\n    {}["x"]\nexcept Exception:\n    mem["k"] = 1'),
    { mem: { e: "caught", k: 1 } },
  ),
  ok(
    "builtins, comprehensions, closures and match",
    strat(
      'xs = sorted([3, 1, 2], key=lambda v: -v)\nmem["a"] = xs\nmem["b"] = [i * i for i in range(4) if i % 2 == 0]\nmem["c"] = sum(i for i in range(5))\nmem["d"] = max([], default=None)\nmem["e"] = [divmod(7, 2), pow(2, 10), abs(-3), any([0, 1]), all([1, 1])]\nmem["f"] = list(zip("ab", reversed([1, 2])))\nmatch len(xs):\n    case 3:\n        mem["m"] = "three"\n    case _:\n        mem["m"] = "other"',
    ),
    { mem: { a: [3, 2, 1], b: [0, 4], c: 10, d: null, e: [[3, 1], 1024, 3, true, true], f: [["a", 2], ["b", 1]], m: "three" } },
  ),
  ok(
    "reads the view like objects and dicts",
    strat('mem["w"] = [view.world.width, view["world"]["height"], view.me.cells[0].mass, len(view.blobs), view.events[0]["type"] if view.events else None]'),
    { mem: { w: [3000, 3000, 100, 0, null] } },
  ),
  ok("returning None keeps the last move", 'NAME = "t"\ndef tick(view, mem, rng):\n    return None\n', { action: null }),
  ok("returns only the actions it names", 'NAME = "t"\ndef tick(view, mem, rng):\n    return {"split": 1, "eject": 2.5}\n', { action: { split: 1, eject: 2.5 } }),
  ok(
    "spare takes a list of owner ids",
    'NAME = "t"\ndef tick(view, mem, rng):\n    return {"spare": ["b", "a"], "move": 1}\n',
    { action: { spare: ["b", "a"], move: 1 } },
  ),
  ok("spare from a tuple", 'NAME = "t"\ndef tick(view, mem, rng):\n    return {"spare": ("x", "y")}\n', { action: { spare: ["x", "y"] } }),
  ok("spare from a set is sorted, so it never depends on hashing", 'NAME = "t"\ndef tick(view, mem, rng):\n    return {"spare": {"q", "b", "m"}}\n', { action: { spare: ["b", "m", "q"] } }),
  ok("an empty or None spare", 'NAME = "t"\ndef tick(view, mem, rng):\n    return {"spare": [], "eject": 1}\n', { action: { spare: [], eject: 1 } }),
  ok("a None spare is the same as none", 'NAME = "t"\ndef tick(view, mem, rng):\n    return {"spare": None, "eject": 1}\n', { action: { eject: 1 } }),
  ok("a None move is the same as no move", 'NAME = "t"\ndef tick(view, mem, rng):\n    return {"move": None, "eject": 0}\n', { action: { eject: 0 } }),
];

// Two strategies in one process: the first tries to damage things the second uses.
export const poisoner = `import math
import collections
import statistics

NAME = "poisoner"

def tick(view, mem, rng):
    math.sqrt = None
    math.pi = 3
    collections.Counter.most_common = None
    statistics.NormalDist.cdf = None
    statistics.mean = None
    return {"move": 0.0}
`;

export const victim = `import math
from collections import Counter
import statistics

NAME = "victim"

def tick(view, mem, rng):
    mem["sqrt"] = math.sqrt(16)
    mem["pi"] = round(math.pi, 3)
    mem["common"] = Counter("aab").most_common(1)
    mem["cdf"] = round(statistics.NormalDist().cdf(0), 3)
    mem["mean"] = statistics.mean([1, 3])
    return {"move": 0.0}
`;

export const victimMem = { sqrt: 4, pi: 3.142, common: [["a", 2]], cdf: 0.5, mean: 2 };
