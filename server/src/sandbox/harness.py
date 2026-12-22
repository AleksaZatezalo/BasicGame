"""Strategy harness: static validation and per-call execution.

This file is trusted code. In production it runs inside Pyodide, in a sandbox process; the tests and
the command line (`python3 harness.py check examples/*.py`) run it natively. Strategy source is
untrusted: it is validated here, compiled here, and executed only in a fresh namespace with
restricted builtins and proxy modules.

It is one layer of several (see the README): the AST rules below are not a security boundary on
their own.
"""

import ast
import gc as _gc
import json
import random as _random
import re
import string as _string
import time
import types
import warnings

import bisect as _bisect
import collections as _collections
import functools as _functools
import heapq as _heapq
import itertools as _itertools
import math as _math
import statistics as _statistics

LIMITS = {
    "max_call_ms": 10.0,
    "max_mem_bytes": 8192,
    "max_source_bytes": 20480,
    "max_print_lines": 10,  # per call; the server keeps the last 50 overall
    "max_print_chars": 200,
    "max_name": 32,
    "max_spare": 100,  # ids in a `spare` list: what one view can show
}

ALLOWED_IMPORTS = ("math", "statistics", "collections", "itertools", "functools", "heapq", "bisect")
_MODULES = {
    "math": _math,
    "statistics": _statistics,
    "collections": _collections,
    "itertools": _itertools,
    "functools": _functools,
    "heapq": _heapq,
    "bisect": _bisect,
}
# Python-level classes that strategies could mutate for everyone else, or that nobody needs.
_HIDDEN_NAMES = frozenset(
    {
        "ChainMap",
        "UserDict",
        "UserList",
        "UserString",
        "partialmethod",
        "cached_property",
        "singledispatch",
        "singledispatchmethod",
    }
)
_HEAP_TYPE = 1 << 9  # Py_TPFLAGS_HEAPTYPE


def configure(limits_json):
    LIMITS.update(json.loads(limits_json))
    # The interpreter and this module hold about 20,000 long-lived objects. If the collector keeps
    # visiting them, a pass takes up to 20 ms and lands inside a strategy's call at random. Freeze
    # them: later passes only look at what the calls themselves allocate.
    _gc.collect()
    _gc.freeze()


# ---------------------------------------------------------------------------------------------
# What a strategy can import: fresh proxy namespaces, never the real modules.
# ---------------------------------------------------------------------------------------------


def _public_names(mod):
    names = getattr(mod, "__all__", None)
    if names is None:
        names = dir(mod)
    out = []
    for n in names:
        if n.startswith("_") or n in _HIDDEN_NAMES:
            continue
        if isinstance(getattr(mod, n), types.ModuleType):
            continue  # e.g. statistics.sys: a way back to the interpreter
        out.append(n)
    return out


_EXPOSED = {name: frozenset(_public_names(mod)) for name, mod in _MODULES.items()}


def _expose(value):
    # A Python-defined class (Counter, NormalDist) is shared by every strategy in this process, so
    # hand out a private subclass: assigning to it can't change anyone else's Counter.
    if isinstance(value, type) and (value.__flags__ & _HEAP_TYPE) and not issubclass(value, BaseException):
        return types.new_class(value.__name__, (value,))
    return value


def _proxy(name):
    mod = _MODULES[name]
    return types.SimpleNamespace(**{n: _expose(getattr(mod, n)) for n in sorted(_EXPOSED[name])})


def _make_import():
    cache = {}

    def _import(name, globals=None, locals=None, fromlist=(), level=0):
        if level or name not in _MODULES:
            raise ImportError("only these modules can be imported: " + ", ".join(ALLOWED_IMPORTS))
        ns = cache.get(name)
        if ns is None:
            ns = cache[name] = _proxy(name)
        return ns

    return _import


_SAFE_BUILTINS = {
    n: __builtins__[n] if isinstance(__builtins__, dict) else getattr(__builtins__, n)
    for n in (
        "abs all any bin bool callable chr classmethod complex dict divmod enumerate filter float "
        "format frozenset hash hex int isinstance issubclass iter len list map max min next oct ord pow "
        "property range repr reversed round set slice sorted staticmethod str sum tuple zip "
        "Exception ArithmeticError AssertionError AttributeError IndexError KeyError LookupError "
        "NameError NotImplementedError OverflowError RecursionError RuntimeError StopIteration "
        "TypeError ValueError ZeroDivisionError NotImplemented Ellipsis"
    ).split()
}
_BUILD_CLASS = __build_class__


