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

**Status:** working end to end. 580 automated tests pass (64 for the engine rules and the two experiment controls; 221 for the reciprocity experiment's strategies, evolution, sweeps, statistics and requests; 125 for the sandbox, API, admin and dashboard, lab results and runner, game flow, spectating, house bots, docs and examples; 170 for the lab page's logic). The web app has been driven in a real browser against the real server, with the lab page also checked against a real sweep, one in progress and a full-size synthetic file. A load test with 196 blobs and 30 watchers, made before the experiment's controls were added, held the 20 Hz tick at about 2 ms per tick with nothing dropped. Not done: running it on the public internet, an independent review of the sandbox (see [the caveat](#strategy-sandbox)), and phone layouts (except of the lab page, which was checked at 390 px wide). The reciprocity experiment is built and tested, and no full sweep has been run yet: see [Experiments](#experiments).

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
- A cell **eats** another when its mass is at least 1.2× the other's and the other's centre is inside it. The eater takes all of the prey's mass (`killerGain`, 1 by default: see below). Cells that can't eat each other overlap freely.
- A player's own cells push apart until they can recombine (20 s after a split). After that the lighter ones drift toward the heaviest ready cell and merge on contact.
- A blob **dies** when its last cell is eaten, when its strategy is removed for repeated faults, or when you terminate it. Upkeep never shrinks a cell below 20 mass.

**Actions** (returned by the strategy, all optional; angles in radians, 0 = +x, y grows downward)
- `move` steers every cell toward an angle. Omit it to stop.
- `split` (halve and shoot): every cell with mass ≥ 60 halves itself and shoots the new half toward an angle (4× speed, decaying over 0.5 s; 1 s cooldown). The shot half is an ordinary cell, so it still needs the 1.2× rule to eat: splitting buys reach, not strength.
- `eject` (feed): every cell with mass ≥ 40 spits a pellet toward an angle (300 units/s, at rest within 1 s, about 150 units away; one eject per player every 5 s). It pays 12 mass (`giftCost`). Whoever touches the pellet absorbs it, which is how you feed another blob, or bait one: a *different* player gains 24 (`giftBenefit`), while its own giver gets back only 10, so feeding yourself never pays.
- `spare` (a promise): a list of other players' ids that none of your cells will eat, until your next call. It limits only you. A blob that never wants to eat anyone, or only some, says so with it.

**Experimental controls** (for running experiments with the simulator; at their defaults they change nothing)
- `killerGain` (0 to 1, default 1): the share of an eaten cell's mass that its killer receives. The prey is always removed and the rest disappears. Your own cells merging is not eating and is unaffected.
- `meanPartnershipSeconds` (default `Infinity`): with a finite value, each player is separated at random moments, with exponentially distributed waits of this mean. A separation moves the player to a free random place and gives it a new opaque id, keeping its mass, so whatever others believed about the old id is about nobody.

**Food**
- The arena is a 10 × 10 grid of patches. Each patch regrows 1-mass pellets according to its own stock (capacity 30): an emptied patch regrows slowly, a half-full one fastest, and a small seed rate stops any patch dying for good. Stripping a patch hurts everyone who feeds there.

**Upkeep**
- Each player loses `0.00005 · M^1.5` mass per second, where `M` is their total mass across all cells. It grows faster than mass and is charged per player, so splitting yourself doesn't help, but two players holding 500 each pay about 29% less than one holding 1000. Mass held by a partner therefore saves upkeep; a gift is how it gets there, and the partner can keep the mass or get eaten. Upkeep also caps blob size in a world that never ends.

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

