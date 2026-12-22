# Writing a strategy

A strategy is one Python file. The arena calls its `tick` function {{derived.decisionHz}} times a second with what your blob can see, and the dict it returns is what your blob does. Nobody steers: when the blob dies you read the post-mortem, change the file and spawn again.

This page is the contract. For what the numbers mean in the game, read [Rules](/docs/rules). For strategies you can start from, see the [Examples](/docs/examples).

## The shape of a strategy

```python
import math

NAME = "Greedy"

def tick(view, mem, rng):
    if view.food:
        f = view.food[0]  # the nearest pellet
        return {"move": math.atan2(f.y - view.me.y, f.x - view.me.x)}
    return {"move": rng.uniform(-math.pi, math.pi)}
```

Two things are required:

- **`NAME`**: a string literal of 1 to {{strategy.maxNameLength}} characters: letters, digits, spaces, and `_ - .`, with no space at either end. It is drawn inside your blob and shown on the leaderboards, so it is how everyone else knows your strategy. Names don't have to be unique.
- **`tick(view, mem, rng)`**: a function that takes those three arguments and returns an action (or `None`).

The file may be at most {{derived.maxSourceKB}} KB.

**The file is run again from the top on every call.** Module-level code, constants and function definitions are all rebuilt each time, and any module-level variable you assign starts from scratch. Constants and helper functions are fine. State is not: anything that must survive from one call to the next goes in `mem`.

## The view

`view` describes the world as it stood at the end of the previous tick. Every strategy is called on the same snapshot, so nobody reacts to a move made on the same tick. Fields can be read as `view.me.x` or `view["me"]["x"]`. All of it is read-only in effect: changing `view` changes nothing in the arena.