def _make_print(sink):
    def print(*args, sep=" ", end="\n", file=None, flush=False):
        text = (sep if isinstance(sep, str) else " ").join(str(a) for a in args)
        for line in text.splitlines() or [""]:
            if len(sink) >= LIMITS["max_print_lines"]:
                return
            sink.append(line[: LIMITS["max_print_chars"]])

    return print


def _fresh_namespace(prints):
    builtins = dict(_SAFE_BUILTINS)
    builtins["print"] = _make_print(prints)
    builtins["__import__"] = _make_import()
    builtins["__build_class__"] = _BUILD_CLASS
    return {"__builtins__": builtins, "__name__": "strategy"}


class Rec(dict):
    """JSON objects handed to a strategy: `b.x` and `b["x"]` both work."""

    __slots__ = ()

    def __getattr__(self, key):
        try:
            return self[key]
        except KeyError:
            raise AttributeError(f"no field {key!r}; fields are: {', '.join(map(str, self))}") from None


# ---------------------------------------------------------------------------------------------
# Static validation
# ---------------------------------------------------------------------------------------------

_DANGEROUS_NAMES = frozenset(
    "eval exec compile open getattr setattr delattr globals locals vars dir type object super "
    "memoryview breakpoint input help exit quit BaseException KeyboardInterrupt SystemExit "
    "GeneratorExit".split()
)
# Frames, code, generators, coroutines and tracebacks are ways to climb out of the namespace.
_BAD_ATTRS = frozenset(
    (
        "f_back f_builtins f_code f_globals f_lasti f_lineno f_locals f_trace f_trace_lines "
        "f_trace_opcodes f_generator gi_code gi_frame gi_running gi_suspended gi_yieldfrom "
        "cr_await cr_code cr_frame cr_origin cr_running cr_suspended ag_await ag_code ag_frame "
        "ag_running tb_frame tb_lasti tb_lineno tb_next co_code co_consts co_names co_varnames "
        "co_filename mro"
    ).split()
)
_PRIVATE_OK = frozenset({"_asdict", "_replace", "_fields", "_make", "_field_defaults"})  # namedtuple API
_NAME_RE = re.compile(r"^[A-Za-z0-9_.\- ]+$")
_SIMPLE_FIELD = re.compile(r"^(\d*|[A-Za-z][A-Za-z0-9_]*)$")


def _is_dunder(name):
    return name.startswith("__") and name.endswith("__")


def _attr_problem(attr):
    if attr in _PRIVATE_OK:
        return None
    if attr.startswith("_"):
        return f"attribute '{attr}' is not allowed: names starting with an underscore are private"
    if attr in _BAD_ATTRS:
        return f"attribute '{attr}' is not allowed"
    if attr in ("format", "format_map"):
        return 'str.format is only allowed on a string literal such as "{:.1f}".format(x); use an f-string otherwise'
    return None


def _format_problem(fmt, depth=0):
    try:
        parsed = list(_string.Formatter().parse(fmt))
    except ValueError as e:
        return f"bad format string: {e}"
    for _literal, field, spec, _conversion in parsed:
        if field is None:
            continue
        if not _SIMPLE_FIELD.match(field):
            return "format fields may only be empty, a number or a plain name (no '.' or '[')"
        if spec and depth < 3:
            problem = _format_problem(spec, depth + 1)
            if problem:
                return problem
    return None


