# The evolution experiment

This document describes the experiment that the `experiments/` workspace runs and the `/lab` page shows. It follows the ODD protocol (Overview, Design concepts, Details) for describing agent-based models, so that someone who has not read the code can tell what was simulated, and so that a result can be repeated. The sections after the protocol say how to run it, where the results go, what it costs, and which of its choices could bias a result.

**Where things stand.** The code, its tests and a smoke run (4 cells, 2 seeds, 5 generations, which only shows that the pieces fit together) exist. **The pilot and the full sweep have not been run, so there are no results, and nothing here or on the `/lab` page says what the answer is.** The page only draws what is in the database.

## The question

> We vary how much a killer gains and how long partnerships last, and map where reciprocity survives.

- *How much a killer gains* is `killerGain`: when a player eats another, it gets this fraction (0 to 1) of the eaten cell's mass; the cell is gone either way.
- *How long partnerships last* is `meanPartnershipSeconds`: each player separates from everyone it knows, at random, after a wait with this mean.
- *Reciprocity* is the strategy **TFT**, in a population of four strategies that evolve. *Survives* is measured as TFT's share of the population over the last quarter of the generations (reciprocity survival), compared with the neutral share of 0.25 (every strategy equally common).

The experiment also checks a prediction: cooperation should survive where the probability *w* that a partnership continues to another exchange is above a threshold that depends on what a betrayer gains. The map can draw where that prediction says the boundary is, next to what happened.

