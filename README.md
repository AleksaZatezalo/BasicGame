# Blob Arena

A persistent, real-time, Agar.io-style arena where you don't steer: you upload a **Python strategy** and your blob plays strictly by it. Everyone watches the same shared world. When your blob is eaten you read the post-mortem, upload a better strategy and rejoin. The game never ends.

Besides moving, a blob can do two things, and your strategy decides when. It can **feed**: spit a pellet of its own mass toward another blob, which is how gifts, trust and reciprocity happen. And it can **split**: halve itself and shoot the new half toward a target, to lunge at prey or to get away. (In the API these are `eject` and `split`, next to `move`.)

The aim is to make game theory observable: incomplete information, Bayesian belief updating, repeated interaction, reciprocity and trust, and how a population of strategies evolves as players react to each other.

## Quick start

Requires Node.js 24 or newer. Nothing else: no system Python, no database server.

```bash
npm install
npm run build      # builds the web app (once, and again after changing web/)
npm start          # open http://localhost:3737
```

Then: register, open **Play**, choose an example (Forager is a gentle first one), press **Validate**, **Save as new version** and **Spawn**, and watch your blob. When it is eaten the post-mortem tells you who ate it and what your strategy believed at the time.

You don't need an account, or a blob, to watch: the arena at `/` shows the live field to everyone. Click a blob, or its name on the leaderboard, to pin the camera to it. The arena starts with 20 house bots; choose how many, or which ones, with `npm start -- --bots 30` or `npm start -- --bots hunter:10,forager:5` (details under [Running](#running)). The first account registered on a server is its admin: it gets a live **Dashboard** that shows which strategy is doing best, and it can add or remove house bots while the server runs (see [Admin and the dashboard](#admin-and-the-dashboard)).