class _Checker(ast.NodeVisitor):
    def __init__(self, bound):
        self.errors = []
        self.bound = bound

    def err(self, node, message):
        if len(self.errors) < 30:
            self.errors.append(
                {"line": getattr(node, "lineno", 1), "col": getattr(node, "col_offset", 0) + 1, "message": message}
            )

    def _binding(self, node, name):
        if _is_dunder(name):
            self.err(node, f"the name '{name}' is not allowed")

    def visit_Import(self, node):
        for a in node.names:
            if a.name not in _MODULES:
                self.err(node, f"import '{a.name}' is not allowed; you can import: {', '.join(ALLOWED_IMPORTS)}")
            if a.asname:
                self._binding(node, a.asname)

    def visit_ImportFrom(self, node):
        if node.level or node.module not in _MODULES:
            self.err(node, f"import '{node.module or '.'}' is not allowed; you can import: {', '.join(ALLOWED_IMPORTS)}")
            return
        for a in node.names:
            if a.name == "*":
                continue
            if a.name not in _EXPOSED[node.module]:
                self.err(node, f"'{node.module}' has no public name '{a.name}'")
            if a.asname:
                self._binding(node, a.asname)

    def visit_Name(self, node):
        if _is_dunder(node.id):
            self.err(node, f"the name '{node.id}' is not allowed")
        elif isinstance(node.ctx, ast.Load) and node.id in _DANGEROUS_NAMES and node.id not in self.bound:
            self.err(node, f"'{node.id}' is not available in strategies")

    def visit_arg(self, node):
        self._binding(node, node.arg)

    def visit_Global(self, node):
        for n in node.names:
            self._binding(node, n)

    visit_Nonlocal = visit_Global

    def visit_Attribute(self, node):
        problem = _attr_problem(node.attr)
        if problem:
            self.err(node, problem)
        self.generic_visit(node)

    def visit_Call(self, node):
        f = node.func
        if (
            isinstance(f, ast.Attribute)
            and f.attr == "format"
            and isinstance(f.value, ast.Constant)
            and isinstance(f.value.value, str)
        ):
            problem = _format_problem(f.value.value)
            if problem:
                self.err(f, problem)
            for a in node.args:
                self.visit(a)
            for k in node.keywords:
                self.visit(k)
            return
        self.generic_visit(node)

    def visit_ExceptHandler(self, node):
        if node.type is None:
            self.err(node, "a bare 'except:' is not allowed; write 'except Exception:'")
        self.generic_visit(node)

    def visit_MatchClass(self, node):
        for attr in node.kwd_attrs:
            problem = _attr_problem(attr)
            if problem:
                self.err(node, problem)
        self.generic_visit(node)

    def visit_ClassDef(self, node):
        if node.keywords:
            self.err(node, "class keywords (such as metaclass=) are not allowed")
        self.generic_visit(node)

    def _no_async(self, node):
        self.err(node, "async code is not allowed")

    visit_AsyncFunctionDef = visit_AsyncFor = visit_AsyncWith = visit_Await = _no_async


def _bound_names(tree):
    bound = set()
    for n in ast.walk(tree):
        if isinstance(n, ast.Name) and isinstance(n.ctx, (ast.Store, ast.Del)):
            bound.add(n.id)
        elif isinstance(n, ast.arg):
            bound.add(n.arg)
        elif isinstance(n, (ast.FunctionDef, ast.ClassDef)):
            bound.add(n.name)
        elif isinstance(n, ast.ExceptHandler) and n.name:
            bound.add(n.name)
        elif isinstance(n, (ast.Import, ast.ImportFrom)):
            for a in n.names:
                bound.add((a.asname or a.name).split(".")[0])
    return bound


def _check_interface(tree, errors):
    name = None
    tick = None
    for node in tree.body:
        if isinstance(node, ast.Assign) and any(isinstance(t, ast.Name) and t.id == "NAME" for t in node.targets):
            name = node
        elif isinstance(node, ast.FunctionDef) and node.name == "tick":
            tick = node

    def err(node, message):
        errors.append({"line": getattr(node, "lineno", 1), "col": getattr(node, "col_offset", 0) + 1, "message": message})

    value = None
    if name is None:
        err(tree.body[0] if tree.body else ast.Module(body=[], type_ignores=[]), 'define NAME = "Your Strategy"')
    elif not (isinstance(name.value, ast.Constant) and isinstance(name.value.value, str)):
        err(name, "NAME must be a plain string literal")
    else:
        value = name.value.value
        if not (1 <= len(value) <= LIMITS["max_name"]) or not _NAME_RE.match(value) or value != value.strip():
            err(
                name,
                f"NAME must be 1-{LIMITS['max_name']} characters (letters, digits, space, _ - .) "
                "without leading or trailing spaces",
            )
            value = None

    if tick is None:
        err(tree.body[0] if tree.body else ast.Module(body=[], type_ignores=[]), "define a function tick(view, mem, rng)")
    else:
        a = tick.args
        positional = len(a.posonlyargs) + len(a.args)
        required = positional - len(a.defaults)
        required_kwonly = any(d is None for d in a.kw_defaults)
        if required > 3 or (positional < 3 and a.vararg is None) or required_kwonly:
            err(tick, "tick must accept three arguments: tick(view, mem, rng)")
    return value


