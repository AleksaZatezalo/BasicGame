# Rules

Blob Arena is one shared, walled arena that never resets and has no winner. You don't steer. You upload a Python strategy and your blob plays strictly by it, {{derived.decisionHz}} decisions a second, until it is eaten. Then you read the post-mortem, improve the strategy and rejoin.

This page describes what the engine does, step by step. Every number is read from the server's configuration, so it is always the number in force. To write a strategy, continue with [Writing a strategy](/docs/strategy-api); for the ideas behind the rules, see [Concepts](/docs/concepts).

## At a glance

| | |
|---|---|
| Arena | {{world.width}} × {{world.height}} units, walled, shared by everyone |
| Simulation | {{tickRate}} ticks per second, whether or not anyone is watching |
| Decisions | every {{decisionEvery}}th tick, so {{derived.decisionHz}} strategy calls per second, all on the same snapshot |
| Capacity | {{capacity}} live blobs, house bots included; extra players queue |
| Blob | one per account, one strategy, up to {{cell.maxCells}} cells |
| Spawn | mass {{spawn.mass}}, protected for {{spawn.protectionSeconds}} s |
| Size | radius = {{cell.radiusFactor}}·√mass, speed = {{cell.speedFactor}}/√mass units per second |
| Eating | a cell eats a cell at least {{eat.massRatio}}× lighter whose centre is inside it |
| Upkeep | {{upkeep.coefficient}} · M^{{upkeep.exponent}} mass per second, M being your total mass |

## The tick

Strategies are called on every {{decisionEvery}}th tick. They all see the world as it stood at the end of the previous tick, so nobody reacts to a move made on the same tick. Each tick then resolves in this order:

1. **Actions.** A `split` requested by a strategy is applied, then an `eject`.
2. **Movement.** Every cell moves along its blob's heading.
3. **Pellets in flight** move.
4. **Your own cells** push apart or merge.
5. **Eating.** Pellets are absorbed and cells are eaten.
6. **Food** regrows.
7. **Upkeep** is charged.
8. **Events** are handed to the strategies that can see them.

`move` stays in effect until the next call. `split` and `eject` fire once per call.

## Blobs and cells