The first start takes a few seconds while the strategy sandbox boots. If something else already uses port 3737, pick another: `PORT=4000 npm start`. The server accepts connections from this machine only; see [`BIND_ADDRESS`](#running) before changing that, because it runs code that other people upload.

**Status:** working end to end. About 400 automated tests pass: the engine rules, the evolution experiment, the sandbox, API, admin and dashboard, game flow, spectating, house bots, docs and examples, and the experiment's results page. The web app has been driven in a real browser against the real server, and a load test with 196 blobs and 30 watchers held the 20 Hz tick at about 2 ms per tick with nothing dropped. Not done: running it on the public internet, an independent review of the sandbox (see [the caveat](#strategy-sandbox)), and phone layouts.

## Rules

The numbers are the defaults in `shared/config.js`. The website's **Docs → Rules** page is the full, step-by-step version, generated from that file so it can't disagree with the code ([`docs/rules.md`](docs/rules.md)).

**World**
- One shared, walled 3000 × 3000 arena. It never resets and has no winner; players come and go.
- The server simulates it at 20 ticks/s whether or not anyone is watching. Closing your browser doesn't remove your blob.
- Every strategy is called 5 times a second (every 4th tick), all on the same snapshot. `move` stays in effect until the next call; `split` and `eject` fire once per call. Each tick then resolves, in order: actions, movement, your own cells separating or merging, eating, food regrowth, upkeep and events.
- Capacity is 200 live blobs (`capacity` in the config, house bots included). Extra players queue in order.

**Blobs**
- One account = one live blob = one strategy. A blob can split into up to 8 *cells*; all share the strategy and its memory.
- `radius = 2·√mass`. Speed falls with size: `1200/√mass` units/s. A cell sees every object whose *edge* is within `400 + 5·radius` of its centre, so big blobs see farther. A strategy receives the union over its cells, cut to the nearest 100 cells and 60 pellets.
- A cell **eats** another when its mass is at least 1.2× the other's and the other's centre is inside it. The prey cell is removed and the eater gains the fraction `killerGain` of its mass (default 1: all of it; see the experiment controls below). Cells that can't eat each other overlap freely.
- A player's own cells push apart until they can recombine (20 s after a split). After that the lighter ones drift toward the heaviest ready cell and merge on contact.
- A blob **dies** when its last cell is eaten, when its strategy is removed for repeated faults, or when you terminate it. Upkeep never shrinks a cell below 20 mass.

**Actions** (returned by the strategy, all optional; angles in radians, 0 = +x, y grows downward)
- `move` steers every cell toward an angle. Omit it to stop.
- `split` (halve and shoot): every cell with mass ≥ 60 halves itself and shoots the new half toward an angle (4× speed, decaying over 0.5 s; 1 s cooldown). The shot half is an ordinary cell, so it still needs the 1.2× rule to eat: splitting buys reach, not strength.
- `spare` (optional) is a list of owner ids whose cells you will not eat; it holds until your next call and omitting it spares nobody.
- `eject` (feed): every cell with mass ≥ 40 spits a pellet toward an angle (300 units/s, at rest within 1 s, about 150 units away). The player pays `giftCost` = 12 mass and can eject again only after `giftCooldown` = 5 s. Whoever touches the pellet absorbs it, which is how you feed another blob, or bait one. A *different* player that absorbs it gains `giftBenefit` = 24; the player that ejected it gets back only 10, so feeding yourself loses mass. Two players who both give net 12 each, a taker nets 24 and the giver −12 (a prisoner's dilemma).

**Food**
- The arena is a 10 × 10 grid of patches. Each patch regrows 1-mass pellets according to its own stock (capacity 30): an emptied patch regrows slowly, a half-full one fastest, and a small seed rate stops any patch dying for good. Stripping a patch hurts everyone who feeds there.

**Upkeep**
- Each player loses `0.00005 · M^1.5` mass per second, where `M` is their total mass across all cells. It grows faster than mass and is charged per player, so splitting yourself doesn't help, but two players holding 500 each pay about 29% less than one holding 1000. Mass held by a partner therefore saves upkeep; the ejection loss is the entry fee, and the partner can keep the mass or get eaten. Upkeep also caps blob size in a world that never ends.

**Experiment controls** (rules in `shared/config.js` whose defaults are the game described above; they exist so that the question "where does reciprocity survive?" can be asked of the engine, see [`docs/experiment.md`](docs/experiment.md))
- `killerGain` (0 to 1, default 1): the fraction of an eaten cell's mass that the eater gets. The cell is removed either way, and merging your own cells never loses mass.
- `meanPartnershipSeconds` (default `Infinity`, never): each player separates after an exponentially distributed wait with this mean. It moves to a free random spot, keeping its mass, and gets a new opaque id, so everyone who knew it now sees a stranger.
- The `spare` action (above) lets a strategy refuse to eat the players it names.

**Life cycle**
- Spawn at a random spot (the best of 12 candidates for free space) with 100 mass and 3 s protection (can't eat or be eaten by blobs).
- On death you get a **post-mortem**: who ate you, age, peak mass, your last 30 s, your final `mem` and `print()` output. Pick any of your strategies, or upload a new one, and respawn after 5 s.
- Every upload is an immutable version, and a live blob keeps the version it spawned with.
- **Terminate**: you can end your own blob at any time (the *Terminate blob* button on the Play page and the arena, or `POST /api/terminate`), for example to swap in a new version. It is a death like any other, with a post-mortem and the same respawn wait; the mass just disappears, and nobody is credited with a kill. A queued player can leave the queue the same way.
- **House bots**: a configurable number (default 20) of the example strategies always run, so a fresh install has a populated arena. You choose the number, or the exact mix, when you start the server (see [Running](#running)). They respawn automatically, are tagged `bot`, and are left out of the history board.

**Visibility and leaderboard**
- A strategy sees only what's inside its vision, never the leaderboard and never names: other players are opaque ids that change when they respawn.
- Humans see everything. The full field is live for anyone who opens the arena, logged in or not, with or without a blob, and so are the leaderboards. A viewer can pin a blob to follow it. None of this reaches the strategies: only the blob's own vision does.
- *Live board*: living players ranked by total mass, with name, owner, age and kills (a kill is eating a player's last cell).
- *History board*: per strategy version, peak mass (default sort), longest life and kills, over 24 h or all time.
- `NAME` is drawn inside the blob and shown in both boards.

## Writing a strategy

A strategy is one Python file that defines `NAME` and `tick`:

```python
NAME = "My Strategy"        # 1-32 characters: letters, digits, space, _ - .

def tick(view, mem, rng):   # called 5 times a second
    return {"move": 0.0}    # any of "move", "split", "eject"; or None to keep the last move
```

| Argument | Contents |
|---|---|
| `view.t` | seconds since you spawned |
| `view.world` | `width`, `height` |
| `view.me` | `id`, `x`, `y` (mass-weighted centre), `mass`, `cells` (each with `id`, `x`, `y`, `mass`, `vx`, `vy`) |
| `view.blobs` | other cells in vision, nearest first, at most 100: `owner`, `x`, `y`, `mass`, `vx`, `vy`. `owner` is an opaque id, stable for that player's life and new after they respawn |
| `view.food` | pellets in vision, nearest first, at most 60: `x`, `y`, `mass` |
| `view.events` | what you saw since your last call (below) |
| `mem` | a dict that persists between calls (JSON types, 8 KB max) and resets at death. All your state lives here, beliefs included |
| `rng` | a seeded `random.Random`; use it instead of `import random` |

Events each have a `type`: `eject` and `split` (`owner`, `x`, `y`, `angle`); `absorbed` (`owner`'s ejected pellet was absorbed by `by`; also `mass`, what the absorber gained); `eaten` (`owner` was eaten by `by`).

The engine reports raw observations only, never labels such as "threat" or "ally". Inference, Bayesian updating included, is your code. `print()` output is captured (the first 10 lines of each call, the last 50 of a life) and shown in the editor and the post-mortem.

Limits: Python 3.14 (bundled with Pyodide), no third-party packages; imports limited to `math`, `statistics`, `collections`, `itertools`, `functools`, `heapq`, `bisect`; no file, network or process access; 20 KB source; 10 ms per call. A call that overruns or raises is skipped (the blob keeps its last move); 20 in a row remove the blob. The module is run again on every call, so only `mem` survives from one call to the next.

The full reference is [`docs/strategy-api.md`](docs/strategy-api.md), also on the website under **Docs → Writing a strategy**.

A minimal Bayesian giver: keep a Beta(a, b) belief per neighbour that they repay a gift, update it with Bayes' rule, and give only while the expected value is positive. (`examples/bayes_trader.py` is the fuller version, which also learns what to expect from strangers.)

```python
import math

NAME = "Bayes Trader"

COST = 12       # mass paid per gift
BENEFIT = 36    # what a repaid gift is worth to us (our own assumption)
WINDOW = 20     # seconds we wait for a repayment
COOLDOWN = 5    # seconds between ejects: the arena drops one made sooner than this after the last


def tick(view, mem, rng):
    me = view.me
    trust = mem.setdefault("trust", {})      # owner id -> [a, b]: Beta(a, b) belief that they repay a gift
    waiting = mem.setdefault("waiting", {})  # owner id -> when their repayment clock started

    def belief(owner):
        return trust.setdefault(owner, [1, 1])   # uniform prior

    def p(owner):
        a, b = belief(owner)
        return a / (a + b)                       # posterior mean

    # Bayes' rule for a Bernoulli outcome: repayment -> a+1, silence past the window -> b+1
    for e in view.events:
        if e.type != "absorbed" or e.owner == e.by:
            continue
        if e.owner == me.id:                          # my gift reached them
            waiting[e.by] = view.t
        elif e.by == me.id and e.owner in waiting:    # they paid me back
            belief(e.owner)[0] += 1
            del waiting[e.owner]
    for owner in list(waiting):
        if view.t - waiting[owner] > WINDOW:
            belief(owner)[1] += 1
            del waiting[owner]

    def toward(o):
        return math.atan2(o.y - me.y, o.x - me.x)

    # run from anything that can eat me
    for b in view.blobs:
        if b.mass >= me.mass * 1.2 and math.hypot(b.x - me.x, b.y - me.y) < 400:
            return {"move": toward(b) + math.pi}

    # feed the most trusted neighbour while expected value is positive
    partners = [b for b in view.blobs
                if b.mass < me.mass * 1.2 and b.owner not in waiting and p(b.owner) * BENEFIT > COST]
    if partners and me.mass > 200 and view.t - mem.get("last_gift", -1e9) >= COOLDOWN:
        best = max(partners, key=lambda b: p(b.owner))
        mem["last_gift"] = view.t
        return {"move": toward(best), "eject": toward(best)}

    if view.food:
        return {"move": toward(view.food[0])}
    return {"move": rng.random() * 2 * math.pi}
```

## Website (React)

| Route | What it is |
|---|---|
| `/` | **Arena**: the live canvas for everyone, with no account needed, showing the whole arena by default. Names are drawn inside blobs; pan, zoom, a minimap and the top-10 leaderboard. **Click a blob, or a row of the leaderboard, to pin it**: the camera follows it, it gets a gold halo and a name label, and a card shows its mass, rank and owner with *Follow* (after you drag away) and *Unpin*. *Show vision* draws how far the followed blob sees. When a pinned blob is eaten or terminated the pin is dropped, with a note. While your own blob is alive the camera follows it, *Follow me* returns to it, and the status panel has a *Terminate blob* button (with a confirmation). |
| `/play` | **Play**: code editor with Python highlighting. *Validate* runs the upload checks plus a dry run on six sample situations and reports errors, run time and `print()` output. *Save as new version* stores it; *Spawn* puts your blob in the arena; *Terminate blob* ends it, and a queued player gets *Leave the queue*. Pick an example from the list to start from it. |
| `/leaderboard` | Live and history boards. Each row of the live board has a *Watch* button that takes you to that blob in the arena. |
| `/dashboard` | **Admin only** (the link is in the nav for the admin and nobody else). Live figures for every strategy, updated every second, with the best one named at the top, and the controls for the house bots. See [Admin and the dashboard](#admin-and-the-dashboard). |
| `/lives`, `/lives/:id` | Your past lives, and the post-mortem (owner only): killer, mass chart, last 30 s on a map, final `mem`, `print()` output. |
| `/docs/rules`, `/docs/strategy-api`, `/docs/concepts` | Rules, the API reference and the game-theory concepts. |
| `/docs/examples`, `/docs/examples/:slug` | The example strategies. Each card shows a summary, the concepts it illustrates and a level; each opens to the full source with **Copy**, **Open in editor** and a "what to try" note. |
| `/lab` | **Lab**: the results of the evolution experiment, read only (see [The evolution experiment](#the-evolution-experiment)): a map of how much a killer gains against how long partnerships last, coloured by the chosen measure (by default the share that tit for tat holds over the last quarter of the generations), with a charted detail for each square. It follows a sweep while it runs. |
| `/login`, `/register`, `/account` | Accounts, and your API token for uploads from the command line. |

Docs are Markdown files in `docs/`, and numbers in them are `{{tokens}}` that the server fills in from `shared/config.js` when it serves them (a test fails on an unknown token). Examples are `.py` files in `examples/`, each starting with a docstring (title, `summary:`, `concepts:`, `level:`, `try:`) that its card is built from. The same files run as house bots, and `npm test` validates and plays every example, so the docs can't rot.

## Example strategies

| Example | Level | What it does | Illustrates |
|---|---|---|---|
| `wanderer` | beginner | Random heading, held for a few seconds; eats whatever it bumps into | baseline, randomised play |
| `forager` | beginner | Best pellet by mass per distance; runs from anything that can eat it | optimal foraging, flight |
| `free_rider` | beginner | Forages, stands still when a pellet is aimed at it, never gives | defection; a test subject for the others |
| `hunter` | intermediate | Chases the nearest edible cell and splits to lunge when it's in reach | predator-prey, pursuit-evasion |
| `patch_bandit` | intermediate | Keeps a Beta belief per patch and samples it to pick where to graze | exploration vs exploitation, Thompson sampling |
| `tit_for_tat` | intermediate | Feeds whoever fed it last, ignores everyone else | reciprocity, repeated games |
| `hunting_friendly_tit_for_tat` | intermediate | Hunts every cell it can eat; with everyone else it plays friendly tit for tat: opens with a gift, repays gifts one for one, gives nothing to a taker | tit-for-tat, niceness, reciprocity, predator-prey |
| `resident` | intermediate | Holds one patch, chases smaller intruders, flees bigger ones, rests the patch to let it regrow | territoriality, Hawk-Dove-Bourgeois, the commons |
| `bayes_trader` | advanced | Gives to neighbours it expects to repay; learns about each neighbour and about strangers | Bayesian updating, trust game, reputation |
| `kingmaker` | advanced | Feeds the runner-up so the leader can't eat it | balance of power, collective action |

## Design intent

Several rules exist for game-theory reasons, so don't simplify them away.

| Rule | Why it's there |
|---|---|
| Superlinear upkeep, charged per player | The source of cooperative surplus: you can only cut upkeep by holding mass in someone else's blob. It also caps blob size. |
| A gift costs 12 and is worth 24 to anyone else; feeding yourself loses 17%; one eject per 5 s | The payoffs of a prisoner's dilemma (taker 24 > both give 12 > neither 0 > giver −12), so only durable partnerships pay and reciprocity and trust matter. The cooldown stops a pair from minting mass by trading gifts without limit; the self-feeding loss stops a blob from minting mass alone. |
| Opaque per-life ids, no names visible to strategies | Reputation is earned by behaviour and reset by death (a fresh identity costs you your mass). No chat or team tags, so alliances stay implicit. |
| Strategy locked for the life, leaderboard hidden from blobs | Commitment: blobs act strictly by their rules. Humans adapt only between lives, which is the outer best-response loop. |
| Raw events, `mem` and a seeded `rng` | Any learning rule can be written (Bayesian updating, bandits, regret matching) without the engine labelling anyone friend or foe. |
| 1.2× eating rule; vision grows and speed falls with size | Predator-prey and pursuit-evasion, plus balance-of-power pressure against the biggest blob. |
| Food regrowth depends on stock | Commons problem: overgrazing hurts everyone, and territories can emerge. |
| A world that never ends | Indefinite horizon: no last round to unravel cooperation; death is the only stopping rule. |
| All numbers in one versioned config | A mechanism-design lab: change one rule and watch the population respond. Each life records the config version. |

### What the examples do together (early observations)

> **Out of date.** These were measured under the previous gift rule (a gift cost 12 and the pellet carried 10, with a 0.2 s cooldown), and they say nothing about the rule above. They are kept as a record of what that rule produced, not as findings about this one.

From a few headless runs of `server/scripts/simulate.js`: every example with 3 copies each (30 blobs), 10 simulated minutes, seeds 1 to 3, unless a bullet says otherwise. These are observations, not tuning:

- Predation works as designed: the Wanderer control lasts 29 to 43 s on average and was eaten 37 to 49 times in 10 minutes. The kills are spread out: Hunter, Resident and Hunting Friendly Tit For Tat took about half of them between them, and every other strategy ate at least one. Every strategy that looks at its surroundings out-grows it (mean mass 146 to 257 for the Wanderer, 311 to 853 for the rest).
- **Cooperation happens, but doesn't clearly pay.** In the full mix only Bayes Trader, Kingmaker, Tit For Tat and Hunting Friendly Tit For Tat give anything. Tit For Tat gives only after it is given something, and the friendly opener is what feeds it: it repaid 20 to 420 mass to it. Bayes Traders gave 290 to 1,210 mass a run, a fifth to a half of it to other Bayes Traders, because strangers rarely repay and the learned prior falls. Hunting Friendly Tit For Tat is the nice opener. In three runs of 15 blobs (5 each of it, Bayes Trader and Forager) for 600 simulated seconds it and Bayes Trader traded 410 to 970 mass each way, and neither finished heavier than the Forager (its mean mass was 440 to 620 against 661 to 753). Against 8 Free Riders, 8 copies put 230 to 450 mass into Free Riders' hands in 600 s (some of it stray pellets that missed their target and were picked up later), against 2,360 to 6,020 among themselves, and the Free Riders finished heavier in all three runs (mean mass 632 to 714 against 448 to 544). In runs of 12 copies every death (10, 12 and 13 in 600 s) was one copy eating another: a copy hunts a trading partner as soon as it is 20% heavier. Gifting costs 17% and the upkeep saving is modest, so it doesn't clearly pay yet. Whether to strengthen the incentive is a design decision, not a bug.
- The commons effect is small in this crowd: a Resident that never rests the patch finished 6 to 47 mass lighter than one that does (mean mass 619 to 681 against 658 to 687, with three extra copies of the never-resting variant, same three seeds).

## Architecture

```
.
├── package.json              npm workspaces; the root scripts run everything
├── shared/config.js          every number: the rules (hashed into a config version stored with each life) and the experiment's `lab` section (not)
├── engine/                   the simulation: pure, deterministic, no I/O
├── experiments/              the evolution experiment: strategies, generations, sweeps, statistics, the results database (docs/experiment.md)
├── server/
│   ├── src/                  Express API, WebSocket, accounts, SQLite, the game host
│   │   ├── sim/              the tick loop (worker thread) and the lockstep runner
│   │   └── sandbox/          Pyodide sandbox: harness.py, child.js, watchdog.js, pool.js
│   ├── scripts/simulate.js   headless runs for tuning (below)
│   └── test/                 API, game-flow, sandbox, docs and example tests
├── web/                      React + Vite (the /lab page is in src/lab and src/pages/LabPage.jsx)
├── docs/                     Markdown pages shown on the website, and experiment.md, which is not one of them
└── examples/                 example strategies (.py)
```

- **Engine**: plain JavaScript (ES modules) with a fixed timestep and a seeded PRNG, so the same inputs give the same world. That makes unit tests and, later, replays possible.
- **Server**: Node.js 24+. The main thread handles HTTP, WebSocket fan-out, accounts and SQLite. The tick loop runs in a worker thread so that traffic never waits on it. Every 4th tick the worker builds a view per blob, hands the calls to a pool of sandbox processes and applies each action when its result arrives. A result that comes back too late is dropped and the blob keeps its last move. Snapshots go to every connected viewer at 10 Hz as deltas; the host also keeps the current picture, so a viewer who connects is sent the whole field once, on its own, and then follows the deltas.
- **Database**: SQLite through Node's built-in `node:sqlite` (no native add-ons). Tables: `accounts` (with the `is_admin` flag), `sessions`, `strategies` (immutable versions), `lives` (strategy, config version, spawn and death time, peak mass, kills, killer, final `mem`, `print()` output, last 30 s trace), `config_versions` and `settings` (the saved bot mix). Leaderboards are queries over `lives`. World state is in memory, so a server restart ends all current lives (recorded as `restart`).
- **Web**: React + Vite, a canvas renderer that interpolates snapshots, and a CodeMirror editor. Names, handles and strategy text are always rendered as text, never HTML.
- **Accounts**: handle + password (scrypt), a session cookie (`HttpOnly`, `SameSite=Lax`, stored hashed, 30 days), and an API token that can only upload strategies. The first account registered is the admin; the admin routes need the login cookie (never a token) and check the flag on every request. State-changing requests and WebSocket upgrades from another origin are refused. Rate limits cover registration, login (per address and per handle), uploads, validation and spawns.

### HTTP API

JSON everywhere. "Session" means the browser's login cookie.

| Endpoint | Auth | |
|---|---|---|
| `GET /api/config`, `/api/status`, `/api/docs`, `/api/examples` | none | Rules and config version; health and load; doc pages; example strategies |
| `GET /api/lab/sweeps`, `/api/lab/sweeps/:id`, `/api/lab/sweeps/:id/progress`, `/api/lab/sweeps/:id/cells/:cell` | none | The evolution experiment's results, read only, from the file that `LAB_DB_PATH` names (see [`docs/experiment.md`](docs/experiment.md)) |
| `GET /api/leaderboard/live` | none | Living players ranked by mass |
| `GET /api/leaderboard/history?window=24h\|all&sort=peak\|life\|kills` | none | Per strategy version |
| `POST /api/register`, `/api/login`, `/api/logout` | none / session | Accounts (`handle` 3-20 letters, digits or `_`; password 8-128 characters) |
| `GET /api/me` | session | Your account (`isAdmin` says whether you are the arena's admin) and the state of your blob (`idle`, `queued` or `alive`, queue position, respawn cooldown) |
| `POST /api/token/rotate` | session | New API token |
| `POST /api/strategies/validate` | session | Upload checks plus a dry run: `{ok, name, errors[{line,col,message}], run}` |
| `POST /api/strategies` | session or Bearer token | Upload `{"source": "..."}` or a raw `text/x-python` body. `201` new version, `200` identical file already saved, `422` rejected with `errors` |
| `GET /api/strategies`, `/api/strategies/:id` | session | Your strategies and their source |
| `POST /api/spawn` | session | `{strategyId}`; `202` with your state (`alive`, or `queued` if the arena is full). `404` not yours, `409` already alive or queued, `429` respawn cooldown, `503` arena starting, restarting or unable to place you right now |
| `POST /api/terminate` | session | End your blob now, or leave the queue. `200` with your new state (`idle`), sent once the life is recorded, so the post-mortem can be read at once. `409` nothing to terminate, or the blob is still being placed; `503` arena restarting or not answering |
| `GET /api/lives`, `/api/lives/:id` | session | Your past lives; one post-mortem |
| `GET /api/admin/dashboard?window=5m\|15m\|1h` | admin | A row of figures per strategy for the window (default `15m`), the arena's load and the bot mix. `401` without a login or with an API token, `403` for any account but the admin |
| `PUT /api/admin/bots` | admin | `{"mix": {"hunter": 10, "forager": 5}}` replaces the whole bot mix. `200` with the bots as they are now; `422` for a count that isn't a whole number, an example that doesn't exist, or more than 200 bots |
| `PUT /api/admin/bots/:slug` | admin | `{"count": 3}` sets one example's count and leaves the others. `404` for an unknown example, `422` for a bad count |

The live field is a WebSocket at `/ws`, open to everyone. It only sends: `hello` (world size), `state` (your blob, when you are logged in), `leaderboard` (1 Hz), `roster` (names and owners by player id) and `snapshot` (cells and pellet changes, 10 Hz). A new connection is first sent a full `roster` and a full `snapshot`, then only changes, so a newcomer costs the other viewers nothing. At most 30 connections per address.

### Strategy sandbox

Strategies are untrusted code. They run in **Pyodide** (CPython compiled to WebAssembly, from npm), so there is no system Python to install. Each strategy call is stateless: the engine owns `mem` and passes it in, so one sandbox process can serve many strategies.

Pyodide is **not a security boundary on Node**: Python can reach the host through its JavaScript bridge, and products built on it have been escaped (n8n's Python Code node, CVE-2025-68668). So the sandbox is built in layers, none sufficient alone:

1. *On upload*: an AST whitelist in `harness.py` (listed imports only, no underscore or dunder attributes, no `eval`, `exec`, `compile`, `open`, `getattr`, `globals`, `type` and friends) and size limits.
2. *Per call*: a fresh namespace and restricted builtins; the allowed modules are handed out as copies, so one strategy can't change what another imports. A call over the limit is interrupted through Pyodide's interrupt buffer by a watchdog thread, and Python's garbage collector is frozen over the interpreter's own objects so its pauses are not charged to strategies.
3. *Per process*: strategies run in a pool of separate Node processes, never the server's. Each runs with Node's permission model on (read access to its own two directories only; no file writes, child processes or native add-ons), an empty environment, string-to-code generation disabled, a heap limit, no `fetch` and an empty JavaScript global scope inside Python.
4. *The pool*: a process that stops answering (for example, stuck in a C-level loop that no interrupt can reach) is killed, its calls are re-run one at a time to find the culprit, the culprit's blob is removed, and the process is replaced. Processes are also replaced when their memory grows.
5. *Outside the repo*: the server listens on `127.0.0.1` unless you set `BIND_ADDRESS`, so by default nobody else on your network can upload anything. Anything exposed beyond that should run in a container: non-root, **no outbound network**, CPU and memory limits. No Dockerfile is provided, and one has not been tested.

What was tried against it during development: `os.system` and friends reach the host's `spawnSync` from Pyodide-on-Node, and it is Node's permission model that stops them (the process dies and is replaced); Python-level sockets can't reach the host; `pyodide.loadPackage(url)` could reach a local listener until `fetch` was removed; Node 24 has **no network permission**, so only the container can block egress; `mountNodeFS('/')` is denied by the permission model; 105 hostile, faulty and legitimate strategies are fixtures in the tests. This is mitigation, not proof. **Only accept strategies from people you trust until the sandbox has been reviewed.** The upgrade path is native CPython workers inside containers.

## Running

```bash
npm install     # installs every workspace
npm run dev     # API + live field on :3737 (auto-restart) and the React app on :5173 (hot reload)
npm run build   # production build of the web app (web/dist)
npm start       # one process serving UI, API and live field on http://localhost:3737
npm test        # about 400 tests, about 90 s: the engine, the experiment, sandbox, API, admin, game flow, docs and every example
```

For development open http://localhost:5173: Vite proxies `/api` and `/ws` to the server. If you change the port, set `PORT` for `npm run dev` as well, for example `PORT=4000 npm run dev`.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3737` | HTTP and WebSocket port |
| `BIND_ADDRESS` | `127.0.0.1` | which address to listen on. The default accepts connections from this machine only. `0.0.0.0` accepts them from the network (needed inside a container); the server then logs a warning, because anyone who can reach it can register and upload code |
| `DB_PATH` | `data/arena.db` | SQLite file, created on first run |
| `HOUSE_BOTS` | `20` | the house bots: a number (`0` for an empty arena), or a list of examples with counts such as `hunter:10,forager:5`. Setting it replaces the mix that the admin saved; unset, the saved mix is used, or 20 on a new database. See below. `npm start -- --bots ...` sets the same thing |
| `SANDBOX_PROCS` | `min(4, cores - 1)` | strategy sandbox processes for the arena; each uses about 190 MB (plus one more for upload checks) |
| `TRUST_PROXY` | off | number of reverse proxies in front of the server (`1` for the usual one), so that rate limits and the per-address WebSocket cap see real client addresses and cookies are `Secure` over HTTPS |
| `REGISTER_LIMIT` | `30` | sign-ups per address per hour |
| `LAB_DB_PATH` | `data/lab.sqlite` | the experiment's results database, which the `/lab` page reads (read only; the file need not exist) |

### House bots

The house bots are what makes a fresh arena busy. Choose them when you start the server, with the flag or the variable (the flag wins):

```bash
npm start -- --bots 50                          # 50 bots, cycling through every example
npm start -- --bots hunter:10,forager:5         # exactly 10 Hunters and 5 Foragers
HOUSE_BOTS=0 npm start                          # nobody but real players
HOUSE_BOTS=hunter npm run dev                   # one Hunter (the flag is for npm start; dev takes the variable)
```

- A **number** gives that many bots, taking the examples in the order of the Examples page and starting again after the last. At most 200, which is the capacity of the arena.
- A **list** names examples by their file name in `examples/` (the first column of the table above). `name:count` runs that many, a bare name runs one, and a name repeated adds up. Spaces and capitals don't matter.
- A name that isn't an example, or a malformed value, stops the start with a message that lists the examples, before anything is opened.
- The bots count against the capacity, but they give way: when players are queued, a freed place goes to the queue first. Your own strategies can't be house bots; the bots are the files in `examples/`.
- The mix is **kept in the database**, and the admin can change it while the server runs (next section). A start with no flag and no variable brings back the mix that was running; with one of them, what you asked for replaces it, and is what is kept. With neither, and nothing kept yet, you get 20.

### Admin and the dashboard

The first account registered on a server is its **admin**. A database from before the role existed is migrated once, and its oldest account becomes the admin. Nobody else can become one from the website; to change who it is, edit `accounts.is_admin` in the SQLite file. Because the first sign-up wins, **register your own account before anyone else can reach a new server.**

The admin has a **Dashboard** link in the nav (`/dashboard`; any other account that goes there is told it is for admins). It is made to answer "which strategy is best right now" at a glance, and it updates every second, the way the live leaderboard does (it pauses while the tab is hidden):

- **The best strategy** is named in a card at the top, with its average mass and how far ahead of the runner-up it is. A strategy is ranked once its blobs have lived a minute between them in the window; until then its row has no rank, and with nothing ranked the card says it is still collecting data.
- **The ranking** has a row for every example, even one with no bots, and for every version of a player's strategy that has blobs in the window: average mass (the rank, drawn as a bar), blobs alive, mass now, average life, kills, deaths, kills per death, peak mass and which strategy ate it most. Click a column to sort by it; the `#` column always ranks by average mass.
- **The window** is the last 5 minutes, 15 minutes (the default) or hour. Every figure is for that window except *Alive* and *Mass now*, which are this moment.
- **Bots** has a − / + and a number box for each example. A change happens at once and is saved for the next start. Taking bots away removes the ones waiting to respawn first and then the newest, and a bot that is in the arena leaves it immediately; new bots appear within a few seconds. The total can't pass 200, the capacity of the arena. *Remove all bots* does what it says.

**Average mass** is the mass of a strategy's blobs, averaged over every second each one was alive. It rewards growing and surviving together: a blob that is eaten starts again from 100 and pulls the average down. It says how a strategy did *here, against this mix of opponents*, not how good it is in general, so change the bots and the order can change. A **death** is a blob that was eaten (or removed after repeated faults); terminating your own blob, removing a bot and a server restart are not deaths. A **kill** is credited to the strategy of the blob that ate.

The figures are kept in memory, in ten-second buckets for an hour, so a restart starts them again; the leaderboards, which are in the database, keep the history. The routes behind the page need the admin's login cookie, not an API token, and the bot changes are rate limited (600 an hour).

### Headless runs

To tune strategies or the rules without a server, a lockstep runner plays strategies against each other at 20 to 35 times real speed and prints how each one did: mass, life length, kills, who ate whom, and who gave pellets to whom.

```bash
node server/scripts/simulate.js                                      # every example, 2 copies each, 300 s
node server/scripts/simulate.js --only hunter,forager --copies 4 --seconds 600
node server/scripts/simulate.js --file my_strategy.py --copies 3     # add your own file
```

Checking a file offline with the same validator: `python3 server/src/sandbox/harness.py check my_strategy.py` (system Python 3; tested with 3.13).

### The evolution experiment

`experiments/` turns the arena into a question that can be asked of it: *we vary how much a killer gains and how long partnerships last, and map where reciprocity survives.* Four strategies (always give, never give, tit for tat, and a tit for tat that eats its partners) compete for 100 places over many generations. The experiment varies two rules, `killerGain` and `meanPartnershipSeconds`, over a 5 by 5 grid with many seeds per cell, and measures each strategy's share, the partnerships and the probability that a partnership continues. **[`docs/experiment.md`](docs/experiment.md) is the full description**: it follows the ODD protocol, lists every parameter, the choices that could bias a result, and what a run costs.

```bash
npm run lab -- presets        # smoke, pilot and full: how many generations each plays
npm run lab -- run smoke      # a half-minute check that everything works (4 cells, 2 seeds, 5 generations)
npm run lab -- status
npm run lab -- report --format csv
npm start                     # then open http://localhost:3737/lab: the page follows a sweep while it runs
```

The results go to `data/lab.sqlite` (`--db` and `LAB_DB_PATH` change it), and a sweep that was stopped continues where it was when the same command is run again. The pilot (2,000 generations, about a quarter of an hour on 16 threads) and the full sweep (150,000 generations, about 12 to 16 hours) have **not** been run: there are no results yet, and the page states no conclusions.

### Deploying

Run it behind a reverse proxy on the same machine that terminates HTTPS and forwards WebSockets (the proxy talks to `127.0.0.1`, which is what the default bind accepts), set `TRUST_PROXY=1`, keep `data/` on a persistent disk, and run the whole thing in a container as described above. Inside a container set `BIND_ADDRESS=0.0.0.0` and publish the port only to the proxy (for example `-p 127.0.0.1:3737:3737`), not to the world. Size memory for about 190 MB per sandbox process plus the server. A single server process is the design: world state lives in memory. Register your own account first, before the server can be reached by anyone else: the first account on a new database is the admin.

## Not in v1

- Communication: a cheap-talk "beacon" channel, a public world signal.
- Strategies reading each other's source; publishing strategies to other players.
- An alliance overlay (who-fed-whom graph) and counterfactual replays.
- More than one world (so capacity is capped per world), and a mobile UI.
- Password reset, e-mail, more than one admin (or handing the role over from the website), and pruning old lives from the database.

Known limits: every number above is a first guess, only lightly tuned with headless runs; one person can run several accounts; see the sandbox caveats. The 10 ms call limit is wall-clock time, so a machine with every core busy makes calls run late: the heaviest example, Patch Bandit, takes about 1 ms when the machine is idle and took 7.7 ms when it wasn't. A late call is skipped and the blob keeps its last move; only 20 in a row remove it. Run the server on a machine with spare cores, or raise `strategy.maxCallMs` in `shared/config.js`.