def _validate(source):
    """Returns (result, code). `code` is a compiled module, or None when there are errors."""
    errors = []
    if not isinstance(source, str):
        return {"ok": False, "name": None, "errors": [{"line": 1, "col": 1, "message": "source must be text"}]}, None
    if len(source.encode("utf-8", "replace")) > LIMITS["max_source_bytes"]:
        return {
            "ok": False,
            "name": None,
            "errors": [{"line": 1, "col": 1, "message": f"source is larger than {LIMITS['max_source_bytes']} bytes"}],
        }, None
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            tree = ast.parse(source, filename="<strategy>")
    except SyntaxError as e:
        return {
            "ok": False,
            "name": None,
            "errors": [{"line": e.lineno or 1, "col": e.offset or 1, "message": f"syntax error: {e.msg}"}],
        }, None
    except (ValueError, RecursionError, MemoryError) as e:
        return {
            "ok": False,
            "name": None,
            "errors": [{"line": 1, "col": 1, "message": f"source can't be parsed ({type(e).__name__}): too deeply nested?"}],
        }, None

    try:
        checker = _Checker(_bound_names(tree))
        checker.visit(tree)
        errors.extend(checker.errors)
        name = _check_interface(tree, errors)
    except RecursionError:
        return {
            "ok": False,
            "name": None,
            "errors": [{"line": 1, "col": 1, "message": "source is too deeply nested"}],
        }, None

    code = None
    if not errors:
        try:
            with warnings.catch_warnings():
                warnings.simplefilter("ignore")
                code = compile(tree, "<strategy>", "exec", dont_inherit=True)
        except (SyntaxError, ValueError, RecursionError, MemoryError) as e:
            errors.append(
                {"line": getattr(e, "lineno", None) or 1, "col": getattr(e, "offset", None) or 1, "message": f"syntax error: {getattr(e, 'msg', None) or e}"}
            )
    errors.sort(key=lambda e: (e["line"], e["col"]))
    ok = not errors
    return {"ok": ok, "name": name if ok else None, "errors": errors}, code if ok else None


# ---------------------------------------------------------------------------------------------
# Running a strategy
# ---------------------------------------------------------------------------------------------

_CODE = {}
_CODE_MAX = 512


def load(key, source):
    """Validate and compile `source`, keeping it under `key`. Returns JSON {ok, name, errors}."""
    result, code = _validate(source)
    if code is not None:
        _CODE.pop(key, None)
        _CODE[key] = code
        while len(_CODE) > _CODE_MAX:
            del _CODE[next(iter(_CODE))]
    return json.dumps(result)


def forget(key):
    _CODE.pop(key, None)


def _type_name(value):
    return type(value).__name__


def _normalize_spare(value):
    if isinstance(value, (set, frozenset)):
        value = sorted(value, key=str)  # a set has no order, and the result must not depend on hashing
    elif not isinstance(value, (list, tuple)):
        raise ValueError(f"spare must be a list of owner ids, not {_type_name(value)}")
    if len(value) > LIMITS["max_spare"]:
        raise ValueError(f"spare may list at most {LIMITS['max_spare']} ids, not {len(value)}")
    for item in value:
        if not isinstance(item, str):
            raise ValueError(f"spare must hold owner ids (strings), not {item!r}")
    return list(value)


def _normalize_action(result):
    if result is None:
        return None
    if not isinstance(result, dict):
        raise TypeError(f"tick must return a dict or None, not {_type_name(result)}")
    out = {}
    for key, value in result.items():
        if key not in ("move", "split", "eject", "spare"):
            raise ValueError(f"unknown action key {key!r}: use move, split, eject or spare")
        if value is None:
            continue
        if key == "spare":
            out[key] = _normalize_spare(value)
            continue
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not _math.isfinite(value):
            raise ValueError(f"{key} must be a finite angle in radians, not {value!r}")
        out[key] = float(value)
    return out


def _fail(kind, message, prints, line=None):
    if line:
        message = f"{message} (line {line})"
    return json.dumps({"ok": False, "kind": kind, "error": message[:300], "prints": prints})


def _strategy_line(tb):
    line = None
    while tb is not None:
        if tb.tb_frame.f_code.co_filename == "<strategy>":
            line = tb.tb_lineno
        tb = tb.tb_next
    return line


def decode(text):
    """Turn call()'s reply into a dict (with `mem` parsed). The sandbox host passes `mem` on as text."""
    meta, _, mem = text.partition("\n")
    out = json.loads(meta)
    if out.get("ok"):
        out["mem"] = json.loads(mem)
    return out