Events each have a `type`: `eject` and `split` (`owner`, `x`, `y`, `angle`); `absorbed` (`owner`'s ejected pellet was absorbed by `by`; also `mass`); `eaten` (`owner` was eaten by `by`).

The engine reports raw observations only, never labels such as "threat" or "ally". Inference, Bayesian updating included, is your code. `print()` output is captured (the first 10 lines of each call, the last 50 of a life) and shown in the editor and the post-mortem.

Limits: Python 3.14 (bundled with Pyodide), no third-party packages; imports limited to `math`, `statistics`, `collections`, `itertools`, `functools`, `heapq`, `bisect`; no file, network or process access; 20 KB source; 10 ms per call. A call that overruns or raises is skipped (the blob keeps its last move); 20 in a row remove the blob. The module is run again on every call, so only `mem` survives from one call to the next.

The full reference is [`docs/strategy-api.md`](docs/strategy-api.md), also on the website under **Docs → Writing a strategy**.

A minimal Bayesian giver: keep a Beta(a, b) belief per neighbour that they repay a gift, update it with Bayes' rule, and give only while the expected value is positive. (`examples/bayes_trader.py` is the fuller version, which also learns what to expect from strangers.)

```python
import math

NAME = "Bayes Trader"

COST = 12       # mass paid per gift (the eject cost)
GIFT = 24       # what a gift is worth to a different player who absorbs it
BENEFIT = 36    # what a repaid gift is worth to us (our own assumption)
WINDOW = 20     # seconds we wait for a repayment
COOLDOWN = 5    # the engine lets us eject once per this many seconds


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
    after = 1.2 * (me.mass - COST)   # a gift must not leave the receiver able to eat us
    partners = [b for b in view.blobs
                if b.mass + GIFT < after and b.owner not in waiting and p(b.owner) * BENEFIT > COST]
    if partners and me.mass > 200 and view.t - mem.get("last_gift", -1e9) > COOLDOWN:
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
| `/lab` | **Lab**: the results of the reciprocity experiment, for everyone and read-only (see [Experiments](#experiments)). A map of how much a killer gains against how long partnerships last. It opens coloured by reciprocity survival (the TFT share), can be coloured by another metric instead, or can cut each cell into a band for every strategy's share, with the predicted boundary on request. Click a cell, or two, for the strategies' shares over the generations, how partnerships ended, how long they lasted and where income came from. It follows a sweep while it runs, keeps its state in the address, and exports SVG, PNG and CSV. |
| `/lives`, `/lives/:id` | Your past lives, and the post-mortem (owner only): killer, mass chart, last 30 s on a map, final `mem`, `print()` output. |
| `/docs/rules`, `/docs/strategy-api`, `/docs/concepts` | Rules, the API reference and the game-theory concepts. |
| `/docs/examples`, `/docs/examples/:slug` | The example strategies. Each card shows a summary, the concepts it illustrates and a level; each opens to the full source with **Copy**, **Open in editor** and a "what to try" note. |
| `/login`, `/register`, `/account` | Accounts, and your API token for uploads from the command line. |

Docs are Markdown files in `docs/`, and numbers in them are `{{tokens}}` that the server fills in from `shared/config.js` when it serves them (a test fails on an unknown token). The exception is [`docs/experiment.md`](docs/experiment.md), which the website does not serve: its parameter tables are written out, and a test in `experiments/` fails if any differs from the config or if a setting is missing from them. Examples are `.py` files in `examples/`, each starting with a docstring (title, `summary:`, `concepts:`, `level:`, `try:`) that its card is built from. The same files run as house bots, and `npm test` validates and plays every example, so the docs can't rot.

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
| Superlinear upkeep, charged per player | A second return on a gift: you cut upkeep by holding mass in someone else's blob. It also caps blob size, which stops gift income from growing for ever. |
| A gift costs 12 and is worth 24 to someone else; one eject per 5 s | Giving is a prisoner's dilemma: temptation 24 > reward 12 > punishment 0 > sucker −12, and 2R > T + S. Mutual giving beats mutual refusal, and taking beats giving, so reciprocity and trust matter. Feeding yourself returns only 10 of the 12, so there is no way around it, and the cooldown stops a pair from minting mass without limit. |
| Opaque per-life ids, no names visible to strategies | Reputation is earned by behaviour and reset by death (a fresh identity costs you your mass). No chat or team tags, so alliances stay implicit. |
| Strategy locked for the life, leaderboard hidden from blobs | Commitment: blobs act strictly by their rules. Humans adapt only between lives, which is the outer best-response loop. |
| Raw events, `mem` and a seeded `rng` | Any learning rule can be written (Bayesian updating, bandits, regret matching) without the engine labelling anyone friend or foe. |
| 1.2× eating rule; vision grows and speed falls with size | Predator-prey and pursuit-evasion, plus balance-of-power pressure against the biggest blob. |
| Food regrowth depends on stock | Commons problem: overgrazing hurts everyone, and territories can emerge. |
| A world that never ends | Indefinite horizon: no last round to unravel cooperation; death is the only stopping rule. |
| All numbers in one versioned config | A mechanism-design lab: change one rule and watch the population respond. Each life records the config version. |

### What the examples do together (early observations)

From a few headless runs of `server/scripts/simulate.js`: every example with 3 copies each (30 blobs), 10 simulated minutes, seeds 1 to 3, unless a bullet says otherwise. These are observations, not tuning, and they were re-measured after gifts became a prisoner's dilemma (a gift costs 12 and is worth 24 to the receiver); earlier versions of this section described the old rule, where a gift lost 17% of its mass:

- Predation works as designed: the Wanderer control lasts 27 to 41 s on average and was eaten 30 to 53 times in 10 minutes. The kills are spread out: Hunter, Resident and Hunting Friendly Tit For Tat took about half of them between them (28 of 61, 15 of 33 and 28 of 55 kills), and in two of the three runs every other strategy ate at least one (Patch Bandit ate none in the second). Every strategy that looks at its surroundings out-grows it (mean mass 142 to 185 for the Wanderer, 469 to 821 for the rest).
- **Cooperation happens, and no longer costs the pair anything, but nobody is reliably ahead.** In the full mix only Bayes Trader, Kingmaker, Tit For Tat and Hunting Friendly Tit For Tat give anything (6 to 138 gifts a run each). Tit For Tat gives only after it is given something, so it is fed by the friendly openers: it and Bayes Trader traded 600 to 816 mass each way in two runs (25 to 34 gifts), and it and Hunting Friendly Tit For Tat 1,056 each way in the third. Tit For Tat finished heaviest of the ten in two runs (mean mass 821 and 799) and eighth in the other (646); the Free Rider finished seventh, third and second (689, 734 and 793). In three runs of 15 blobs (5 each of Hunting Friendly Tit For Tat, Bayes Trader and Forager) the first two traded 192 to 936 mass each way. Hunting Friendly Tit For Tat finished heaviest in two of them (749 and 751 against the Forager's 704 and 708) and behind the Forager in the third (653 against 731), and Bayes Trader finished lightest in all three (510 to 628). Against 8 Free Riders, 8 copies put 504 to 600 mass into Free Riders' hands in 600 s (some of it stray pellets that missed their target and were picked up later), against 3,456 to 4,320 among themselves, and the Free Riders still finished heavier in all three runs (mean mass 716 to 759 against 579 to 684). In runs of 12 copies every death (14, 11 and 12 in 600 s) was one copy eating another: a copy hunts any copy that is 20% lighter, however many gifts they traded. Three runs of each mix are anecdote, not a result.
- The commons effect is small in this crowd: a Resident that never rests finished between 2 mass heavier and 98 lighter than one that does (mean mass 611 to 692 against 595 to 640, with three extra copies of the never-resting variant, same three seeds).

## Experiments

The game is also a lab. [`experiments/`](experiments) puts five strategies in a population and lets selection act on them over many generations in the game's own engine: **ALLC** always gives and never eats, **ALLD** never gives and never eats, **TFT** opens with a gift and then repays gifts one for one, **BETRAYER** is TFT that also eats a trading partner once it is heavy enough, and **PREDATOR** never gives and eats anyone it is heavy enough to eat. A sweep varies the two controls of the rules, **how much a killer gains** from what it eats (`killerGain`) and **how long partnerships last** (`meanPartnershipSeconds`), over a grid of cells with many seeds each, and measures where reciprocity survives: the mean share of TFT over the last quarter of the generations, with a 95% bootstrap interval across seeds (from 5 seeds on; with fewer, the range of the seeds, labelled min-max), against the neutral baseline of one fifth. [`docs/experiment.md`](docs/experiment.md) is the full description in the ODD protocol, with every parameter and every assumption that could bias a result. It reports no results, and neither does the lab page.

```bash
npm run lab -- sweep --preset smoke      # 8 short runs: a check that the pipeline works, not a result
npm run lab -- sweep --preset pilot      # 3 x 2 cells (killerGain 0, 0.05, 1; partnerships 15 and 240 s), 10 seeds, 100 generations
npm run lab -- sweep --preset full       # 5 x 5 cells, 30 seeds, 200 generations
npm run lab -- sweep --preset longterm   # 2 cells (killerGain 0 and 1, partnerships of 2,400 s), 10 seeds, 100 generations
npm run lab -- status                    # how far each sweep has got
npm run lab -- report --format table     # every cell's numbers (or --format json, csv)
npm run lab -- sweep --name off --killing off --killer-gain 0 --mean-partnership 2400 --seeds 20 --generations 100   # settings of a whole sweep: --killing, --starting-shares, --gift-benefit
npm run lab -- compare --names off,longterm --out data/off   # cells of several sweeps, seed by seed: a figure and two CSV files
npm run lab -- bench                     # time a few generations here and estimate how long each preset takes
npm start                                # then open http://localhost:3737/lab
```

- A sweep is **resumable**: stop it with Ctrl-C and run the same command again. Seeds run in parallel processes (`--procs`; by default two fewer than the logical cores, though more processes than physical cores adds little). A sweep is named (`--name`, by default the preset's), and the same name with a different configuration is refused.
- The results go to a SQLite file of their own, `data/lab.db` (`LAB_DB_PATH`, or `--db`). Every run keeps the full configuration it was run with, a hash of it, its seed and the git commit, so **run the real sweeps from a committed working tree**.
- `/lab` reads the same file, read-only, through `GET /api/lab/...` (below), and follows a sweep that is running. Without a file it says how to make one.
- The admin can also start, watch and stop a sweep from the page ("Run an experiment"), through the three `/api/admin/lab/...` routes. The server never runs a sweep itself: it starts `experiments/src/runner.js` as a process of its own, at a lower priority than the arena, and only one sweep runs at a time on a results file (a lock file, `<results file>.lock`, says who holds it, from the website or the command line). A sweep started from the page stops when the server stops, and the page can take it up again; one started on the command line can only be stopped there. The website's limits (seeds, generations, total work) are `EXPERIMENT.control`; the command line has none.
- How long it takes: on the laptop it was developed on (8 cores, 16 threads, 14 processes at once) the `full` sweep took 10.8 hours: 150,000 generations, 3.9 a second in all. A generation took 7.1 s at the start of a run and about 3.5 s once the first five or so were over, and the longer the partnerships the more it took: 2.7 s at *L* = 15 s, 3.4 s at 60 s and 4.7 s at 240 s, whatever the killerGain (within 5%). Worked out from those times, `pilot` takes 30 to 35 minutes (60 runs of 5 to 8 minutes each) and `longterm` about 16 (20 runs of about 8 minutes each, 14 at a time, so in two rounds), if a generation at *L* = 2,400 s costs what one at 240 s does, which has not been measured. `bench` times only the populations a run starts with, where a generation costs the most, so it says longer than a sweep takes (22 hours for `full`). A generation stores about 0.3 KB, which makes about 2 MB for `pilot`, 0.6 MB for `longterm` and 46 MB for `full`. Run `bench` for your own machine.
- Every number the experiment uses is in `EXPERIMENT` in [`shared/config.js`](shared/config.js), and changing one starts a new configuration, so it needs a new sweep name.

## Architecture

```
.
├── package.json              npm workspaces; the root scripts run everything
├── shared/config.js          every number in the rules (hashed into a config version stored with each life) and in the experiment
├── engine/                   the simulation: pure, deterministic, no I/O
├── experiments/              the reciprocity experiment: strategies, evolution loop, sweep runner, statistics, the `lab` command
├── server/
│   ├── src/                  Express API, WebSocket, accounts, SQLite, the game host
│   │   ├── sim/              the tick loop (worker thread) and the lockstep runner
│   │   └── sandbox/          Pyodide sandbox: harness.py, child.js, watchdog.js, pool.js
│   ├── scripts/simulate.js   headless runs for tuning (below)
│   └── test/                 API, game-flow, sandbox, docs and example tests
├── web/                      React + Vite
├── docs/                     Markdown pages shown on the website
└── examples/                 example strategies (.py)
```

- **Engine**: plain JavaScript (ES modules) with a fixed timestep and a seeded PRNG, so the same inputs give the same world. That makes unit tests and, later, replays possible.
- **Experiments**: plain JavaScript like the engine, and the only part that writes the lab's results. The five strategies are functions of the same view a Python strategy is given (in JavaScript, not through the sandbox), a generation is a fresh engine world, and a sweep plays each (cell, seed) in its own process, storing every generation together with a checkpoint in a SQLite file of its own. The server's `/api/lab` and the `/lab` page only read that file.
- **Server**: Node.js 24+. The main thread handles HTTP, WebSocket fan-out, accounts and SQLite. The tick loop runs in a worker thread so that traffic never waits on it. Every 4th tick the worker builds a view per blob, hands the calls to a pool of sandbox processes and applies each action when its result arrives. A result that comes back too late is dropped and the blob keeps its last move. Snapshots go to every connected viewer at 10 Hz as deltas; the host also keeps the current picture, so a viewer who connects is sent the whole field once, on its own, and then follows the deltas.
- **Database**: SQLite through Node's built-in `node:sqlite` (no native add-ons). Tables: `accounts` (with the `is_admin` flag), `sessions`, `strategies` (immutable versions), `lives` (strategy, config version, spawn and death time, peak mass, kills, killer, final `mem`, `print()` output, last 30 s trace), `config_versions` and `settings` (the saved bot mix). Leaderboards are queries over `lives`. World state is in memory, so a server restart ends all current lives (recorded as `restart`).
- **Web**: React + Vite, a canvas renderer that interpolates snapshots, and a CodeMirror editor. Names, handles and strategy text are always rendered as text, never HTML.
- **Accounts**: handle + password (scrypt), a session cookie (`HttpOnly`, `SameSite=Lax`, stored hashed, 30 days), and an API token that can only upload strategies. The first account registered is the admin; the admin routes need the login cookie (never a token) and check the flag on every request. State-changing requests and WebSocket upgrades from another origin are refused. Rate limits cover registration, login (per address and per handle), uploads, validation and spawns.

### HTTP API

JSON everywhere. "Session" means the browser's login cookie.

| Endpoint | Auth | |
|---|---|---|
| `GET /api/config`, `/api/status`, `/api/docs`, `/api/examples` | none | Rules and config version; health and load; doc pages; example strategies |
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
| `GET /api/lab/sweeps` | none | The experiment's sweeps, newest first, each with its progress, and the page's polling settings. `{"available": false, "problem": ...}` when there is no results file, or it is empty, old or unreadable |
| `GET /api/lab/sweeps/:ref`, `.../progress`, `.../cell?killerGain=&meanPartnership=` | none | One sweep (`:ref` is its name or numeric id): every cell's metrics with intervals, every strategy's share (`tailShares`, by name) and the prediction's numbers; how far it has got; the history and mechanisms of one cell (`meanPartnership=never` for no separation). GET only, read from the lab's own file in a worker thread, rate limited |
| `GET /api/admin/dashboard?window=5m\|15m\|1h` | admin | A row of figures per strategy for the window (default `15m`), the arena's load and the bot mix. `401` without a login or with an API token, `403` for any account but the admin |
| `PUT /api/admin/bots` | admin | `{"mix": {"hunter": 10, "forager": 5}}` replaces the whole bot mix. `200` with the bots as they are now; `422` for a count that isn't a whole number, an example that doesn't exist, or more than 200 bots |
| `PUT /api/admin/bots/:slug` | admin | `{"count": 3}` sets one example's count and leaves the others. `404` for an unknown example, `422` for a bad count |
| `GET /api/admin/lab/runner` | admin | Whether a sweep is running from here (`state`: `idle`, `starting`, `running`, `stopping`, or `external` when one started on the command line holds the results file), which, how the last one ended, the last lines of its output, and what a start may ask for: the presets as they will run, the grid, the limits and the machine's cores |
| `POST /api/admin/lab/start` | admin | Start a sweep in a process of its own: `{"preset": "pilot"}`, any of `name`, `axes`, `seeds`, `generations` and `procs` to change what the preset gives (or to start without one), or `{"resume": "name"}` to take a stopped sweep up again. `202` once the runner has begun; `422` for a request outside the limits (`field` says which part); `409` while another sweep runs, from here or from the command line. Same-origin only, and 30 an hour |
| `POST /api/admin/lab/stop` | admin | Ask the running sweep to stop. Each run keeps what it has stored, so it can be taken up again; `409` for one started on the command line, which only Ctrl-C there stops |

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
npm test        # 600 tests, about 2 min: the engine, the experiment, sandbox, API, admin, game flow, docs, every example and the lab page's logic
npm run lab -- sweep --preset smoke   # the reciprocity experiment (see Experiments)
```

For development open http://localhost:5173: Vite proxies `/api` and `/ws` to the server. If you change the port, set `PORT` for `npm run dev` as well, for example `PORT=4000 npm run dev`.

| Variable | Default | Meaning |
|---|---|---|
| `PORT` | `3737` | HTTP and WebSocket port |
| `BIND_ADDRESS` | `127.0.0.1` | which address to listen on. The default accepts connections from this machine only. `0.0.0.0` accepts them from the network (needed inside a container); the server then logs a warning, because anyone who can reach it can register and upload code |
| `DB_PATH` | `data/arena.db` | SQLite file, created on first run |
| `LAB_DB_PATH` | `data/lab.db` | the experiment's results, which `npm run lab` writes and the server reads, read-only. The server starts without it, and `/lab` then says how to make one |
| `HOUSE_BOTS` | `20` | the house bots: a number (`0` for an empty arena), or a list of examples with counts such as `hunter:10,forager:5`. Setting it replaces the mix that the admin saved; unset, the saved mix is used, or 20 on a new database. See below. `npm start -- --bots ...` sets the same thing |
| `SANDBOX_PROCS` | `min(4, cores - 1)` | strategy sandbox processes for the arena; each uses about 190 MB (plus one more for upload checks) |
| `TRUST_PROXY` | off | number of reverse proxies in front of the server (`1` for the usual one), so that rate limits and the per-address WebSocket cap see real client addresses and cookies are `Secure` over HTTPS |
| `REGISTER_LIMIT` | `30` | sign-ups per address per hour |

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

### Deploying

Run it behind a reverse proxy on the same machine that terminates HTTPS and forwards WebSockets (the proxy talks to `127.0.0.1`, which is what the default bind accepts), set `TRUST_PROXY=1`, keep `data/` on a persistent disk, and run the whole thing in a container as described above. Inside a container set `BIND_ADDRESS=0.0.0.0` and publish the port only to the proxy (for example `-p 127.0.0.1:3737:3737`), not to the world. Size memory for about 190 MB per sandbox process plus the server. A single server process is the design: world state lives in memory. Register your own account first, before the server can be reached by anyone else: the first account on a new database is the admin.

## Not in v1

- Communication: a cheap-talk "beacon" channel, a public world signal.
- Strategies reading each other's source; publishing strategies to other players.
- An alliance overlay (who-fed-whom graph) and counterfactual replays.
- More than one world (so capacity is capped per world), and a mobile UI.
- Password reset, e-mail, more than one admin (or handing the role over from the website), and pruning old lives from the database.

Known limits: every number above is a first guess, only lightly tuned with headless runs; one person can run several accounts; see the sandbox caveats. The 10 ms call limit is wall-clock time, so a machine with every core busy makes calls run late: the heaviest example, Patch Bandit, takes about 1 ms when the machine is idle and took 7.7 ms when it wasn't. A late call is skipped and the blob keeps its last move; only 20 in a row remove it. Run the server on a machine with spare cores, or raise `strategy.maxCallMs` in `shared/config.js`.