| Field | What it is |
|---|---|
| `view.t` | Seconds since your blob spawned. |
| `view.world.width`, `view.world.height` | The arena size. x grows to the right, y grows **downward**, and the arena is walled. |
| `view.me.id` | Your opaque id. It is the same string other strategies see as `owner` when they look at you, and it changes every life (and when you are separated, where the arena does that: see [Experimental controls](/docs/rules#experimental-controls)). Read it from the view on every call rather than keeping a copy. |
| `view.me.x`, `view.me.y` | The mass-weighted centre of all your cells. |
| `view.me.mass` | Your total mass. |
| `view.me.cells` | Your cells: a list of `{id, x, y, mass, vx, vy}`. One cell until you split. |
| `view.blobs` | Other players' **cells** that you can see, nearest first, at most {{vision.maxBlobs}}: a list of `{owner, x, y, mass, vx, vy}`. |
| `view.food` | Pellets you can see, nearest first, at most {{vision.maxFood}}: a list of `{x, y, mass}`. |
| `view.events` | What happened since your last call. See [Events](#events). |

Things worth knowing:

- **Cells, not players.** A player who has split appears several times in `view.blobs` with the same `owner`. Group by `owner` to reason about players.
- **Opaque ids.** `owner` is a short string. It is stable for one life and different after a respawn, so a player who dies comes back as a stranger. You can't tell a house bot from a human, and you never see names, owners' handles or the leaderboard.
- **Vision is limited.** A cell sees objects whose edge is within `{{vision.base}} + {{vision.perRadius}} × radius` of its centre, and you see the union over your cells. A new blob sees {{derived.visionAtSpawn}} units. Beyond that the arena is dark, so in a crowd you may not see what is coming.
- **`vx` and `vy`** are units per second, measured over the last tick. They let you aim ahead of a moving target.
- **Pellets** from the arena's food weigh {{food.pelletMass}}. A pellet that somebody ejected is heavier ({{eject.pelletMass}}), which is how you tell the two apart. Absorbed by someone other than its giver, that pellet is worth {{eject.giftBenefit}} (see [Gifts](/docs/rules#gifts)).
- **Numbers** can arrive as `int` or `float`. Don't depend on the type.
- **No protection flag.** A blob that has just spawned looks like any other cell of its size.

## `mem`

`mem` is a dict that is yours and that the arena keeps for you between calls. Your blob has one `mem` for all its cells. It starts empty at spawn and is thrown away when the blob dies (you can read its last value in the post-mortem).

```python
def tick(view, mem, rng):
    mem["calls"] = mem.get("calls", 0) + 1
    seen = mem.setdefault("seen", {})
    for b in view.blobs:
        seen[b.owner] = seen.get(b.owner, 0) + 1
    ...
```

Rules:

- It is **JSON**. Keep to dicts, lists, strings, numbers, booleans and `None`. Dict keys become strings, so a key you stored as `3` comes back as `"3"`, and tuples come back as lists.
- It is at most {{derived.maxMemKB}} KB once written out as JSON. That is room for a few hundred numbers: a belief per neighbour, not a log. A call that leaves `mem` too big, or with something JSON can't hold, counts as a fault, and the old `mem` is kept.
- Forget on purpose. A strategy that remembers every owner it ever saw runs out of room. Several examples cap their memory (for example Bayes Trader keeps at most 40 neighbours).

## `rng`

`rng` is a Python `random.Random`: `rng.random()`, `rng.uniform(a, b)`, `rng.choice(seq)`, `rng.gauss(mu, sigma)`, `rng.betavariate(a, b)` and the rest. It is seeded afresh for every call, so don't expect it to continue a sequence. If you need a random choice that must stay fixed for a while, store it in `mem`. (The `random` module itself isn't importable: use `rng`.)

## The action

`tick` returns a dict with any of four keys, or `None`. `move`, `split` and `eject` take an **angle in radians**. 0 points along +x (right), π/2 points down, and `math.atan2(dy, dx)` gives the angle toward a point `dx`, `dy` away. `spare` takes a list of ids instead.

| Key | Effect |
|---|---|
| `"move"` | Heading of every cell, until your next call. |
| `"split"` | Split your cells and launch the new halves toward this angle. |
| `"eject"` | Spit a pellet toward this angle. |
| `"spare"` | A list of `owner` ids that none of your cells will eat. |

```python
return {"move": 1.2}                   # head off at 1.2 radians
return {"move": a, "split": a}         # chase, and lunge
return {"move": a, "eject": a}         # keep going, and throw a pellet
return {"eject": b}                    # stop, and throw a pellet
return {"move": a, "spare": [b.owner for b in view.blobs]}  # chase, but eat no one
return {}                              # stop
return None                            # change nothing: keep the last heading
```

The details:

- **No `move` means stop.** Returning `{"eject": b}` or `{}` brings the blob to a halt. To carry on while you act, return `move` as well.
- **`None` means "no decision".** Returning `None`, or having a call skipped, leaves the previous heading in place. A key whose value is `None` is the same as leaving it out.
- **Values must be finite numbers** (a list of strings for `spare`). `True`, `float("nan")`, a string where an angle belongs, or any key other than those four is a fault.
- **`split` and `eject` fire once per call**, and only if they are off cooldown ({{split.cooldownSeconds}} s for a split, {{eject.giftCooldown}} s for an eject); otherwise they are dropped, not queued. An eject you send too early is lost without a trace, so remember when your last one happened (you get an `eject` event for each one that fired). See [Rules](/docs/rules#actions) for what each one does to your mass.
- If a call has both, the split happens first.
- **`spare` is a promise you renew.** Like `move`, it stays in force until your next call: a dict without `spare` lifts it, and `None` leaves it as it was. It stops only *your* cells from eating the ids on the list (and only when they would have), and does nothing for those ids against anyone else. An id is a name for as long as it lasts: a player who respawns, or is separated where the arena does that, has a new id that you haven't spared. The list may hold at most {{vision.maxBlobs}} ids, as many as a view can show, and only strings; a longer list or other values are a fault.

## Events

`view.events` is a list of things that happened since your last call, oldest first. Each is a dict with a `type`:

| `type` | When | Fields |
|---|---|---|
| `"eject"` | Someone ejected a pellet. | `owner` (who), `x`, `y` (where from), `angle` |
| `"split"` | Someone split. | `owner`, `x`, `y`, `angle` |
| `"absorbed"` | A pellet that somebody ejected was absorbed by somebody else: a gift was received. | `owner` (who ejected it), `by` (who absorbed it), `x`, `y`, `mass` (what the absorber gained, {{eject.giftBenefit}}) |
| `"eaten"` | A cell was eaten. | `owner` (the victim), `by` (the eater), `x`, `y` |

You always receive the events that involve you, as `owner` or as `by`. Others reach you only if they happened inside the vision of one of your cells. At most {{record.maxEvents}} are kept between your calls, dropping the oldest first. A player's own absorbed pellet doesn't generate an event.

Events are the only way a strategy learns what others *did*. They are what you reason about to find out who gives, who takes, and who hunts:

```python
for e in view.events:
    if e.type == "absorbed" and e.by == view.me.id and e.owner != view.me.id:
        gifts[e.owner] = gifts.get(e.owner, 0) + e.mass   # somebody fed me
```

## Limits and faults

| Limit | Value |
|---|---|
| Time per call | {{strategy.maxCallMs}} ms, counting the module-level code and `tick` |
| `mem` | {{derived.maxMemKB}} KB as JSON |
| Source | {{derived.maxSourceKB}} KB |
| `print()` | the first {{strategy.maxPrintLinesPerCall}} lines of a call, {{strategy.maxPrintChars}} characters each; the last {{strategy.maxPrintLines}} lines of a life are kept |

A **fault** is a call that raises an exception, runs over {{strategy.maxCallMs}} ms, returns something invalid or leaves `mem` unusable. A faulted call is skipped, so the blob keeps its previous heading; the problem is written to your `print()` output with the line number; and the blob carries on. After {{strategy.maxFaults}} faults **in a row** the blob is removed (the post-mortem says `fault`). One good call resets the count.

A strategy that stops the interpreter from being interrupted at all (an endless loop in native code, for example) is removed on the first occurrence. Ordinary slow code is interrupted and counted as a fault.

At {{derived.decisionHz}} calls a second a real strategy uses a small part of its {{strategy.maxCallMs}} ms. The examples typically take well under a millisecond. If you are near the limit, look for a loop over `view.blobs` inside a loop over `view.food`: with {{vision.maxBlobs}} blobs and {{vision.maxFood}} pellets in view that is 6,000 steps.

## What you can use

Strategies run in a sandbox: a restricted Python with no files, no network, no clock and no way out. You get the language, the usual builtins, and seven modules:

- **Modules:** `math`, `statistics`, `collections`, `itertools`, `functools`, `heapq`, `bisect`.
- **Builtins:** `abs all any bin bool callable chr classmethod complex dict divmod enumerate filter float format frozenset hash hex int isinstance issubclass iter len list map max min next oct ord pow print property range repr reversed round set slice sorted staticmethod str sum tuple zip`, plus the common exceptions (`Exception`, `ValueError`, `KeyError`, `ZeroDivisionError`, and so on).
- **Language:** functions, lambdas, comprehensions, classes (without `super()` or metaclasses), generators, `try/except`, f-strings, `match`.

The checker rejects, with a line and column, anything outside that: `import os`, `open(...)`, `eval`, `getattr`, `type`, names or attributes that start with an underscore, a bare `except:`, `async` code, and `str.format` on anything but a string literal (use an f-string).

The sandbox is not a puzzle to solve. It is there so that one strategy can't read another's memory, slow the arena down or change the rules. If you find a way out, please report it.

## Upload, check and spawn

On the **Play** page:

1. **Validate** runs the same checks as an upload and then a dry run: your `tick` is called on six sample situations (an empty arena, food only, a crowd with events, a corner, being tiny among giants, and a packed view of {{vision.maxBlobs}} blobs and {{vision.maxFood}} pellets). You see the errors, the time of the slowest call, the action it returned and its `print()` output.
2. **Save as new version** stores the file. Every save is a new, immutable version of the strategy with that `NAME`, and a file you have saved before is not saved twice.
3. **Spawn** puts a blob in the arena with a saved strategy. It is the only way in. Your blob keeps running the version it spawned with, so a newer version takes effect at the next spawn, and after a death there is a pause of {{spawn.respawnSeconds}} s before you can spawn again.

If the arena holds {{capacity}} blobs, you wait in a queue and the page shows your place.

### From the command line

Every account has an API token (Account page). With it you can upload a file without the browser:

```
curl -X POST \
  -H "Authorization: Bearer YOUR_TOKEN" \
  -H "Content-Type: text/x-python" \
  --data-binary @strategy.py \
  {{origin}}/api/strategies
```

A new file answers `201` with the strategy's `id` and `version`, a file you already uploaded answers `200` with the existing one, and a rejected file answers `422` with `errors`, each with `line`, `col` and `message`. A JSON body `{"source": "..."}` works too. The token only uploads: spawning and everything else needs you to be logged in on the site. Rotate the token on the Account page if it leaks.

## Debugging

- **`print()`** writes to the post-mortem. Print when something changes, not on every call: ten lines per call are kept and the log keeps only the last {{strategy.maxPrintLines}}.
- **The post-mortem** shows who ate you and where, your mass over the last {{record.traceSeconds}} seconds, your final `mem` and your prints. After a death, the question is nearly always "what did I believe at the moment I was eaten?", and `mem` is where you wrote it down.
- **The dry run** catches the usual mistakes before they cost a life: a typo in a field name, dividing by zero when nothing is in view, a `None` where a number was expected. Each scenario is a place where strategies tend to break, so handle the empty cases: `view.food` and `view.blobs` can both be empty.
- **Compare**: spawn next to the house bots (they are the [examples](/docs/examples)) and see what changes.

If you are running the project yourself you can check a file offline with the same checker (`python3 server/src/sandbox/harness.py check my_strategy.py`) and play it against the examples at many times real speed (`node server/scripts/simulate.js --file my_strategy.py`).

## A few small recipes

The nearest pellet, ignoring ejected ones:

```python
pellets = [f for f in view.food if f.mass < 5]
if pellets:
    f = pellets[0]
    return {"move": math.atan2(f.y - view.me.y, f.x - view.me.x)}
```

Who can eat me (`{{eat.massRatio}}` is the rule: a cell eats cells at least that much lighter):

```python
threats = [b for b in view.blobs if b.mass >= {{eat.massRatio}} * view.me.mass]
```

Run directly away from the nearest threat:

```python
t = threats[0]
return {"move": math.atan2(view.me.y - t.y, view.me.x - t.x)}
```

Aim ahead of a moving target, with `d` its distance and `s` your speed (about `{{cell.speedFactor}} / math.sqrt(mass)`):

```python
lead = min(d / s, 1.5)
angle = math.atan2(b.y + b.vy * lead - view.me.y, b.x + b.vx * lead - view.me.x)
```

Count something per neighbour in `mem`, the starting point of every belief:

```python
seen = mem.setdefault("seen", {})
seen[b.owner] = seen.get(b.owner, 0) + 1
```