def call(key, view_json, mem_json, seed):
    """Run one `tick`. Replies with one line of JSON, and on success a second line holding `mem`:
    {"ok": true, "ms", "action", "prints"} \\n <mem as JSON>
    {"ok": false, "kind", "error", "prints"}
    """
    code = _CODE.get(key)
    if code is None:
        return '{"ok":false,"unknown":true}'
    prints = []
    try:
        view = json.loads(view_json, object_hook=Rec)
        mem = json.loads(mem_json)
        namespace = _fresh_namespace(prints)
        rng = _random.Random(seed)
        started = time.perf_counter()
        exec(code, namespace)
        tick = namespace.get("tick")
        if not callable(tick):
            raise TypeError("tick is not a function")
        result = tick(view, mem, rng)
        action = _normalize_action(result)
        ms = (time.perf_counter() - started) * 1000
        if ms > LIMITS["max_call_ms"]:
            return _fail("timeout", f"call took {ms:.1f} ms (limit {LIMITS['max_call_ms']:g} ms)", prints)
        try:
            mem_out = json.dumps(mem, separators=(",", ":"), allow_nan=False)
        except (TypeError, ValueError, RecursionError) as e:
            return _fail("mem", f"mem must hold only JSON values (dict, list, str, number, bool, None): {e}", prints)
        if len(mem_out.encode("utf-8")) > LIMITS["max_mem_bytes"]:
            return _fail("mem", f"mem is larger than {LIMITS['max_mem_bytes']} bytes", prints)
        return '{"ok":true,"ms":%s,"action":%s,"prints":%s}\n%s' % (
            round(ms, 3),
            json.dumps(action),
            json.dumps(prints),
            mem_out,
        )
    except KeyboardInterrupt:
        return _fail("timeout", "call was interrupted: it ran longer than the limit", prints)
    except Exception as e:
        kind = "action" if isinstance(e, (TypeError, ValueError)) and "tick must return" in str(e) else "error"
        return _fail(kind, f"{_type_name(e)}: {e}", prints, _strategy_line(e.__traceback__))


# ---------------------------------------------------------------------------------------------
# Dry run: the views a strategy is tried on before it can be uploaded or spawned
# ---------------------------------------------------------------------------------------------


