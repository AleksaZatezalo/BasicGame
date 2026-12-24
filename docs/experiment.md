# The reciprocity experiment

> We vary how much a killer gains and how long partnerships last, and map where reciprocity survives.

This page describes the experiment in the ODD protocol (Overview, Design concepts, Details: Grimm et al. 2006, 2010, 2020), so that someone who has not read the code can say what was simulated, what was measured, and what could make a result misleading. **It reports no results.** The results are in the results file and on the website's `/lab` page, which writes no conclusions either: it shows numbers, intervals and the prediction side by side.

The tables under [Parameters](#parameters) are checked against `shared/config.js` by `npm test`, and every number of the experiment is in that file, so this page cannot drift from the code without a test failing.

## In short

- A population of 100 players, 20 of each of five strategies, plays one 300 s **generation** in the game's own engine, with no respawning. A player's **fitness** is its mass averaged over the generation. The next generation is sampled from this one in proportion to fitness, and each child has a 1% chance of being born as another strategy. This repeats for many generations.
- **ALLC** always gives and never eats. **ALLD** never gives and never eats. **TFT** opens with a gift to a stranger, then repays each gift it receives, and never eats. **BETRAYER** is TFT that also eats a trading partner once it is heavy enough. **PREDATOR** never gives and eats anyone it is heavy enough to eat. All five share one routine for foraging, moving and fleeing.
- Two controls change the game. **`killerGain`** (*g*, 0 to 1) is the share of an eaten player's mass that its killer receives. **`meanPartnershipSeconds`** (*L*) is the mean time before a player is *separated*: moved to a free random place under a new id, keeping its mass, so that everyone it traded with has lost it.
- A **sweep** runs a grid of (*g*, *L*) settings, each with several **seeds**. The result for a cell is **reciprocity survival**: the mean share of TFT over the last quarter of the generations, with a 95% bootstrap interval across seeds (or, from fewer than 5 seeds, their range, min-max), to be read against the neutral baseline of 0.20 (equal shares of five).
- The prediction it is compared with is that cooperation is sustained where *w* ≥ 1 − (*b* − *c*) / (*b* + *g M*), with *w* and *M* measured in the same simulation (see [7.10](#710-the-prediction-and-how-w-and-m-are-measured)).

```bash
npm run lab -- sweep --preset smoke     # 8 runs of 5 generations: a check that the pipeline works, not a result
npm run lab -- status                   # how far each sweep has got
npm run lab -- report --format table    # every cell's numbers
npm run lab -- compare --names a,b --out data/ab   # cells of several sweeps, seed by seed: a figure and two CSV files
npm run lab -- bench                    # time a few generations and estimate how long each preset takes
npm start                               # then open http://localhost:3737/lab
```

`--preset pilot` (*g* in 0, 0.05 and 1 against *L* of 15 and 240 seconds: 6 cells, 10 seeds, 100 generations) and `--preset full` (5 × 5 cells, 30 seeds, 200 generations) are the real ones. `--preset longterm` is a smaller sweep for partnerships much longer than the grid's: *g* = 0 (a kill gains nothing) and *g* = 1 (the plain game), each with *L* = 2,400 seconds, with the pilot's seeds and generations (2 cells, 2,000 generations). Stop a sweep with Ctrl-C and run the same command again to take it up where it stopped. The results are kept in `data/lab.db`, a file of their own (`LAB_DB_PATH` or `--db` to put it elsewhere), and the server reads the same file for the `/lab` page.

| Part of the model | Where it is |
|---|---|
| The game's rules and the two controls | `engine/src/world.js`, `shared/config.js` |
| The five strategies | `experiments/src/policy.js`, with the behaviours in `EXPERIMENT.strategies` |
| One generation, and fitness | `experiments/src/generation.js` |
| Selection and mutation | `experiments/src/population.js`, `evolution.js` |
| What is measured | `experiments/src/metrics.js` |
| The prediction | `experiments/src/theory.js` |
| Statistics and summaries | `experiments/src/stats.js`, `aggregate.js` |
| The settings of a whole sweep | `experiments/src/settings.js` |
| Comparing sweeps seed by seed | `experiments/src/compare.js` |
| Sweeps and the results file | `experiments/src/sweep.js`, `worker.js`, `store.js`, `cli.js` |
| Starting and stopping a sweep from the website | `experiments/src/request.js` (what a request may ask for), `runner.js` (the process that runs it), `lock.js` (one sweep at a time); `server/src/lab-runner.js` |
| The read-only API | `server/src/lab.js` |
| The dashboard | `web/src/pages/LabPage.jsx`, `web/src/lab/`, `web/src/components/lab/` |

## Overview

### 1. Purpose and patterns

**Purpose.** To see how the survival of reciprocal giving depends on two things that the theory of repeated games says matter: the temptation to eat a partner, and how long a partnership can be expected to last. The model is a test of mechanism. It is not calibrated to anything outside itself.

**The mechanism.** In this game giving is a prisoner's dilemma: a gift costs the giver *c* = 12 and is worth *b* = 24 to a different player, so temptation, reward, punishment and sucker are 24, 12, 0 and −12. A pair that trades gifts both gain *b* − *c* per exchange. A partner can also be eaten, and the killer receives a share *g* of the victim's mass *M*, plus the gift it has just been given. Reciprocity only pays if the partnership is likely to go on long enough for the future exchanges to outweigh that one-off take. *g* sets the size of the take. *L* sets how long the future lasts.

**The prediction.** If, after each exchange, another follows with probability *w*, then cooperating is worth (*b* − *c*) / (1 − *w*) and betraying *b* + *g M*, so cooperation is the better course when

*w* ≥ 1 − (*b* − *c*) / (*b* + *g M*).

This is a benchmark and not a derivation of the simulator: it has one partner at a time, no outside options, no chase before a kill, and no discounting, and *w* is one number where the simulation has many kinds of partnership (see [the limits](#assumptions-and-limits-that-could-bias-a-result)). With the default *b* and *c*, the right-hand side is:

| *g* | *M* = 100 | *M* = 300 |
|---|---|---|
| 0 | 0.500 | 0.500 |
| 0.25 | 0.755 | 0.879 |
| 0.5 | 0.838 | 0.931 |
| 0.75 | 0.879 | 0.952 |
| 1 | 0.903 | 0.963 |

(Players start at 100 mass.)

**Patterns the model is read for.**

1. *Reciprocity survival* over the (*g*, *L*) grid: the main output.
2. The sign of the margin, *w* less its threshold, in each cell, and so the line where it changes sign. The dashboard draws the line and lets the reader compare it with pattern 1. It does not say whether they agree.
3. The mechanisms behind a cell: the strategies' shares generation by generation, how partnerships ended, how long they lasted against how long they were set to last, and gift income against foraging income.
4. Patterns the implementation is tested to show, so that a result can be told from a fault: labels that behave alike are paid alike; free riders among givers take over when nothing else differs; a run that is stopped and resumed gives exactly the results of one that was not; everything measured agrees with the engine's own events.

**Reading the map.** TFT's share alone cannot tell "reciprocity survived" from "cooperation survived through ALLC", which gives to anyone and is not exploited unless someone is eating. BETRAYER also reciprocates but is counted on its own. Read the TFT share together with the cell's shares chart and the gift rate.

### 2. Entities, state variables and scales

**Individual (a player).** One cell of mass 100 at the start.

| State | Meaning |
|---|---|
| strategy label | ALLC, ALLD, TFT, BETRAYER or PREDATOR. Fixed for the generation, and inherited from the parent. |
| internal id, public id | The internal id never changes. The public id is an opaque string that others see and strategies use; a separation gives a new one. |
| mass, position, velocity | The cell's. Mass changes by foraging, gifts, being eaten, upkeep. |
| book | What a strategy remembers (at most 40 players): gifts given to and received from each, gifts it owes, when the last arrived, pellets thrown since, when an exchange last completed. Cleared at a separation. |
| eject-ready time | The 5 s cooldown between a player's ejects. |
| separation clock | When the player will next be separated (if *L* is finite). |
| protection | The first 3 s of a generation, when blobs neither eat nor get eaten. |
| fitness | The sum over ticks of the player's mass, divided by the number of ticks. |

**World.** A walled 3000 × 3000 arena with a 10 × 10 grid of food patches that regrow 1-mass pellets, and the pellets in flight or at rest that players have ejected.

**Population, run, cell, sweep.** A population is the list of 100 labels that plays a generation. A *run* is one seed in one cell: it plays all of its generations, one after another, from equal shares unless the sweep sets [others](#73-the-settings-of-a-whole-sweep). A *cell* is one (*g*, *L*) with all of its seeds. A *sweep* is a grid of cells.

**Observer.** The recorder watches the engine's events and keeps what is described in [7.7](#77-partnerships-as-measured). It never reads a strategy's memory, and a strategy never reads it.

**Scales.** A tick is 0.05 s; strategies decide every 0.2 s. A generation is 300 s: 6,000 ticks and 1,500 decisions per player. A player's radius is 2·√mass, 20 units at 100 mass; a typical pair of players is some hundreds of units apart. A run of 200 generations is 60,000 simulated seconds, and the full sweep (25 cells × 30 seeds × 200 generations) is 150,000 generations.

### 3. Process overview and scheduling

```text
for each seed s, in each cell (g, L):                 # one run, in its own process
    labels ← 20 of each strategy
    for generation = 0 … G − 1:
        play the generation                           # 6,000 ticks of the engine
        fitness ← each player's time-averaged mass
        store the generation's measurements, and the labels that come next
        labels ← 100 children of parents drawn in proportion to fitness, each mutated with probability 0.01
```

**One generation.** A fresh world is made and the 100 players enter it in a shuffled order, so that no strategy owns the lowest ids, which break ties. Then, for each of 6,000 ticks:

1. Every 4th tick, every living player's strategy is shown its view and returns its action (`move`, `eject`, `spare`). All views are built from the same state, before any action takes effect.
2. The engine steps: ejects fire, cells move, pellets fly, a player's own cells separate or merge, pellets are absorbed and cells eaten, food regrows, upkeep is charged, masses are recorded and events are delivered. Separations that are due happen last, after the tick is over, so that the tick ends under the old ids.
3. The recorder sees every event as it happens, and each player's mass is added to its fitness.

At the end, partnerships still going are closed as *cut off*. Nobody respawns during a generation, and nothing but the labels is carried from one generation to the next. The only thing that depends on an earlier generation is who is which strategy.

**One run** plays its generations in order, and each generation is stored together with the labels of the next one in a single transaction, so a stopped run resumes to exactly what it would have given.

**One sweep.** Each (cell, seed) is a run in its own process, with by default two fewer processes than cores running at a time. Runs are started seed by seed across all cells, so a sweep that is stopped early has the same seeds in every cell. The parent process is the only writer of the results file.

## Design concepts

### 4. Design concepts

- **Basic principles.** Direct reciprocity in a repeated prisoner's dilemma with an exit option (eating the partner), and evolutionary selection on the strategies that play it. The shadow of the future is the chance that another exchange follows.
- **Emergence.** Partnerships, their lengths and how they end, and the movement of the strategies' shares, all come out of individual rules. Nothing in a strategy knows what a partnership is beyond "a player with whom a gift each way was exchanged recently".
- **Adaptation.** None within a life. A player acts by its strategy for the whole generation. Strategies adapt only as a population, through selection.
- **Objectives.** Individuals do not optimise. The criterion that selection applies is fitness, the time-averaged mass.
- **Learning.** Only the book: who has given what, and what is owed. No strategy changes its rule.
- **Prediction.** None, beyond aiming a throw or a chase at where a moving cell will be.
- **Sensing.** Exactly what the game shows a strategy: the nearest 100 cells and the nearest 60 pellets whose edge is within 400 + 5·radius of its centre, with their masses, positions and velocities and opaque ids, and the events that involve it. (The events of others that happen in sight are shown too, but these five strategies read only their own.) It never sees another player's strategy, and nothing about the controls.
- **Interaction.** Direct: gifts (a pellet thrown by one player and absorbed by another) and eating. Indirect: competition for the food patches.
- **Stochasticity.** Where food starts and grows, where players start, when separations happen and where to, which parents a child copies and whether it mutates. Each has its own random stream, and each stream is a function of the seed and the generation alone.
- **Collectives.** Partnerships are a measurement made on pairs, not something that exists in the model. There are no groups.
- **Observation.** Per generation and per strategy: the count, fitness, deaths, kills, betrayals, gifts given and repaid, ejects, and mass gained from food, gifts and kills. Per partnership kind: how many, how they ended, how many exchanges, how long they lasted and the mass at stake. All of it is read from engine events and masses.

## Details

### 5. Initialization

- A run starts with 20 of each label, in the order ALLC, ALLD, TFT, BETRAYER, PREDATOR, unless the sweep sets other starting shares.
- Each generation starts from a new world. Every food patch holds half its capacity (15 pellets of mass 1). Each individual starts at a uniformly random point at least 150 from the walls, with mass 100, protection for 3 s, an empty book and no cooldown. With *L* finite, its first separation is drawn from the exponential distribution.
- The world's seed, the placement and the reproduction each come from their own stream, a function of (seed, generation).
- A sweep's seeds are 1 to *N*, and **every cell uses the same seeds**.

### 6. Input data

None. Every number is in `shared/config.js`: the rules in `CONFIG`, the experiment in `EXPERIMENT`. A sweep stores the whole of both with every run, with a hash of them and the git commit of the code.

### 7. Submodels

#### 7.1 The game

The world is the game's engine, unchanged: see [the rules](rules.md) and [the strategy API](strategy-api.md). What matters here: a cell eats another when its mass is at least 1.2 times the other's and the other's centre is inside it; food regrows by patch; upkeep is 0.00005·*M*^1.5 per second, so mass held by a partner saves upkeep; a strategy's `spare` list is a promise not to eat those ids. The experiment's players never split, so each has one cell.

#### 7.2 The two controls

- **`killerGain` *g*.** When a cell is eaten, the eater gains *g* times its mass. The prey is always removed and the rest of its mass disappears. At *g* = 1 this is the plain game.
- **`meanPartnershipSeconds` *L*.** Each player has its own clock. The wait to its next separation is exponential with mean *L*, drawn in continuous time and taken at the first tick at or after it. At a separation the whole player is moved to a free random place (the best of 12 candidates, the one farthest from every other cell), given a new public id, and keeps its mass, its pellets in flight and the engine's record of who threw what, so a separation cannot launder a gift. Strategies are not told: they see that the ids around them have changed. Separation has a random stream of its own, so switching it on does not change where food grows. `Infinity` turns it off.

Because the clocks are independent, a pair is separated at twice the rate of one player, and **the mean time to a pair's first separation is *L* / 2, not *L***. The dashboard draws both numbers.

The longest *L* on the grid, 240 s, is shorter than a generation (300 s). The `longterm` preset's *L* = 2,400 s, ten times that, is not: a pair's first separation is 1,200 s away on average, four generations, and the chance that a pair that exists for a whole generation is separated at least once in it is 1 − e^(−2 · 300 / 2400), about 22%. Partnerships still end by betrayal, a kill by a third party, inactivity and the end of the generation, as at any other *L*.

#### 7.3 The settings of a whole sweep

Three settings hold for every cell of a sweep. They are not axes, so cells that differ in them are in different sweeps.

- **`killing`** (`--killing on|off`, on by default). Off, every strategy's *kill* is "never" and nothing else changes. BETRAYER then behaves exactly as TFT, and PREDATOR as ALLD: there are three behaviours under five labels, and the TFT share is only part of the reciprocators, so read it with the BETRAYER share added. Players still flee heavier players that are not partners (7.5), so this takes away killing and not the fear of it. `killerGain` has no effect.
- **`startingShares`** (`--starting-shares ALLC=45,ALLD=45,TFT=10`, all five equally by default). The sweep has only the strategies that are listed: mutation produces no other, and the neutral baseline is one over their number. The numbers are weights, scaled to add up to 1.
- **`giftBenefit`** (`--gift-benefit 48`, `CONFIG.eject.giftBenefit` by default). *b*, in the game and in the prediction.

A sweep with any of them changed stores all three with the sweep and with every run, as `settings`, and they are part of its hash. A sweep with the defaults stores none, so its config and hash are what they were before the settings existed, and a stored sweep without `settings` is read as having the defaults.

`lab compare` puts cells of several sweeps side by side: every finished seed as its own point, the mean, and, for cells that differ in one thing, the difference within each seed. Besides the neutral baseline it shows the share **expected with no selection**: with shares that start unequal, mutation alone has not brought them to the baseline by the end of a run. A share that starts at *p* is, after *t* generations of equal fitness, 1/*K* + (*p* − 1/*K*)(1 − *μK*/(*K* − 1))^*t* on average, for *K* strategies and mutation rate *μ*.

#### 7.4 Gifts

An `eject` takes *c* = 12 from a cell of at least 40 mass and throws a pellet of mass 10 at 300 units per second, which comes to rest within 1 s about 150 units away. A player can eject once per 5 s. The first different player whose cell touches the pellet absorbs it and gains *b* = 24; the giver who touches its own pellet gets only 10 back, so feeding yourself never pays. A pellet can be caught by someone other than the one it was thrown at. The engine reports a gift as an `absorbed` event, and the strategy sees only its own gifts given and received.

#### 7.5 The routine all five strategies share

In priority order: **flee**, **eat** (BETRAYER and PREDATOR only), **give**, **forage**. The first that applies decides the move.

- **Flee.** A cell that is at least 1.2 times as heavy as our lightest cell is a threat, unless it is a partner in good standing. If a threat's edge is within the danger distance of our centre we move away from it, each threat weighted by the inverse of its gap, and try headings on either side of that if the first would hit a wall within 1.5 s.
- **Eat.** BETRAYER chases a visible partner in good standing that it is heavy enough to eat. PREDATOR chases the nearest visible player that it is heavy enough to eat, whether or not it is a partner. The others have nothing to eat.
- **Give.** What the strategy's *give* column says (7.6). A player lighter than the minimum giving mass gives nothing, and one whose cooldown is running carries on foraging.
- **Forage.** Go to the visible pellet with the best mass per distance that is not near a threat, or to the middle of the arena when there is none.
- **Spare.** Every call, a strategy lists every id it sees in `spare`, except those it means to eat. So ALLC, ALLD and TFT cannot eat anyone, even by accident, and PREDATOR spares only the players it is too light to eat.

#### 7.6 What the strategies differ in

Only two columns of the behaviour table, *give* and *kill*, which are in `EXPERIMENT.strategies`.

| Strategy | Gives | Eats |
|---|---|---|
| ALLC | to the nearest player whose edge is within the near distance, whoever it is and whatever it has done | no one |
| ALLD | no one | no one |
| TFT | an opening gift to a stranger, then a gift for each gift it receives | no one |
| BETRAYER | as TFT | a partner in good standing, as soon as it is 1.2 times as heavy |
| PREDATOR | no one | anyone, partner or stranger, as soon as it is 1.2 times as heavy |

**Reciprocating.** A gift received is a debt of one gift, kept for 20 s, at most 2 at once. A debt comes first, and the debtor goes to its creditor at any distance within sight. With no debt, it opens with a gift to a stranger (a player it has never exchanged a gift with) who is close, at most once every 8 s. A gift that does not arrive is thrown again, at most twice. A player who took an opening gift and gave nothing back is not fed again. **A partner in good standing** is a player with whom a gift in each direction, neither older than 30 s, was completed within the last 30 s.

**Delivering a gift.** While the cooldown runs the giver forages, and sets off for its target about a second before the cooldown ends, allowing for the walk. It closes in until its pellet can reach, holds still at a stand-off distance from the target's edge and throws, leading a moving target. The stand-off matters because a pellet starts just beyond the thrower's edge and moves 15 units in its first tick, so one thrown at a cell that overlaps the thrower flies past it.

**PREDATOR hunts what it can see.** It goes after the nearest player in sight that it is heavy enough to eat, however far away, and so it forages only when there is no such player in sight. It flees, as everyone does, from anything heavy enough to eat it. Speed falls with mass, so a lighter player is faster, and a player that runs from a PREDATOR in the open is not caught; but a player starts to run only when the PREDATOR's edge is within the danger distance of its centre (7.5). This is a modelling choice and has not been changed in response to any result.

**ALLC does not chase.** It gives to whoever is within the near distance when its cooldown allows, and walks no further for anyone. A reciprocator with a debt goes after its creditor at any distance in sight. So two ALLC drift apart, and two TFT keep trading. This is a modelling choice, listed below.

**Mass-safety is off.** The routine has a switch (`massSafety`) that would refuse a gift to a non-partner that could lift it high enough to eat the giver. With it on, two players of equal mass below about 192 can never open a gift (100 + 24 ≥ 1.2 × (100 − 12)), and everyone starts at 100, so at the start nobody could give anyone anything. It is off, and the switch is there to test what it changes.

#### 7.7 Partnerships as measured

A gift is an `absorbed` event. An **exchange** is complete when a gift in each direction has arrived, neither older than the 30 s timeout. A **partnership** starts at the first completed exchange between two players and ends, once, in one of five ways:

| Ending | When |
|---|---|
| separation | either partner is separated: it has a new id and the other has lost it |
| betrayal | one partner eats the other |
| killed | a partner is eaten by someone else |
| inactivity | no exchange for the timeout: it is placed at the last exchange plus the timeout |
| generation end | the generation ended first: the partnership is *cut off* and its end is unknown |

A partnership counts the exchanges it had and the **mass at stake**: at each exchange, the mean of the two partners' masses. One that has a BETRAYER in it, either side, is marked. (A PREDATOR gives nothing, so no exchange can be completed with it and it is never in a partnership; what it eats is a kill, counted with the kills, and not a betrayal. A partner that a PREDATOR eats ends its partnership as *killed*.) Other measures: a gift is *repaid* when its receiver gives one back within the timeout; income is mass absorbed from food, from other players' pellets, and from eating.

#### 7.8 Fitness, selection and mutation

Fitness of individual *i* is (1/*T*) Σ*ₜ* *m*ᵢ(*t*) over the *T* = 6,000 ticks, with the mass after each tick and zero from the tick the player dies. Each of the 100 children copies a parent drawn with probability proportional to the parent's fitness (all equal if nobody earned anything); then, with probability 0.01, its label is replaced by one of the *other* four, chosen uniformly. The size never changes.

#### 7.9 Reciprocity survival

For one run, the share of TFT in a generation is the count of TFT among the players that played it, over 100 (generation 0 is the starting population). The **tail** is the last quarter of the run's generations, rounded up: 2 of 5, 13 of 50, 50 of 200. A run's value is the mean of its TFT share over the tail. A cell's value is the mean of those over its finished seeds, with a **95% percentile bootstrap interval across seeds** (2,000 resamples) when there are 5 or more of them. With fewer, the interval is the **range of the seeds**, the smallest and the largest of their values, and is labelled **min-max** wherever it is shown, because a bootstrap interval made from so few values is not one that can be called 95% (a cell with one seed has no interval at all). The line is `EXPERIMENT.stats.minBootstrapSeeds`. It applies to every interval the lab gives: the metrics of a cell, *w* and the margin (the range of the single seeds' own values, the pooled estimate being the value that is shown), the bands of the history charts (from the seeds that have reached each generation, so one chart can have both kinds), and the lengths of partnerships. Generations of one run are a time series, so only seeds are resampled. A seed that has not played all its generations is left out of the headline numbers and drawn in the history charts as far as it has got. The **neutral baseline** is 1/5 = 0.20: what the share would be on average if no strategy had an advantage, five strategies starting in equal shares. (It is one over the number of strategies that the sweep was run with, so a sweep made with four strategies has its own 0.25.) The other four metrics (BETRAYER share, gifts per player per minute, betrayals per player per minute, mean fitness) are averaged over the same tail in the same way.

The same share is worked out for **every strategy**, not only for TFT and BETRAYER: the strategy's share of the population in each generation of the tail, averaged over the tail for each seed, then over the seeds, with the same kind of interval. The shares of a cell add up to 1. The dashboard opens on the TFT share, one metric in colour; its second view, **every strategy's share**, cuts each cell into a band for each strategy, from the top in the order of the strategies in `EXPERIMENT.strategies`, as tall as the strategy's mean share, so that the cell can be read as a whole population. Equal bands would be the neutral baseline, 1/5, and the key says so. The bands show the means. The intervals, and which kind each is, are in the table under the grid and in the CSV, as `share<NAME>`, `share<NAME>Lo` and `share<NAME>Hi`.

#### 7.10 The prediction, and how *w* and *M* are measured

For each cell, from partnerships **that no BETRAYER took part in**, pooled over all generations of the finished seeds:

- every partnership of *n* exchanges was followed by another exchange *n* − 1 times, and if it ended, however it ended, it also failed to be followed once more (a partner eaten by a PREDATOR ends it as much as a separation does); one that was cut off by the generation's end contributes no ending, because the outcome of its last exchange is unknown;
- *w* = continuations / (continuations + endings), the maximum-likelihood estimate under right-censoring;
- *M* is the mean mass at stake over all those exchanges;
- the threshold is 1 − (*b* − *c*) / (*b* + *g M*), and the **margin** is *w* less the threshold. Its interval resamples seeds, adding up each seed's counts.

The dashboard's **predicted boundary** is where *w* equals its threshold, and it is not drawn through the cells' margins. The threshold is not a straight line in *g*, so a straight line between two cells' margins crosses zero in the wrong place. What it interpolates is what was measured: *w* and *M*, linearly between neighbouring cells (in *g* along the gains, and in the position between the lengths along the other axis). On a fine grid of *g* (`EXPERIMENT.stats.boundaryGainStep` apart, with `boundaryRowSteps` steps from one length to the next) it then works out the threshold from the interpolated *M* and that point's own *g*, and draws the line where *w* meets it. The margin that each cell shows is the cell's own, measured at its own *g*.

With the smoke sweep's 240 s row the difference is large: at *g* = 0 the cell has *w* = 0.819 and *M* = 372 (margin +0.32), and at *g* = 1 *w* = 0.814 and *M* = 352 (margin −0.15). A straight line through the two margins crosses zero at *g* = 0.67; the threshold rises steeply at first and flattens, and interpolating *w* and *M* puts the crossing near *g* = 0.11.

A square of four neighbouring cells needs a finite *w* and *M* in each of them; in a square where one is missing nothing is drawn. The axes of the heatmap are drawn to scale (*g* linearly, the partnership length by its logarithm, and "never" one step after the last length), and a cell is the stretch of the axis nearest to its value, so a position on the axis, the boundary's included, means the same wherever it is. Evenly spaced values give cells of one size.

## Reference

### Parameters

Every number below is in `shared/config.js`. Changing one starts a new configuration hash, so a sweep with the old one cannot be continued with it.

#### The rules the experiment uses (`CONFIG`)

| Parameter | Value | Meaning |
|---|---|---|
| `CONFIG.tickRate` | 20 | simulation ticks per second |
| `CONFIG.decisionEvery` | 4 | a strategy decides every this many ticks |
| `CONFIG.world.width` | 3000 | arena width |
| `CONFIG.world.height` | 3000 | arena height |
| `CONFIG.world.patches` | 10 | food patches along each side |
| `CONFIG.cell.radiusFactor` | 2 | radius = this × √mass |
| `CONFIG.cell.speedFactor` | 1200 | speed = this / √mass, units per second |
| `CONFIG.cell.minMass` | 20 | upkeep never shrinks a cell below this |
| `CONFIG.vision.base` | 400 | a cell sees objects whose edge is within this + 5 × radius of its centre |
| `CONFIG.vision.perRadius` | 5 | the 5 in that |
| `CONFIG.vision.maxBlobs` | 100 | nearest players reported to a strategy |
| `CONFIG.vision.maxFood` | 60 | nearest pellets reported to a strategy |
| `CONFIG.eat.massRatio` | 1.2 | a cell eats one at most this fraction of its own mass |
| `CONFIG.eject.minMass` | 40 | a cell lighter than this cannot eject |
| `CONFIG.eject.giftCost` | 12 | *c*: what the giver pays |
| `CONFIG.eject.pelletMass` | 10 | what the giver gets back by absorbing its own pellet |
| `CONFIG.eject.giftBenefit` | 24 | *b*: what a different player gains by absorbing it |
| `CONFIG.eject.giftCooldown` | 5 | seconds between one player's ejects |
| `CONFIG.eject.speed` | 300 | pellet launch speed |
| `CONFIG.eject.travelSeconds` | 1 | seconds until the pellet is at rest |
| `CONFIG.food.pelletMass` | 1 | mass of a food pellet |
| `CONFIG.food.patchCapacity` | 30 | food pellets a patch can hold |
| `CONFIG.food.regrowthRate` | 0.25 | logistic growth per second |
| `CONFIG.food.seedRate` | 0.1 | pellets per second per patch, so none dies for good |
| `CONFIG.food.initialFill` | 0.5 | share of capacity at the start |
| `CONFIG.upkeep.coefficient` | 0.00005 | mass lost per second = this × *M*^exponent |
| `CONFIG.upkeep.exponent` | 1.5 | the exponent |
| `CONFIG.spawn.mass` | 100 | starting mass |
| `CONFIG.spawn.protectionSeconds` | 3 | blobs neither eat nor get eaten for this long |
| `CONFIG.spawn.margin` | 150 | start and separation places are at least this far from the walls |
| `CONFIG.spawn.candidates` | 12 | random places tried; the one farthest from every other cell wins |
| `CONFIG.killerGain` | 1 | *g*, the default; a sweep sets it for each cell |
| `CONFIG.meanPartnershipSeconds` | Infinity | *L*, the default (never); a sweep sets it for each cell |

#### The population and the strategies (`EXPERIMENT`)

| Parameter | Value | Meaning |
|---|---|---|
| `EXPERIMENT.settings.killing` | true | the default: strategies eat whom their *kill* says; false makes every *kill* "never" |
| `EXPERIMENT.settings.startingShares` | "equal" | the default: all five strategies, in equal shares |
| `EXPERIMENT.population` | 100 | players per generation |
| `EXPERIMENT.generationSeconds` | 300 | simulated seconds per generation |
| `EXPERIMENT.mutationRate` | 0.01 | chance that a child is born as a random other strategy |
| `EXPERIMENT.timeoutSeconds` | 30 | an exchange must be this recent to count; a partnership idle this long has ended |
| `EXPERIMENT.strategies.ALLC.give` | "always" | gives to the nearest player in reach |
| `EXPERIMENT.strategies.ALLC.kill` | "never" | eats no one |
| `EXPERIMENT.strategies.ALLD.give` | "never" | gives nothing |
| `EXPERIMENT.strategies.ALLD.kill` | "never" | eats no one |
| `EXPERIMENT.strategies.TFT.give` | "reciprocate" | opens with a gift, then repays |
| `EXPERIMENT.strategies.TFT.kill` | "never" | eats no one |
| `EXPERIMENT.strategies.BETRAYER.give` | "reciprocate" | as TFT |
| `EXPERIMENT.strategies.BETRAYER.kill` | "partners" | eats a partner in good standing once heavy enough |
| `EXPERIMENT.strategies.PREDATOR.give` | "never" | gives nothing |
| `EXPERIMENT.strategies.PREDATOR.kill` | "anyone" | eats anyone it is heavy enough to eat, partner or not |

#### What the routine uses (`EXPERIMENT.policy`)

| Parameter | Value | Meaning |
|---|---|---|
| `EXPERIMENT.policy.reach` | 90 | throw when the other cell's edge is this close (a pellet flies about 150 units) |
| `EXPERIMENT.policy.standoff` | 45 | the edge-to-edge distance at which a giver holds still and throws |
| `EXPERIMENT.policy.standoffSlack` | 15 | it closes in beyond standoff + this and backs off inside standoff − this |
| `EXPERIMENT.policy.prepareSeconds` | 1 | a giver leaves foraging for its target this long before its cooldown ends, plus the walk |
| `EXPERIMENT.policy.near` | 250 | approach and feed a player only this close, unless a gift is owed |
| `EXPERIMENT.policy.openEverySeconds` | 8 | least time between two opening gifts |
| `EXPERIMENT.policy.patienceSeconds` | 20 | how long a gift received stays owed |
| `EXPERIMENT.policy.maxOwed` | 2 | gifts owed to one player at most |
| `EXPERIMENT.policy.maxShots` | 2 | pellets thrown at one player for one gift before it is let go |
| `EXPERIMENT.policy.minGiveMass` | 100 | never give while lighter than this |
| `EXPERIMENT.policy.massSafety` | false | when true, a non-partner is given nothing that would lift it to eat the giver |
| `EXPERIMENT.policy.dangerDistance` | 130 | flee a cell that can eat us when its edge is this close to our centre |
| `EXPERIMENT.policy.fleeSoftening` | 30 | flight is pushed away from each threat with weight 1 / (edge gap + this) |
| `EXPERIMENT.policy.fleeLookaheadSeconds` | 1.5 | flight headings are checked for the wall this many seconds ahead |
| `EXPERIMENT.policy.fleeWallPad` | 20 | and this far from the wall, beyond a radius |
| `EXPERIMENT.policy.fleeStep` | 0.5 | radians between flight headings that are tried |
| `EXPERIMENT.policy.fleeTries` | 12 | how many flight headings are tried |
| `EXPERIMENT.policy.foodDistanceOffset` | 20 | a pellet scores mass / (distance + this) |
| `EXPERIMENT.policy.leadSeconds` | 1.5 | the most a throw or a chase leads a moving target |
| `EXPERIMENT.policy.bookSize` | 40 | players remembered at once |

#### Sweeps, statistics and the dashboard (`EXPERIMENT`)

| Parameter | Value | Meaning |
|---|---|---|
| `EXPERIMENT.sweep.grid.killerGain` | [0, 0.25, 0.5, 0.75, 1] | the values of *g* |
| `EXPERIMENT.sweep.grid.meanPartnershipSeconds` | [15, 30, 60, 120, 240] | the values of *L* |
| `EXPERIMENT.sweep.presets.smoke.axes` | "corners" | the first and last value of each axis |
| `EXPERIMENT.sweep.presets.smoke.seeds` | 2 | seeds per cell |
| `EXPERIMENT.sweep.presets.smoke.generations` | 5 | generations per run |
| `EXPERIMENT.sweep.presets.pilot.axes.killerGain` | [0, 0.05, 1] | the values of *g* that the pilot runs, written out, so that it can have values the grid does not (a preset's `axes` is "corners", "grid", or the values of each axis) |
| `EXPERIMENT.sweep.presets.pilot.axes.meanPartnershipSeconds` | [15, 240] | the values of *L* that the pilot runs |
| `EXPERIMENT.sweep.presets.pilot.seeds` | 10 | seeds per cell |
| `EXPERIMENT.sweep.presets.pilot.generations` | 100 | generations per run |
| `EXPERIMENT.sweep.presets.full.axes` | "grid" | every value of each axis |
| `EXPERIMENT.sweep.presets.full.seeds` | 30 | seeds per cell |
| `EXPERIMENT.sweep.presets.full.generations` | 200 | generations per run |
| `EXPERIMENT.sweep.presets.longterm.axes.killerGain` | [0, 1] | a kill that gains nothing, and the plain game |
| `EXPERIMENT.sweep.presets.longterm.axes.meanPartnershipSeconds` | [2400] | ten times the grid's longest *L*, so a pair's first separation is 1,200 s away on average, four generations |
| `EXPERIMENT.sweep.presets.longterm.seeds` | 10 | seeds per cell, as the pilot's |
| `EXPERIMENT.sweep.presets.longterm.generations` | 100 | generations per run, as the pilot's |
| `EXPERIMENT.stats.tailFraction` | 0.25 | reciprocity survival is the mean over this last fraction of the generations |
| `EXPERIMENT.stats.bootstrapResamples` | 2000 | resamples of the seeds for each interval |
| `EXPERIMENT.stats.bandResamples` | 500 | the same, for the many bands of the cell view |
| `EXPERIMENT.stats.confidence` | 0.95 | the level of every bootstrap interval |
| `EXPERIMENT.stats.minBootstrapSeeds` | 5 | with fewer seeds than this the interval is the range of the seeds, min-max, not a bootstrap |
| `EXPERIMENT.stats.boundaryGainStep` | 0.005 | the predicted boundary is found on a grid of killerGain this fine |
| `EXPERIMENT.stats.boundaryRowSteps` | 20 | and with this many steps from one partnership length to the next |
| `EXPERIMENT.live.pollSeconds` | 5 | how often the page asks how far a running sweep has got |
| `EXPERIMENT.live.detailRefreshSeconds` | 30 | the least time between two refreshes of the cells it shows |
| `EXPERIMENT.live.idlePollFactor` | 6 | while no sweep runs the page asks this many times less often |
| `EXPERIMENT.live.rateWindowSeconds` | 600 | throughput, and so the time left, is taken over this long |
| `EXPERIMENT.live.activeSeconds` | 120 | a sweep that has stored nothing for this long is not running |

#### Running a sweep from the website (`EXPERIMENT.control`)

A sweep can also be started, watched and stopped from the `/lab` page by the arena's admin; everyone else sees only the results, which stay public and read-only. The server does not run the sweep: it starts `experiments/src/runner.js` as a process of its own, hands it the request it has already checked (the runner checks it again), and passes on what the runner reports, so the arena's game loop never waits on a simulation, and the runner and its workers run at a lower priority than the arena (`niceness`). One sweep runs at a time on a results file. A sweep, from the website or the command line, takes a lock file next to the results file (`<results file>.lock`, for example `data/lab.db.lock`) before it writes anything and removes it when it ends, and a second sweep, or the website, is told who holds it. A lock whose process has gone is taken over. A sweep started from the website stops when the server stops, and is taken up again by starting the same name (the page offers it): each run keeps what it has stored and only the generation in progress is lost. A sweep started on the command line can be stopped only there.

These limits apply to a sweep started from the website, and the settings say how the process the server starts behaves. The command line has none of the limits. None of it changes what a run simulates, so none of it is part of a sweep's config or its hash.

| Parameter | Value | Meaning |
|---|---|---|
| `EXPERIMENT.control.nameLength` | 40 | the longest name a sweep started from the website may have |
| `EXPERIMENT.control.maxSeeds` | 100 | seeds per cell |
| `EXPERIMENT.control.maxGenerations` | 1000 | generations per run |
| `EXPERIMENT.control.maxAxisValues` | 9 | values on one axis of a sweep with axes of its own |
| `EXPERIMENT.control.maxTotalGenerations` | 300000 | runs times generations, in one sweep (every preset fits) |
| `EXPERIMENT.control.spareCores` | 2 | a sweep uses every core but this many, unless told how many processes to use |
| `EXPERIMENT.control.startSeconds` | 20 | how long the website waits for the runner to say that it has started |
| `EXPERIMENT.control.stopSeconds` | 15 | how long a runner has to stop once asked to, before it is ended by force |
| `EXPERIMENT.control.logLines` | 200 | lines of the runner's output that the website keeps |
| `EXPERIMENT.control.niceness` | 10 | 0 to 19: how far the runner and its workers give way to the arena on the same machine |

### Reproducing a result

- A generation is a function of its labels, the config, the seed and its number. A run is stored generation by generation with its checkpoint, so stopping and resuming changes nothing, and the same sweep on one process or many stores the same numbers (both are tested).
- Each sweep stores its full config and a hash of it, and each run the seed and the git commit. **Run a real sweep from a committed working tree**: a sweep started with uncommitted changes records that fact, and the page says so under *Run details*.
- A sweep is found by its name. Running the same name with a different config is refused, in words; give the new one a new name.
- The engine uses no clock and no `Math.random`, but it does use floating-point functions (`Math.pow`, `Math.sqrt`, trigonometry). They give identical results on the same Node.js version and processor family. A different version could differ in the last digit and so, because the dynamics amplify small differences, in the trajectory of a single run, though not in what the many runs measure. The engine's pinned fingerprints (`engine/test/controls.test.js`) are what would show it.

### Assumptions and limits that could bias a result

None of these was tuned to any outcome. They are listed so that the reader can weigh them, and each can be tested by changing the config and running a sweep with another name.

1. **These are particular implementations of five names.** What counts as "close enough to give to", how long a debt is kept, how often a stranger is opened to and the rest are in `EXPERIMENT.policy`. They were chosen so that gifts arrive and exchanges can complete, and the stand-off distance and the preparation time were set after watching traces of throws that missed. The fitness of the strategies was visible in the tables during that work, so the setting is not blind to outcomes, though no value was changed to move an outcome. They are JavaScript functions of the same view that a Python strategy gets; they are not the Python examples, which differ in detail.
2. **ALLC does not chase** (7.6). It gives only to whoever is within the near distance, where a reciprocator with a debt goes after its creditor. So two ALLC drift apart while two TFT keep trading, and ALLC–ALLC partnerships are rarer than TFT–TFT ones for a reason that has nothing to do with the controls. Whether a chasing ALLC would do better or worse is not known: it would also feed ALLD more. It is a modelling choice and has not been changed in response to any result.
3. **Mass-safety is off** (7.6). A gift can lift a receiver to where it could eat the giver. Only BETRAYER (partners) and PREDATOR (anyone) eat, so the switch would matter through those two: a gift to a PREDATOR that lifts it to where it can eat the giver is refused only when the switch is on.
4. **A pair's lifetime is *L* / 2** (7.2). "How long partnerships last" is set through each player's own clock, so the quantity the grid varies is the player's expected time to separation.
5. **The prediction's inputs are estimates.** *w* is pooled over every generation of the finished seeds, early generations at equal shares included, and not only over the tail. It describes the partnerships of the run as a whole, which may differ from those in the population at the end. Partnerships that end by inactivity are placed 30 s after their last exchange, and a partnership that stops trading is only known to have ended when the timeout passes. *M* is the mean of both partners' masses at each exchange, which is not the mass of the player who would be eaten at the moment it is eaten. The formula itself leaves out the chase, the 1.2 ratio and the fact that fitness is an average over time. It is a benchmark.
6. **Fitness is the time-averaged mass, sampled in proportion.** Selection is as strong as the ratios of masses, which are not large, and a population of 100 drifts. A strategy can be lost by chance, and mutation brings it back at about a quarter of an individual per generation (100 children, each mutating with probability 0.01, to one of the four others, with five strategies). 200 generations may not reach a steady state; the shares chart shows whether the tail is flat. The bootstrap interval is for the mean across seeds and does not show a split into seeds that went one way and seeds that went another: the faint seed lines do.
7. **Cells share their seeds.** Seed 3 in one cell and seed 3 in another have the same food, placement and reproduction streams (common random numbers). Each cell's interval is valid on its own. Comparing two cells should be done seed by seed, and the cells are not independent samples.
8. **Many intervals, no adjustment.** There are 25 cells and five metrics, and every bootstrap interval is 95% on its own. A range (min-max, from fewer than 5 seeds) has no level: it is where the seeds that were run lie, and nothing is claimed about where another seed would.
9. **The strict cooldown costs 0.2 s a cycle.** A strategy asks for an eject only when *more than* the 5 s cooldown has passed since its last request, so that no request reaches the engine early (a test checks that none is dropped). With decisions every 0.2 s that is a 5.2 s cycle for every giver, where the engine would allow 5.0 s: about 4% fewer gifts, the same for ALLC, TFT and BETRAYER.
10. **A separation clears the separated player's book** and leaves its cooldowns alone. The others cannot recognise it, and it makes no claim on old partners.
11. **Space matters.** Who meets whom depends on the foraging paths of 100 players in 3000 × 3000, and *w* depends on how often two partners are in reach of each other. The density of players, the size of the arena and the vision are not varied.
12. **Exchange rates are capped.** One eject per 5 s per player, so a pair makes at most one exchange every 5 s or so, and a partnership of *L* / 2 = 7.5 s has room for one or two.
13. **PREDATOR hunts whatever it can see** (7.6), at any distance, by a single rule: it has no patience, no ambush and no choice of prey beyond the nearest. How much it eats depends on how much of what it sees runs, which the rule does not decide. Adding it changes what a sweep is: the strategies are part of its configuration, so a sweep made with four strategies cannot be continued with five, and its TFT shares, which start from a quarter and not a fifth, are not directly comparable with a new sweep's.

### How it is checked

- **Engine**: with the controls at their defaults, the game is bit-for-bit what it was before they existed (pinned fingerprints); each control is tested alone.
- **Strategies** (`experiments/test/policy.test.js`): each rule of the table above, that ALLD gives nothing, that only BETRAYER and PREDATOR leave anyone unspared, that no strategy asks for an eject early, and that policy.js holds no number of its own. A check that four labels with the same behaviour are paid alike, whether they trade and eat partners, forage alone, or all eat anyone they can (`neutrality.test.js`), and that it can see a label that is paid differently.
- **Selection and statistics**: parents in proportion to fitness; a mutant is another strategy; interval coverage; the threshold and the estimate of *w* recovered from partnerships cut off at the end.
- **Measurements**: on real generations, the recorder's totals agree with the engine's events and masses.
- **Sweeps**: parallel equals serial, and stop-and-resume equals never stopped.
- **The page**: the layout, scales, boundary and exports are pure functions tested against a real results file built by the same code, and a test scans the page's text for words that would state a conclusion.

### References

- Grimm, V., et al. (2006). A standard protocol for describing individual-based and agent-based models. *Ecological Modelling* 198, 115–126.
- Grimm, V., et al. (2010). The ODD protocol: a review and first update. *Ecological Modelling* 221, 2760–2768.
- Grimm, V., et al. (2020). The ODD protocol for describing agent-based and other simulation models: a second update to improve clarity, replication, and structural realism. *Journal of Artificial Societies and Social Simulation* 23(2), 7.
- Axelrod, R. (1984). *The Evolution of Cooperation*. Basic Books.

See also: [rules](rules.md), [strategy API](strategy-api.md), [concepts](concepts.md), and the [README](../README.md).