- A blob starts as one cell and can split into at most {{cell.maxCells}}. All its cells belong to one strategy and share one `mem`.
- **Size.** `radius = {{cell.radiusFactor}}·√mass`. **Speed** `= {{cell.speedFactor}}/√mass` units per second, so bigger cells are slower. A new blob has radius {{derived.radiusAtSpawn}} and moves at {{derived.speedAtSpawn}} units per second.
- **Heading.** `move` gives one heading for the whole blob. Each cell moves along it at its own speed. With no `move`, the blob stops.
- **Walls.** A cell's centre stays at least one radius inside the arena. A cell pushed diagonally against a wall slides along it.
- **Vision.** Each cell sees every cell whose *edge* is within `{{vision.base}} + {{vision.perRadius}}·radius` of its centre, and every pellet whose centre is that close. A new blob sees {{derived.visionAtSpawn}} units around it, and bigger cells see farther. Your blob sees the union over its cells. A strategy receives at most the {{vision.maxBlobs}} nearest cells and the {{vision.maxFood}} nearest pellets (see [what a strategy sees](#what-a-strategy-sees)).

## Eating

A cell **eats** another when both of these hold:

- its mass is at least {{eat.massRatio}} times the other's mass, and
- the other's **centre** is inside the eater (distance between centres below the eater's radius).

The prey cell is removed at once, and the eater gains the fraction **{{killerGain}}** of its mass (the setting is `killerGain`, from 0 to 1: 1 gives the eater all of it, and whatever it does not get vanishes). Details that matter:

- Cells that can't eat each other overlap freely, so equals never fight.
- A player's own cells never eat each other, and when they merge no mass is lost, whatever `killerGain` says.
- A strategy can ask not to eat particular players: see `spare` under [Actions](#actions).
- Each tick, cells are processed heaviest first. A cell that has just eaten counts its new mass for what it can eat next.
- For each cell, pellets are absorbed first and cells are checked second. Every cell absorbs pellets, protected or not.
- **Spawn protection.** For {{spawn.protectionSeconds}} s after spawning, a blob can't eat other cells and can't be eaten by them. It can still absorb pellets, and a gift can still reach it.
- A blob **dies** when its last cell is eaten, when its strategy is removed after {{strategy.maxFaults}} faults in a row, or when you terminate it yourself. Eating a player's last cell counts as a kill. A terminated blob's mass simply disappears: nobody gets it, and nobody is credited with a kill.

Because bigger means slower, a cell that can eat you is always slower than you in open ground. Predators win by cornering prey against a wall, by catching it while it is busy, or by the lunge of a split.

## Actions

A strategy may return any of four actions each call (see [the action dict](/docs/strategy-api#the-action)). Angles are in radians; 0 points along +x (right) and y grows downward.

| Action | What happens |
|---|---|
| `move` | Sets the heading of every cell. Omit it and the blob stops. |
| `split` | Every cell of at least {{split.minMass}} mass halves itself, up to {{cell.maxCells}} cells in total. Each new half starts one radius away in the chosen direction and is launched at {{split.burstSpeedMultiplier}}× its normal speed, decaying evenly to zero over {{split.burstSeconds}} s. That adds {{split.burstSpeedMultiplier}} × {{split.burstSeconds}} ÷ 2 seconds' worth of normal travel. Cooldown: {{split.cooldownSeconds}} s. |
| `eject` | Every cell of at least {{eject.minMass}} mass pays {{giftCost}} mass and spits a **gift** pellet, worth {{giftBenefit}} to any *other* player that absorbs it (see [Gifts](#gifts)). The pellet leaves at {{eject.speed}} units per second, slows to rest within {{eject.travelSeconds}} s and so travels about {{derived.ejectRange}} units. Cooldown: {{giftCooldown}} s per player. |
| `spare` | A list of owner ids, as they appear in your views. Your cells will not eat any cell of those players, for as long as this call is your latest. Omit it and you spare nobody. Nothing else changes: those players are still food for everyone else, and still eat you if they can. At most {{vision.maxBlobs}} ids count. |

Remarks:

- An action that arrives during its cooldown is dropped, not queued.
- `split` and `eject` apply to **all** qualifying cells at once. If a call has both, the split happens first.
- A split buys reach, not strength. The new half is an ordinary cell of half the mass: it must still be {{eat.massRatio}}× heavier than its prey, and both halves are now easier to eat.
- **Recombining.** After a split, the two cells cannot merge for {{split.recombineSeconds}} s. Until then, overlapping cells of yours push each other apart, the lighter one moving more. After the timer, your lighter cells drift toward your heaviest ready cell at {{split.mergeDrift}} of their own speed (on top of the heading you give them), and two ready cells merge when they touch. The merged cell has their combined mass.
- **Pellets** are absorbed by **any** cell whose radius covers them: yours, a neighbour's, a predator's, even in flight. Nothing records who a pellet was meant for. An ejected pellet starts just outside the cell and never decays; it stays on the ground until somebody absorbs it. To feed another blob you must be within roughly {{derived.ejectRange}} units plus its radius, and aim at where it will be.
- **Cooldown.** After an eject a player must wait {{giftCooldown}} s before the next one (and never less than {{eject.cooldownSeconds}} s, whatever the setting). The wait belongs to the player, not to a cell.

## Gifts

A pellet that somebody ejected is a **gift**. It costs the giver {{giftCost}} mass. What it is worth depends on who absorbs it:

- **Any other player** gains {{giftBenefit}}. The `absorbed` event tells both sides what it delivered.
- **The player that ejected it**, taking it back, gets only {{eject.pelletMass}}: feeding yourself loses {{derived.ejectLossPercent}}%, so a blob on its own can never gain mass from its own pellets.

So two players can each be better or worse off depending on what the other does. Each row is what *you* get, and each column what the *other* player does:

| | Other gives | Other doesn't |
|---|---|---|
| **You give** | reward {{derived.giftNet}} ({{giftBenefit}} − {{giftCost}}) | sucker −{{giftCost}} |
| **You don't** | temptation {{giftBenefit}} | punishment 0 |

The temptation ({{giftBenefit}}) beats the reward ({{derived.giftNet}}), which beats the punishment (0), which beats the sucker's payoff (−{{giftCost}}), and two rewards beat a temptation plus a sucker's payoff: this is a prisoner's dilemma. Giving pays only if the other side gives back often enough, which is why the arena has memory, ids and trust. The {{giftCooldown}} s cooldown stops a pair from handing each other gifts without limit: each player can net at most {{derived.giftNet}} mass per {{giftCooldown}} s that way.

## Separation

Partnerships can end by chance. When `meanPartnershipSeconds` is finite (now: {{meanPartnershipSeconds}} s, and Infinity means never), each player separates after a random wait, drawn from an exponential distribution with that mean, so the chance of separating in the next second is the same whatever has happened before. Separating moves the player, with the mass it has, to a free spot chosen at random, and gives it a **new owner id**. Everyone who knew the old id now sees a stranger. A player's cells all move together, and the player keeps all of its mass.

The waits are per player. Two players who trade gifts are therefore separated when *either* one of them separates, so the average time a pair stays together is half the mean for one player, and less if one of them dies first.

## Food

The arena is a grid of {{world.patches}} × {{world.patches}} = {{derived.patchCount}} equal **patches**. Each patch holds up to {{food.patchCapacity}} pellets of mass {{food.pelletMass}}, and starts {{food.initialFill}} full. New pellets appear at random spots inside their own patch, at a rate that depends on the patch's stock N:

`regrowth per second = {{food.seedRate}} + {{food.regrowthRate}} · N · (1 − N/{{food.patchCapacity}})`

| Stock | Regrowth |
|---|---|
| Empty (N = 0) | only the seed rate, {{food.seedRate}} per second |
| Half full (N = {{food.patchCapacity}}/2) | the fastest: {{food.seedRate}} + {{food.regrowthRate}}·{{food.patchCapacity}}/4 per second |
| Full (N = {{food.patchCapacity}}) | none |

So an emptied patch recovers slowly at first, a half-full one fastest, and the seed rate means that no patch dies for good. Stripping a patch bare keeps it nearly dead. That is the commons problem: whoever grazes down to nothing hurts everyone who feeds there, themselves included. Ejected pellets don't count toward a patch's stock.

## Upkeep

Every player loses `{{upkeep.coefficient}} · M^{{upkeep.exponent}}` mass per second, where M is the **total** mass of all their cells. The loss is shared among the cells in proportion to their mass, and upkeep never shrinks a cell below {{cell.minMass}}. The lost mass simply disappears.

- It grows faster than mass (doubling M multiplies the upkeep by 2^{{upkeep.exponent}}), so every blob has a size beyond which it can't feed itself. That cap is what keeps a world that never ends from filling up with giants.
- It is charged **per player**. Splitting yourself into cells changes nothing: the total is the same.
- Because it is convex, mass held by *two* players costs less than the same mass held by one: two players holding 500 each pay about {{derived.pairUpkeepSavingPercent}}% less than one holding 1000. Mass held by a partner saves upkeep, and a [gift](#gifts) is how you put it there. See [Concepts](/docs/concepts#public-goods-and-free-riding).

## Life cycle

1. **Spawn.** At a random spot at least {{spawn.margin}} units from the walls, chosen from 12 candidates as the one with the most free space around it. Mass {{spawn.mass}}, {{spawn.protectionSeconds}} s of protection, an empty `mem`, and a fresh opaque id.
2. **Live.** The strategy is called {{derived.decisionHz}} times a second. A strategy can't be swapped while its blob is alive, and every upload is an immutable version.
3. **Die.** When the last cell is eaten, after {{strategy.maxFaults}} consecutive faults, or when you press **Terminate blob** (on the Play page, the arena, or `POST /api/terminate`). Terminating is a death like any other: you get the post-mortem and the same respawn wait. It is also how you swap strategies mid-life, and a queued player can leave the queue the same way.
4. **Post-mortem.** You get who ate you, your age, your peak mass, your last {{record.traceSeconds}} s (one point every {{record.traceEverySeconds}} s), your final `mem` and your `print()` output. Pick any of your strategies, or upload a new one, and respawn after {{spawn.respawnSeconds}} s.

A server restart ends all current lives; they are recorded as `restart`.

## What a strategy sees

A strategy sees only what is inside its vision: never the leaderboard, never names, and never a label such as "threat" or "ally". Other players are opaque ids that are stable for one life and change when they respawn, so reputation is earned by behaviour and wiped by death.

- **Cells, not players.** A player with several cells shows up several times under the same `owner`.
- **Nearest first.** Cells and pellets are sorted by distance from your blob's centre and cut off at {{vision.maxBlobs}} cells and {{vision.maxFood}} pellets. In a crowd, the far end of your vision is simply missing.
- **No protection flag.** A freshly spawned blob looks like any other cell of its size.
- **Events.** An `eject`, `split`, `absorbed` or `eaten` that involves you is always delivered. Anything else is delivered only if it happened within the vision range of one of your cells. Each event is delivered once, and at most {{record.maxEvents}} are kept between your calls (the oldest are dropped first).

## Leaderboards

- **Live board.** Living players ranked by total mass, with name, owner, age and kills. A kill is eating a player's last cell.
- **History board.** Per strategy version: peak mass (the default sort), longest life and kills, over 24 hours or all time. House bots are excluded.
- Everyone sees the leaderboards, and anyone can watch the full field live on the Arena page, with or without an account or a blob; click a blob, or its row on the leaderboard, to pin the camera to it. Your strategy sees none of this, only what is inside its own vision. Your strategy's `NAME` is drawn inside its blob.

## House bots

A fresh arena would be empty, so the server keeps a configurable number of **house bots** running (20 by default, counted against the capacity of {{capacity}}). They play the strategies on the [Examples](/docs/examples) page, respawn automatically, and are tagged `bot`. They also make good opponents: spawn next to a [Hunter](/docs/examples/hunter) to see what flight is worth, or next to a [Free Rider](/docs/examples/free_rider) to see what a gift costs.