def scenarios():
    """JSON list of {name, view}. `mem` is carried from one scenario to the next."""
    state = [20240601]

    def rand():
        state[0] = (state[0] * 1664525 + 1013904223) % 4294967296
        return state[0] / 4294967296

    world = {"width": 3000, "height": 3000}
    me_id = "a1b2c3d"

    def me(x, y, mass, cells=None):
        return {
            "id": me_id,
            "x": x,
            "y": y,
            "mass": mass,
            "cells": cells or [{"id": 1, "x": x, "y": y, "mass": mass, "vx": 0.0, "vy": 0.0}],
        }

    def blob(owner, x, y, mass, vx=0.0, vy=0.0):
        return {"owner": owner, "x": x, "y": y, "mass": mass, "vx": vx, "vy": vy}

    def view(t, me_, blobs=(), food=(), events=()):
        return {"t": t, "world": world, "me": me_, "blobs": list(blobs), "food": list(food), "events": list(events)}

    out = [("an empty arena", view(0.0, me(1500.0, 1500.0, 100.0)))]

    out.append(
        (
            "food and nothing else",
            view(
                4.8,
                me(1500.0, 1500.0, 104.0),
                food=[{"x": 1500.0 + 40 * i, "y": 1500.0 - 25 * i, "mass": 1} for i in range(1, 9)],
            ),
        )
    )

    two = [
        {"id": 1, "x": 1500.0, "y": 1500.0, "mass": 150.0, "vx": 20.0, "vy": 0.0},
        {"id": 2, "x": 1560.0, "y": 1500.0, "mass": 150.0, "vx": 20.0, "vy": 0.0},
    ]
    out.append(
        (
            "a crowded neighbourhood with events",
            view(
                61.4,
                me(1530.0, 1500.0, 300.0, two),
                blobs=[
                    blob("c0ffee1", 1600.0, 1520.0, 60.0, 5.0, 0.0),
                    blob("c0ffee2", 1450.0, 1620.0, 100.0),
                    blob("c0ffee1", 1620.0, 1540.0, 55.0, 5.0, 0.0),
                    blob("c0ffee3", 1300.0, 1400.0, 400.0, -30.0, 12.0),
                ],
                food=[{"x": 1480.0, "y": 1470.0, "mass": 1}, {"x": 1700.0, "y": 1450.0, "mass": 10}],
                events=[
                    {"type": "eject", "owner": "c0ffee2", "x": 1450.0, "y": 1620.0, "angle": 1.2},
                    {"type": "split", "owner": "c0ffee3", "x": 1300.0, "y": 1400.0, "angle": 3.0},
                    {"type": "absorbed", "owner": me_id, "by": "c0ffee2", "x": 1450.0, "y": 1620.0, "mass": 24},
                    {"type": "absorbed", "owner": "c0ffee2", "by": me_id, "x": 1500.0, "y": 1500.0, "mass": 24},
                    {"type": "eaten", "owner": "c0ffee9", "by": "c0ffee3", "x": 1290.0, "y": 1410.0},
                ],
            ),
        )
    )

    out.append(
        (
            "a corner of the arena",
            view(
                12.0,
                me(40.0, 40.0, 80.0),
                blobs=[blob("c0ffee4", 120.0, 90.0, 200.0, -10.0, -5.0)],
                food=[{"x": 60.0, "y": 70.0, "mass": 1}],
            ),
        )
    )

    out.append(
        (
            "being tiny among giants",
            view(
                300.0,
                me(2950.0, 2950.0, 20.0),
                blobs=[blob("c0ffee5", 2800.0, 2900.0, 900.0), blob("c0ffee6", 2900.0, 2700.0, 25.0, 3.0, -2.0)],
            ),
        )
    )

    many = [blob(f"d{n:06d}", 1500.0 + (rand() - 0.5) * 800, 1500.0 + (rand() - 0.5) * 800, 20.0 + rand() * 400, (rand() - 0.5) * 60, (rand() - 0.5) * 60) for n in range(100)]
    many.sort(key=lambda b: (b["x"] - 1500.0) ** 2 + (b["y"] - 1500.0) ** 2)
    pellets = [{"x": 1500.0 + (rand() - 0.5) * 800, "y": 1500.0 + (rand() - 0.5) * 800, "mass": 1} for _ in range(60)]
    pellets.sort(key=lambda f: (f["x"] - 1500.0) ** 2 + (f["y"] - 1500.0) ** 2)
    out.append(("a packed view: 100 blobs and 60 pellets", view(99.0, me(1500.0, 1500.0, 250.0), many, pellets)))

    return json.dumps([{"name": n, "view": v} for n, v in out])


# ---------------------------------------------------------------------------------------------
# Command line: python3 harness.py check examples/*.py
# ---------------------------------------------------------------------------------------------


def _cli(paths):
    import signal
    import sys

    def on_alarm(signum, frame):
        raise KeyboardInterrupt

    signal.signal(signal.SIGALRM, on_alarm)
    failed = 0
    for path in paths:
        with open(path, encoding="utf-8") as f:
            source = f.read()
        loaded = json.loads(load(path, source))
        if not loaded["ok"]:
            failed += 1
            for e in loaded["errors"]:
                print(f"FAIL {path}:{e['line']}:{e['col']}: {e['message']}")
            continue
        mem = "{}"
        worst = 0.0
        last_action = None
        problem = None
        prints = []
        for n, sc in enumerate(json.loads(scenarios())):
            signal.setitimer(signal.ITIMER_REAL, 0.5)
            try:
                res = decode(call(path, json.dumps(sc["view"]), mem, 1000 + n))
            finally:
                signal.setitimer(signal.ITIMER_REAL, 0)
            prints += res.get("prints", [])
            if not res["ok"]:
                problem = f"{sc['name']}: {res['error']}"
                break
            mem = json.dumps(res["mem"])
            worst = max(worst, res["ms"])
            last_action = res["action"]
        if problem:
            failed += 1
            print(f"FAIL {path}: {problem}")
        else:
            print(f"ok   {path}  NAME={loaded['name']!r}  slowest call {worst:.2f} ms  last action {last_action}")
        for line in prints[:5]:
            print(f"     print: {line}")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    import sys

    if len(sys.argv) < 3 or sys.argv[1] != "check":
        print("usage: python3 harness.py check strategy.py [more.py ...]")
        sys.exit(2)
    _cli(sys.argv[2:])