- [1. Overview](#1-overview)
- [2. Design concepts](#2-design-concepts)
- [3. Details](#3-details)
- [4. Parameters](#4-parameters)
- [5. Running a sweep](#5-running-a-sweep)
- [6. The results database](#6-the-results-database)
- [7. The server and the /lab page](#7-the-server-and-the-lab-page)
- [8. Cost: benchmarks and runtime estimates](#8-cost-benchmarks-and-runtime-estimates)
- [9. Assumptions and risks to the results](#9-assumptions-and-risks-to-the-results)
- [10. Tests, and what to settle before the full run](#10-tests-and-what-to-settle-before-the-full-run)

---

## 1. Overview

### 1.1 Purpose and patterns

The model asks when reciprocity, giving a gift and giving one back, can persist in a population of competing strategies when one of them is willing to eat its trading partners. It is meant to show:

- how the share of each strategy changes over generations, in each combination of killer's gain and partnership length;
- whether the shares end where the continuation-probability prediction says (reciprocity common where *w* is above the threshold, rare where it is below);
- what the partnerships look like: how many exchanges they have, how they end, how long they last, how much of what players gain comes from gifts.

These are the patterns that the model is judged by. It is not calibrated to any real system.

### 1.2 Entities, state variables and scales

**Players** (100 in every generation). Each is one blob in the arena, a single cell to start with, which may in principle split but the four strategies never do. A player has:

- a strategy, one of **ALLC**, **ALLD**, **TFT**, **BETRAYER** (fixed for the player's life);
- mass (starts at `lab.startMass`), a position, a velocity, an opaque public id (`pub`) that others see and that *changes whenever the player separates*, and cooldowns (`ejectReady`, the next time it may eject);
- the list of owner ids it will not eat (`spare`);
- an income account: mass gained from foraging, from gifts, from its own pellets taken back, and from eating players;
- a **brain**: for each other owner id, how many gifts it has given and got, how many it owes, since when, and so on (the *book*), plus whom it is sulking at, whom it is chasing, and when it last gave. It starts empty in every generation and is discarded with the player.

**Pellets**: food (mass 1, in patches), and ejected pellets, which carry the gift (`giftBenefit` to a different player, `eject.pelletMass` back to the player that ejected it) and the id its owner had when it was thrown.

**The arena**: a walled 3000 by 3000 square with a 10 by 10 grid of food patches that regrow.

**Partnerships** are not entities of the model but a property that the observer reads off what the players did (see [3.4](#34-submodels)): two players that have each given the other a gift.

**Scales**

| | |
|---|---|
| Time step | one tick, 1/20 s (`tickRate`); strategies decide every 4th tick |
| A generation | `lab.generationSeconds` = 300 s, which is 6,000 ticks and 1,500 decisions per player |
| A run | `generations` generations in a row from one seed and one cell: 5 (smoke), 50 (pilot), 200 (full) |
| A cell | one pair (`killerGain`, `meanPartnershipSeconds`) of the grid: `lab.grid` has 5 by 5 = 25 |
| A sweep | a set of cells, each run for the same seeds 1 to *S*: 4 cells or 25, and 2, 10 or 30 seeds |
| Space | 3000 by 3000 arena units; a cell of mass 100 has radius 20 and speed 120 units/s |

### 1.3 Process overview and scheduling

One **generation** (`runGeneration` in `experiments/src/evolution.js`):

1. A new world is made from the generation's seeds. Every player is given the same mass at a random place, with an empty brain. Strategies are dealt out to the places in random order.
2. For 6,000 ticks: on every 4th tick each living player's brain looks at its view and decides (where to move, whether to throw a gift, whom not to eat), all on the same snapshot; then the world advances one tick (below). Nobody respawns.
3. The observer follows along and, at the end, summarises the generation: counts, fitness, kills, gifts, income, partnerships.
4. Fitness of each player is its mass averaged over all 6,000 ticks, counting 0 from the moment it dies.
5. **Selection and mutation** make the next generation's 100 players (see [3.4](#34-submodels)). Only the number of each strategy is handed on: nothing else (mass, positions, memory) is.

The world's tick (the engine, `engine/src/world.js`) does, in this order: apply the actions chosen on the last decision, move cells, move pellets, push apart or merge a player's own cells, resolve eating (cells in order of mass, heaviest first: each takes the pellets it touches, then the cells it can eat), regrow food, charge upkeep, record statistics, deliver events, and then, if `meanPartnershipSeconds` is finite, separate the players whose clock has run out.

A **run** is the generations in a row, starting from the equal split. A **sweep** is every run of every cell and seed. Runs are independent of each other and are played in parallel in worker processes.

---

## 2. Design concepts

**Basic principles.** Evolutionary game theory of the repeated prisoner's dilemma. A gift costs the giver `giftCost` (12) and is worth `giftBenefit` (24) to a different player who absorbs it, so the payoffs are temptation 24 (take, give nothing), reward 12 (both give), punishment 0, sucker −12 (the `docs/rules.md` page has the full rule). A partnership is a repeated game with an uncertain end, and reciprocity can only pay if the chance of another exchange is high enough (Axelrod's "shadow of the future"). The twist is the killer: a player that is much heavier than its partner can eat it, and what that is worth is set by `killerGain`. Selection is a finite-population Wright–Fisher process: parents are drawn in proportion to fitness, with a small rate of mutation.

**Emergence.** What is imposed: the four rules of play, the physics of the arena, the generation length, the selection rule and the two controls. What is not: the shares of the strategies over the generations, how many partnerships form, how many exchanges they last, how they end, how much of the players' income is gifts, and whether anyone is betrayed.

**Adaptation.** Within a generation a player does not change its rules. Its behaviour depends on what has happened to it (who gave it what, who it is sulking at), which is state, not adaptation. The population adapts between generations, by selection.

**Objectives.** The players do not optimise anything that is written down; a strategy is a fixed rule. The selection criterion is fitness, which is time-averaged mass. The shared foraging rule goes for the most mass per unit distance among the pellets that are safe to take.

**Learning.** None, by the players. A brain keeps a book of the gifts that have passed between it and each other id, and forgets it all at the end of the generation. The population changes only through selection and mutation.

**Prediction.** Throwing a pellet and chasing a victim aim at where the target will be, from its velocity (looking ahead at most `lab.behaviour.maxLeadSeconds`). Fleeing looks ahead `fleeLookaheadSeconds` to find a way that does not run into a wall. There is no forecasting of what others will do.

**Sensing.** Exactly what an uploaded strategy gets (see `docs/strategy-api.md`): the cells and pellets within the vision of any of its cells (the nearest `vision.maxBlobs` cells and `vision.maxFood` pellets), with other players named only by their opaque owner id; the mass, position and velocity of each; its own state; and the events that concern it (a pellet of its own absorbed by somebody else, or a pellet of somebody else absorbed by it). Never another player's strategy, name or past. After a separation the id changes, so a former partner is a stranger.

**Interaction.** Direct: a gift is an ejected pellet that another player absorbs; and eating, which needs the eater to be at least `eat.massRatio` (1.2) times as heavy and to cover the other's centre. Indirect: players share the food patches, so one's foraging lowers what is there for others.

**Stochasticity.** Everything random is a function of the run's seed, with a separate stream for each purpose, so that the same seed, cell and starting counts always give the same generation:

| Stream | Decides |
|---|---|
| world | food regrowth and where food appears |
| layout | the places of the players and the order in which strategies are dealt to them |
| select | which parents are drawn, and which children mutate and to what |
| separation (one per player) | when a player separates and where it moves to (exponential waits) |
| bootstrap | the resamples in the summary (fixed by `lab.stats.seed`, so a report is identical each time) |

All but the bootstrap's are made from `hash32(seed, generation)` (the separation streams from the world's seed), so a generation can be replayed, and a stopped run continued, from the counts that the one before it handed on.

**Collectives.** Partnerships (pairs). They are defined by the observer from the gifts, and strategies do not read them; a brain has its own, similar notion, "a player that I have given to and that has given to me", which is how a TFT repays and how a BETRAYER chooses whom to eat (see [9](#9-assumptions-and-risks-to-the-results) for where the two differ).

**Observation.** After every generation the observer stores, for each strategy: how many played, mean fitness, deaths, kills, betrayals, gifts thrown and given and repaid, mass gained from each source, and player-seconds lived; and for the generation: separations, and for the partnerships how many ended in each way, their total duration and exchanges, and the counts that *w* is made of; and every partnership as a row (who, when, how many exchanges, how it ended). Everything the page shows is computed from these rows.

---

## 3. Details

### 3.1 Implementation details

- JavaScript (ES modules) on Node.js 24 or newer; no native add-ons. The world is the arena's own engine (`engine/`), which is pure and deterministic: no clock, no `Math.random`, no I/O. The strategies of the experiment are in-process JavaScript, not the Python sandbox that serves the arena (`experiments/src/strategies.js`, `behaviour.js`); the foraging, fleeing and aiming code is ported from the example strategies and reads every number from the config.
- `experiments/` holds the strategies, the evolution loop, the observer, the statistics, the SQLite store, the sweep runner and the command line. `server/src/lab*.js` serves the results, read only. `web/src/lab/` and `web/src/pages/LabPage.jsx` draw them.
- A sweep plays its runs in forked worker processes (one per hardware thread by default), each a whole run at a time, writing each generation to the database as soon as it is done.
- Reproducibility: a run is a function of its configuration, its seed and the code. The sweep stores the full configuration of every run, a hash of it, the git commit (and whether the tree had uncommitted changes) and the seed. The tests pin the engine to golden digests, check that a stopped and continued run is identical to an uninterrupted one, and that a report is the same whenever it is made.

### 3.2 Initialisation

- Generation 0 of every run has the equal split: `lab.population` ÷ the number of strategies, 25 each (if the population were not divisible, the first strategies in `lab.strategies` get the leftover players).
- Every generation: a new world with food patches half full (`food.initialFill`); each player starts with `lab.startMass` at a uniformly random place at least `spawn.margin` from the walls, with the spawn protection that every spawn has (`spawn.protectionSeconds`: for those first seconds nobody eats or is eaten) and an empty brain; each player's separation clock is drawn afresh from a stream of its own.
- Seeds are the whole numbers 1 to *S*, **the same in every cell**.

### 3.3 Input data

None. The only input is the configuration (`shared/config.js`) and the seed.

### 3.4 Submodels

#### The gift

An eject throws one pellet toward an angle. The giver pays `giftCost`. The pellet flies about 150 units and stops within `eject.travelSeconds`. Whoever touches it absorbs it: a *different* player gains `giftBenefit`; the player that threw it gets back only `eject.pelletMass`, which is below the cost, so feeding oneself loses mass. A player may eject once every `giftCooldown` seconds (`eject.cooldownSeconds` is a floor under that). A pellet that is absorbed by somebody else is the event that both the brains and the observer read as "a gift was given".

#### The two controls

- `killerGain` *g*: the eater of a cell gets *g* × its mass. The cell is removed either way. At 0 eating is pure harm to the victim.
- `meanPartnershipSeconds` *m*: each player has its own clock. It separates after a wait drawn from an exponential distribution with mean *m*, so the chance of parting in the next second never depends on what has happened. Separating moves the player (all of its cells, with its mass) to a free random spot, gives it a new public id, and draws the next wait. Whoever knew it now sees a stranger. A **pair** separates when either of the two does, so the mean time to a pair's separation is *m*/2, and the time between a *player's* separations is *m* (the page shows both the configured and the measured value).

#### The four strategies

All four forage, move, flee and aim with the same code (`behaviour.js`), keep the same books and read the same numbers from `lab.behaviour`. They differ only in two questions, whom to give to and whom to eat:

| Strategy | Gives to | Eats |
|---|---|---|
| **ALLC** | everyone it meets, whatever they did | nobody |
| **ALLD** | nobody | nobody |
| **TFT** | a stranger, as an opening gift (at most one every `openEverySeconds`, and `maxShots` tries per stranger); then one gift for each gift it is given (never more than `maxOwed` owed at a time) | nobody |
| **BETRAYER** | the same as TFT | a trading partner, as soon as it is `eat.massRatio` times as heavy; it does not give to the partner it is hunting |

Shared behaviour, in the order a brain decides:

1. *Flee* from any cell that could eat it (at least `eat.massRatio` times its mass) once that cell's edge is within `dangerDistance` of its centre, unless the threat is a partner in good standing (one it has given to and been given by, which has not left a gift of its own unanswered for longer than `patienceSeconds`). This trust is what a betrayer takes advantage of.
2. A BETRAYER picks a victim among its partners that it can eat, and gives up on one it cannot get closer to for `chaseSeconds` (then leaves it alone for `sulkSeconds`).
3. Give, if the strategy gives, it has at least `minGiveMass`, the cooldown has passed, and someone is in reach: first get within `reach` of the target, then throw, leading the target.
4. Otherwise chase the victim, or forage: the pellet with the most mass per unit of distance that is not inside a danger zone, or the middle of the arena if there is none.

Nobody eats by accident: every player is named in the `spare` list except a betrayer's chosen victim, so only betrayers ever eat, and only a partner.

#### Selection and mutation

When a generation ends, each of the next generation's `lab.population` players is made by choosing a parent from this generation with probability proportional to its fitness (uniformly if nobody has any) and taking the parent's strategy; then, with probability `lab.mutationRate`, the child takes a different strategy, chosen uniformly from the other three. Extinct strategies come back only by mutation.

#### Partnerships

`experiments/src/partnerships.js`. A pair of players has given each other a gift *a* and *b* times. The number of **exchanges** is min(*a*, *b*). The pair become **partners** when the first exchange completes (each has given the other a gift), and every time the count goes up that is another exchange. A partnership ends:

| Cause | When |
|---|---|
| `separation` | one of the two separates (the other now sees a stranger) |
| `betrayal` | one of the two eats the other while they are partners |
| `third_party` | somebody else eats one of the two |
| `inactivity` | no gift passes between them for `lab.partnership.inactivitySeconds` (counted as ending at the last gift) |
| `generation_end` | the generation is over while it goes on; the end is **censored** (not observed) |

After an end the pair starts again from nothing: it takes another gift each way to be partners again. A gift thrown by a player that has died or has separated since is still a gift, but there is nobody to be partners with.

#### Measures

Each measure is worked out for each run, then summarised over the runs (seeds) of a cell with a percentile bootstrap (resampling the runs with replacement, `lab.stats.bootstrapResamples` times, interval `lab.stats.confidence`). The seeds are the same in every cell, and the intervals are over seeds only.

| id | Meaning (for one run) |
|---|---|
| `share:ALLC`, `share:ALLD`, `share:TFT`, `share:BETRAYER` | the strategy's mean share of the population over the **window**. **`share:TFT` is reciprocity survival** |
| `gift_rate` | gifts given per player-minute lived, over the window |
| `betrayal_rate` | partners eaten per player-minute lived, over the window |
| `mean_fitness` | mean fitness of all players, over the window |
| `gift_income_share` | the share of all mass gained (foraging, gifts, own pellets, eating) that came from gifts, over the window |

The **window** is the last `lab.stats.survivalWindow` (a quarter) of the generations, rounded up: 2 of 5, 13 of 50 and 50 of 200 (generations 150 to 199). **Only complete runs count in the shares and rates**; the page says how many seeds that is in each cell.

#### The prediction: *w*, *M* and the threshold

*w* is the probability that a partnership goes on to another exchange. It is estimated from the partnerships in which **neither player is a BETRAYER** (a betrayer ends its partnership by eating, which is the very thing *w* is to be compared with). For each such partnership with *e* exchanges, *e* − 1 exchanges were followed by another, and if it ended before the generation did, one exchange was followed by its end. Over all of them:

> *w* = continuations ÷ (continuations + terminations)

This is the maximum-likelihood estimate of a geometric number of exchanges that is cut off at random. A partnership still going at the generation's end says nothing about its last exchange (it is censored), so that exchange is left out. Partnerships ended by a third party or by inactivity count as terminations; so do separations. The interval comes from resampling the runs of the cell.

*M* is the mean mass of the two partners at the moment of each exchange, in the same partnerships. For a betrayer with `killerGain` *g*, a partner is worth *g* × *M*.

**Where betraying pays more than cooperating.** Take a player that is offered a gift by a partner. If it cooperates, each round nets it *b* − *c* (benefit minus cost) and the partnership goes on with probability *w*, so the stream is worth (*b* − *c*) / (1 − *w*). If it betrays, it keeps the gift without repaying it, eats the partner and the partnership ends: *b* + *g* *M*. Cooperating is at least as good when

> *w* ≥ 1 − (*b* − *c*) / (*b* + *g* *M*)   (the **threshold**)

With *b* = 24 and *c* = 12 the threshold is 0.5 at *g* = 0 (the ordinary prisoner's-dilemma value, *c*/*b*) and rises toward 1 as *g* *M* grows. **The predicted boundary** is where *w* − threshold = 0, and the page can draw it (see below). Both *w* and *M* are *measured in each cell*, so the boundary is a check of internal consistency, not a prediction from the controls alone.

The pooling is over **every stored generation of every run in the cell, including runs that have not finished**, not over the window. That makes *w* and *M* stable estimates, and it is the first thing to look at if the observed shares and the boundary disagree (see [9](#9-assumptions-and-risks-to-the-results)).

---

## 4. Parameters

Every number is in `shared/config.js`; nothing in `experiments/`, `server/src/lab*.js` or `web/src/lab/` has a number of its own (what a gift costs, how long the cooldown is and how heavy a cell must be to eat another are read from the game's rules). The experiment's section is `lab`, which the arena does not read, and which is left out of the arena's config version (so changing it does not make a new version of the rules). The values below are checked against the config by a test, so this table cannot drift from it.

**What the experiment varies and what it holds fixed**

| Parameter | Value | |
|---|---|---|
| `lab.grid.killerGain` | `[0,0.25,0.5,0.75,1]` | the x axis of the map: `killerGain` |
| `lab.grid.meanPartnershipSeconds` | `[15,30,60,120,240]` | the y axis: `meanPartnershipSeconds` |
| `giftCost` | `12` | mass the giver pays (*c*) |
| `giftBenefit` | `24` | mass a different player gains (*b*) |
| `giftCooldown` | `5` | seconds between a player's ejects |
| `eject.pelletMass` | `10` | what the thrower gets back by absorbing its own pellet |
| `eject.cooldownSeconds` | `0.2` | the floor under the gift cooldown |
| `eat.massRatio` | `1.2` | a cell eats cells at most 1/1.2 of its mass |
| `killerGain` | `1` | the arena's default (swept by the experiment) |
| `meanPartnershipSeconds` | `Infinity` | the arena's default: never (swept by the experiment) |
| `tickRate` | `20` | ticks per second |
| `decisionEvery` | `4` | a strategy decides every 4th tick |
| `world.width` | `3000` | |
| `world.height` | `3000` | |
| `world.patches` | `10` | patches by patches food grid |
| `spawn.margin` | `150` | players start at least this far from the walls |
| `spawn.protectionSeconds` | `3` | at the start of a generation nobody eats or is eaten for this long |
| `food.initialFill` | `0.5` | how full the patches are at the start of a generation |

**The population and the evolution**

| Parameter | Value | |
|---|---|---|
| `lab.strategies` | `["ALLC","ALLD","TFT","BETRAYER"]` | the order everywhere |
| `lab.roles.reciprocator` | `TFT` | the strategy whose share is reciprocity survival |
| `lab.roles.betrayer` | `BETRAYER` | the strategy whose partnerships are left out of *w* |
| `lab.population` | `100` | players per generation |
| `lab.generationSeconds` | `300` | simulated seconds per generation |
| `lab.startMass` | `100` | every player's mass at the start of a generation |
| `lab.mutationRate` | `0.01` | chance that a child takes another strategy |

**Presets** (what `npm run lab -- run <preset>` plays; the cells are the whole grid, or its four corners)

| Parameter | Value | |
|---|---|---|
| `lab.presets.smoke.cells` | `corners` | a check that the parts work together |
| `lab.presets.smoke.seeds` | `2` | |
| `lab.presets.smoke.generations` | `5` | |
| `lab.presets.pilot.cells` | `corners` | a first look and a measure of the cost |
| `lab.presets.pilot.seeds` | `10` | |
| `lab.presets.pilot.generations` | `50` | |
| `lab.presets.full.cells` | `all` | the experiment |
| `lab.presets.full.seeds` | `30` | |
| `lab.presets.full.generations` | `200` | |

**Partnerships and statistics**

| Parameter | Value | |
|---|---|---|
| `lab.partnership.inactivitySeconds` | `60` | a partnership with no gift for this long has ended |
| `lab.stats.survivalWindow` | `0.25` | the last quarter of the generations counts |
| `lab.stats.bootstrapResamples` | `10000` | resamples of the seeds |
| `lab.stats.confidence` | `0.95` | |
| `lab.stats.seed` | `20240601` | the bootstrap's own random numbers |

**What the four strategies do** (arena units and seconds; the same for all four)

| Parameter | Value | |
|---|---|---|
| `lab.behaviour.dangerDistance` | `130` | flee from a cell that can eat us once its edge is this close to our centre |
| `lab.behaviour.fleeSoftening` | `30` | a threat pushes with 1 / (its edge distance + this) |
| `lab.behaviour.fleeLookaheadSeconds` | `1.5` | a direction is free if this many seconds of travel along it stay inside the arena |
| `lab.behaviour.fleeWallMargin` | `20` | and this far, plus our radius, from the walls |
| `lab.behaviour.fleeTurnRadians` | `0.5` | between the directions tried |
| `lab.behaviour.fleeDirections` | `12` | how many are tried before running straight away |
| `lab.behaviour.foodDetour` | `20` | a pellet is worth its mass / (its distance + this) |
| `lab.behaviour.reach` | `90` | throw a gift when the other cell's edge is this close |
| `lab.behaviour.giftRange` | `250` | look for somebody to give to only inside this distance |
| `lab.behaviour.openEverySeconds` | `8` | between opening gifts to strangers |
| `lab.behaviour.patienceSeconds` | `20` | how long a gift is waited for to be repaid, and a debt we owe is kept |
| `lab.behaviour.maxOwed` | `2` | gifts we owe one player, at most |
| `lab.behaviour.maxShots` | `2` | pellets thrown at one player for one gift before we let it go |
| `lab.behaviour.minGiveMass` | `100` | never give below this mass |
| `lab.behaviour.chaseSeconds` | `6` | give a chase up after this long without getting closer |
| `lab.behaviour.chaseProgress` | `5` | getting closer means at least this many units closer than ever before |
| `lab.behaviour.sulkSeconds` | `20` | and leave that player alone this long |
| `lab.behaviour.maxLeadSeconds` | `1.5` | aim at where a moving cell will be, looking ahead at most this long |

**How a sweep is run and shown** (none of these changes a result, so none is stored as part of what a sweep was made from, and changing one does not stop a sweep from being continued)

| Parameter | Value | |
|---|---|---|
| `lab.runner.heartbeatSeconds` | `2` | a sweep that is running says that it is alive this often |
| `lab.runner.staleSeconds` | `20` | one that has said nothing for this long is not being worked on |
| `lab.runner.graceSeconds` | `30` | workers asked to stop get this long to finish their generation |
| `lab.dashboard.pollSecondsWhileRunning` | `2` | how often the page asks how far a running sweep has got |
| `lab.dashboard.pollSecondsIdle` | `10` | and when it is not running |
| `lab.dashboard.sweepListSeconds` | `15` | how often the page asks which sweeps there are |
| `lab.dashboard.maxDutyCycle` | `0.2` | the most of one thread the server spends recomputing a running sweep's numbers |
| `lab.dashboard.requestTimeoutSeconds` | `120` | a request that has waited this long for the numbers is answered with an error |

---

## 5. Running a sweep

```bash
npm run lab -- presets                 # what each preset is, and how many generations it plays
npm run lab -- run smoke               # 4 cells x 2 seeds x 5 generations: a check, about half a minute
npm run lab -- status                  # the sweeps in the database and how far each has got
npm run lab -- report                  # a table of the latest sweep, cell by cell
npm run lab -- report --format csv     # or csv, or json
npm run lab -- run pilot               # 2,000 generations: see section 8 before starting it
npm run lab -- run full                # 150,000 generations: see section 8 before starting it
```

`npm run lab -- <command>` is `node experiments/src/cli.js <command>`. Options:

| Option | |
|---|---|
| `--db FILE` | the results database (default `data/lab.sqlite`, which git ignores) |
| `--name NAME` | the sweep's name (default: the preset's). Needed when `--seeds`, `--generations` or `--cells` change what the preset says, so that a changed plan cannot be mistaken for the preset |
| `--workers N` | worker processes (default: one per hardware thread; about 250 MB each) |
| `--seeds N`, `--generations N`, `--cells all\|corners` | replace what the preset says |
| `--allow-commit-change` | continue a sweep that another git commit started |
| `--sweep NAME`, `--format table\|csv\|json` | for `report` |

**Stopping and continuing.** Ctrl-C asks the workers to finish the generation they are playing and stop. Run the same command again to continue: each run resumes from the generation after the last one stored, and the result is identical to a run that was never stopped. A generation that was being played when a process was killed is simply played again. A sweep is **not** continued with another plan, another configuration or another git commit (the first two are errors; the commit needs `--allow-commit-change`), and only one process may work on a sweep at a time (it says so with a heartbeat).

**What is recorded.** A sweep stores its plan (the configuration, the cells, the seeds and the generations), a hash of it, the git commit and whether the tree had uncommitted changes. A run stores its own full configuration (the plan's with its cell's two numbers), a hash, the commit and its seed. If the tree is dirty the commit does not say what ran: the command says so, the page shows "+ uncommitted changes", and for a result that matters, commit first.

---

## 6. The results database

A SQLite file of its own (not the arena's database), in WAL mode, with schema version 1 (a file of another version is refused).

| Table | One row for |
|---|---|
| `sweeps` | a sweep: plan, hash, commit, axes, seeds, generations, population, and whether and since when a process is working on it |
| `runs` | one run (cell × seed): the cell's two numbers, the seed, its full configuration and hash, commit, how many generations are stored, status (`pending`, `running`, `complete`, `error`) |
| `generations` | one generation of a run: ticks played, the counts handed on, separations, how many partnerships ended each way, their total duration and exchanges, and what *w* and *M* are made of |
| `strategy_generations` | one strategy in one generation: count (the share is count ÷ population), fitness, deaths, kills, betrayals, gifts thrown, given and repaid, income by source, player-seconds lived |
| `partnerships` | every partnership: the two slots and strategies, start, end (ticks) and the cause |
| `causes` | the names of the five causes |

A generation is stored in one transaction, so a run is never half a generation. `report --format csv` gives one row per cell, with each measure's value and interval, *w* with its interval and its parts, *M*, the threshold, *w* − threshold, and how the partnerships ended.

---

## 7. The server and the /lab page

**The server** reads the database read only and never writes to it. The file is the one that `LAB_DB_PATH` names (`data/lab.sqlite` if it is not set); a missing file is an empty list, a damaged one is a 503 that says so, and a replaced file is picked up. The routes are public and GET only:

| Route | |
|---|---|
| `GET /api/lab/sweeps` | the sweeps and how far each has got |
| `GET /api/lab/sweeps/:id` | one sweep: its measures with units, and a summary of every cell. Carries `computedAt`, the time the cells' numbers were worked out |
| `GET /api/lab/sweeps/:id/progress` | just how far it has got (cheap; what the page polls) |
| `GET /api/lab/sweeps/:id/cells/:cell` | one cell in detail: every chart's series (mean, interval, and each run), the income, the configured and measured separation time |

The numbers are worked out in a worker thread of their own, so that the arena, which shares the server's main thread, never waits for them. What was worked out is kept until the sweep stores something new. A sweep that is being worked on stores something new every second or so, so for one that is running, numbers are worked out again no sooner than their cost allows `lab.dashboard.maxDutyCycle` of a thread (a quick one at once, a slow one every few seconds), and the answer says when its numbers were worked out. When the sweep stops being worked on, they are worked out again at once. A time that is infinite (a partnership length of "never") is sent as `null`.

**The page** (`/lab`, in the navigation bar) only reads. It shows:

- a **map** of the grid, killer's gain across and partnership length up, each square coloured by the chosen measure with its value and how many seeds it is made of (`n/N`); squares that still wait for seeds are hatched and say so. Shares and the gift income share have a **fixed colour scale from 0 to 1**, so that the same colour means the same share in every sweep; other measures take the range of what there is. The legend marks the neutral share (0.25). The palette is colour-blind-safe (viridis for the map, Okabe–Ito with dash patterns for categories);
- a **measure switch** (TFT share is the default; reciprocity survival), and a **predicted-boundary** toggle, which draws where *w* − threshold crosses zero, interpolated between the centres of neighbouring squares and only where all four squares around a point have a value (it says in words when there is no line to draw);
- **click, or Enter on a focused square**, for the detail of a cell: *w* with its interval, *M*, the threshold and *w* − threshold, the number and length of partnerships, how they ended, and five charts: strategy shares over the generations (mean, 95% band over seeds, each seed faint, the window shaded), how the partnerships ended, the measured partnership length against the configured one, gift and foraging income by strategy, and the gift share of income over the generations. **Pin** a cell to hold it beside another;
- a **sweep chooser** and a **live status** (generations stored, runs complete, rate, time left, workers) that follows a sweep that is running, and a note, while it runs, of when the figures are from;
- **export**: every chart and the map as CSV (the numbers), SVG and PNG. The state of the page (sweep, measure, cell, pin, boundary) is in the address, so a view can be shared.

The page has loading, empty and error states, and states no conclusion: where it describes the boundary it says only whether *w* − threshold is above or below zero in the squares that have a value.

---

## 8. Cost: benchmarks and runtime estimates

Measured on one machine (a laptop: AMD Ryzen 7 7730U, 8 cores and 16 threads, `powersave` governor, ordinary desktop programs open, 6 GB of memory free). They are measurements of this code on this machine, with a margin for what they do not cover.

**One generation in one process** costs 2.0 to 3.7 seconds of CPU at the start of a run (mean 2.6 s over the 25 cells; CPU time and wall time are the same), and the process holds about 280 MB. The cost depends on who is alive, because players that give, chase and flee cost more than ones that sit. By population mix (one process, seconds per generation): all ALLD about 1.1; mostly ALLD 1.3 to 2.4; the equal split 2.6 to 3.4; all TFT about 2.6; all ALLC about 3.0; all BETRAYER about 1.1. The mix evolves during a run, so what a run costs is not known beforehand.

**In parallel** (workers are processes, about 250 MB each; 16 workers on 8 cores share cores, so each runs slower than alone):

| Workers | Workload | Generations per second | Memory |
|---|---|---|---|
| 8 | all 25 cells × 2 seeds, generations 0 to 3 | 1.49 | 2.0 GB |
| 16 | all 25 cells × 2 seeds, generations 0 to 7 (three times) | 1.91 to 1.98 | 3.6 to 3.9 GB |
| 16 | the four corners × 4 seeds, generations 0 to 23 (twice) | 2.5 to 2.7 over the run: 1.6 to 2.1 in the first 45 s, **3.4 to 3.5 from about generation 8 to 20**, then the tail | 3.6 GB |

So the first generations of a run, which start from the equal split, cost about twice what the next ones do. Nothing is known yet about generations 20 to 200, which depend on the mix that evolves, and the pilot is the first place to see them.

| Preset | Generations | Estimate | Range |
|---|---|---|---|
| smoke | 40 | about 25 s (measured) | |
| **pilot** | 4 cells × 10 seeds × 50 = 2,000 | **about 10 to 15 minutes** | 7 to 20 |
| **full** | 25 cells × 30 seeds × 200 = 150,000 | **about 12 to 16 hours** | 6 to 21 |

How the estimate for the full sweep is made, per run of 200 generations on 16 workers: about 8 generations at 2 per second, then 192 at 3.5 per second if they cost what generations 8 to 20 cost (that is about 960 worker-seconds a run, and 750 runs over 16 workers is 12.5 hours; 15 or 16 hours allows for the tails and for a slower machine). If the population ends up mostly ALLD the later generations are cheaper (about 9 hours at 5 per second, and 5 or 6 if they are as cheap as an all-ALLD population), and if they stay as costly as the first it is about 21 hours.

Caveats: the estimates assume the machine is otherwise idle and keeps its clock (it ran at about 3.0 GHz throughout the measurements, which lasted a few minutes; a long run may be limited by temperature or power), and that 16 workers fit in memory (4 GB; use `--workers` if not). The last runs of a sweep run with fewer workers than cores. The sweep prints its own rate and time left, and the page shows them: check them against these numbers a few minutes into the pilot.

**Database.** A run of the four-corner benchmark stored about 1.6 KB per generation (594 KB for 384 generations, with 35 to 114 partnership rows per generation), so 150,000 generations would be about 0.25 GB. The number of partnership rows decides it, and could make it several times larger. Look at the size of `data/lab.sqlite` after the pilot and scale it.

**The server.** For a sweep of the full size (25 cells, 30 seeds, 200 generations; tested on made-up data of exactly that size) the numbers of the map take about 0.5 s to work out and those of one cell about 0.85 s, in the worker thread. The arena's thread is stalled for under 5 ms while they are worked out (measured; worked out in the same thread it was stalled for over a second).

---

## 9. Assumptions and risks to the results

None of these was tuned to produce a result (and none must be: a parameter that is changed after looking at a map, to make a strategy do better or worse, makes the map a statement about the choice). They are listed so that a result can be read with them in mind. The first group are the largest.

**Choices in the strategies**

- **Trust is naive.** Gifts are given without checking whether the receiver is heavy enough to eat the giver, and a partner in good standing is not fled from. This is intended (it is the trust that a betrayer exploits and what the threshold is about), but a TFT that kept away from heavier partners would be a different strategy, and the map says nothing about it.
- **`minGiveMass` (100)** means nobody gives below the starting mass, so a player that has fallen below it (through upkeep or gifts already given) stops giving until it has grown back. It binds only the three strategies that give.
- **Foraging with nothing in sight goes to the middle of the arena**, for all four. It raises encounters, and so gifts and kills, over what a random walk would give; it is the same for every strategy, but it affects the level of *w*.
- **ALLD is never eaten and never eats.** It cannot be a partner (a partnership needs a gift from each), so no betrayer eats it, and it takes the gifts of ALLC and the opening gifts of TFT and BETRAYER. When an ALLD separates, its new id is a stranger again and the others open with another gift, so short partnerships feed free riding more.
- **A BETRAYER eats whatever partner it can, at every `killerGain`**, including 0, where eating gains it nothing but still costs the victim (spite). Its behaviour is fixed, so it is not the best response to anything; the threshold describes when betraying *would* pay.

**Choices in the measurement**

- ***w* and *M* are pooled over all stored generations of all runs in a cell, including unfinished runs**, while the shares use finished runs and the last quarter of the generations. If the mix of strategies changes a lot over a run (it starts as an equal split), *w* describes the whole run and not the late state that the share describes. The page says what is pooled over.
- ***w* leaves out the partnerships of BETRAYERs** (their way of ending is the point of comparison), so it measures how long cooperation lasts when nobody betrays. It counts a separation, a third party's kill and the inactivity window as ends.
- ***w* leaves out the last exchange of a partnership that is still going at the end of the generation** (censored), because nothing is known of what became of it. That is right if what ends a partnership has no memory, as a separation (an exponential clock) has and a third party's kill nearly has; the 60 s inactivity window and the 5 s gift cooldown have a memory. So a bias of unknown size and sign is possible where many partnerships are cut off. How many are is in every cell's detail and in the CSV (`censored`, and the `generation_end` share of how partnerships ended): in the four-corner benchmark (generations 0 to 23) 2% of the partnerships were cut off where partnerships are short (15 s) and 8 to 10% where they are long (240 s). In the same data, partnerships that began in the second half of a generation, of which 27 to 32% were cut off in the 240 s cells, show a higher *w* than those that began in the first half (0.74 to 0.75 against 0.61 to 0.66); the same difference, smaller, is there in the 15 s cells, where only 4% were cut off (0.27 to 0.29 against 0.19 to 0.22). That could be the cut-off, or something that changes over a generation, and the data cannot say which. The `partnerships` table has what is needed to compare *w* by start time.
- ***M* is the mean mass of partners at exchanges, not of the victims** a betrayer actually eats, which can be lighter (a betrayer needs 1.2 times their mass). If they are, the threshold overstates what a betrayal gains, and the predicted boundary sits too far toward "betraying pays". Nothing here measures the mass of victims.
- **A betrayal is the eating of an *active* partner** (a partnership that has not ended). A BETRAYER's own notion of a partner is longer lived than the observer's (it lasts until separation), so after the 60 s inactivity window it can eat a former partner, which is counted as a kill but not as a betrayal, and the pair was already ended as `inactivity`.
- **The 60 s inactivity window**, and the rule that a pair starts again from nothing after any end, are definitions. A different window changes *w*, the number of partnerships and the share of them that count as betrayals.
- **Reciprocity survival is a share, not a yes or no.** This document does not say what share counts as "survived". Any cut-off must be chosen before the full sweep is looked at (see [10](#10-tests-and-what-to-settle-before-the-full-run)).
- **The fixed 0 to 1 colour scale** makes small differences in a share look alike (a share of 0.02 and 0.05 are both near the dark end). Read the numbers in the squares and the intervals.
- **The predicted boundary is drawn by linear interpolation between the centres of the squares**, which are evenly spaced in the killer's gain and in the logarithm of the partnership length (the grid doubles: 15, 30, 60, 120, 240). *w* − threshold need not be linear in either, so the line is a guide to the eye, not a measured location.

**Choices in the design**

- **A pair separates twice as fast as a player does.** The axis is the mean wait of each player; the pair parts, on average, after half of that (the page shows both).
- **Separation is a teleport** to a free random spot, which also moves a player away from the food patch it was in.
- **Equal start, then selection with 1% mutation per child**: about one mutant a generation. A strategy at 0 comes back only by mutation, so late shares near 0 reflect the balance of selection and mutation, and the 50-generation pilot has a window of only 13 generations, which may be before a steady state.
- **Fitness is mass averaged over the whole generation, with 0 after death**, so an early death costs a lot and a late one little.
- **Same seeds in every cell.** Seed *s* has the same food, places and selection draws in every cell, which makes cells comparable but also means that their intervals are not independent, and that a quirk of a seed shows in every cell.
- **The intervals are percentile bootstraps over seeds** (30 in the full sweep). They are approximate with so few seeds, and for a share that is 0 in every seed the interval is just [0, 0]. Generations within a run are not independent, and the window average is of correlated generations; only the seeds are treated as independent.
- **Generation cost depends on who is alive**, so the runtime estimate is a range.
- **A sweep from uncommitted code** is stamped with the commit it started from and a "dirty" flag; the commit does not identify what ran.

---

## 10. Tests, and what to settle before the full run

`npm test` runs every workspace:

- the engine: the rules, the two controls, and golden digests of whole runs (so that a change to the engine that changes any result is noticed);
- `experiments/`: each strategy's behaviour in small worlds, the evolution loop, that a run is reproducible and that a stopped and continued run equals an uninterrupted one, the partnership definitions (every cause), the estimators (against the definition, and against simulated data with a known *w*), the store, the sweep runner (parallel, stopped, continued, refusing a different plan), and the command line;
- `server/`: the read-only API (a missing, replaced or damaged database, a sweep that is running, the work in its own thread, a thread that dies, a request that waits too long), and the arena as before;
- `web/`: the pure parts of the page (layout of the map, the colours and their contrast, the scales, the boundary line, the formats, the exports).

The numbers in section 4 are checked against `shared/config.js` by `experiments/test/docs.test.js`.

**Before the full sweep, settle and write down:**

1. whether a cut-off for "reciprocity survived" is wanted, and what it is (or that the map is to be read as it is);
2. whether *w* should also be shown over the window only, next to the pooled value;
3. the result of the pilot's runtime and database size against the estimates in section 8;
4. the commit that the full sweep will run from, and that the tree is clean.
