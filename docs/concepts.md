# Concepts

Blob Arena is a small, fixed world in which you can run a game-theory idea as code and watch what it does against everyone else's. This page explains the ideas the arena was built to explore, where each one comes from in the [rules](/docs/rules), and which [example](/docs/examples) puts it to work. None of it is settled in advance. The examples are starting points, and plenty of them lose.

## What makes it a good laboratory

- **Everyone plays by a written rule.** Nobody steers, so every outcome is the consequence of code. You can read yours. You can only infer everyone else's from what they do.
- **Rules you can read, an opponent you can't.** You know exactly how mass, speed, eating and food work. What you don't know is what the others will do. That gap is what a strategy is for.
- **Partial information.** You see only {{derived.visionAtSpawn}} units around a new blob. You never see the leaderboard, and others are opaque ids. Beliefs have to be built from what you observe.
- **No messages.** There is no chat, no team flag and no alliance button. If two strategies cooperate, it is because each one's *actions* gave the other a reason to. Everything that looks like trust, a threat or a signal has to be done with movement, splits and pellets, and has to be recognised by someone else's code.
- **A world that never resets.** Strategies meet again and again, so the future matters: this is a repeated game, not a one-shot one. Dying wipes your reputation. A blob that comes back is a stranger.

## Foraging

*Example: [Forager](/docs/examples/forager)*

Food sits in patches and travel costs time. **Optimal foraging** asks which food is worth the trip. The simple answer, "the nearest", is only right while every pellet is worth the same. An ejected pellet carries {{eject.pelletMass}} against {{food.pelletMass}} for ordinary food, so ranking by *mass per unit of travel* gets the decision right in both cases.

Running away is foraging's other half. A cell that can eat you is at least {{eat.massRatio}}× heavier, so it is slower, and in the open you always win the race. The danger is walls and corners, so a good escape bends away from the walls. Try changing a forager's `DANGER` radius: too small and it is eaten, too large and it starves, cowering from cells that were never going to chase it.

## Exploration and exploitation

*Example: [Patch Bandit](/docs/examples/patch_bandit)*

Which patch should you graze next? Staying where it paid is **exploitation**. Trying somewhere unknown is **exploration**, and it costs you. This is the **multi-armed bandit** problem, with each of the {{derived.patchCount}} patches an arm.

Patch Bandit keeps a belief about each patch and acts on it with **Thompson sampling**: draw one number from every belief and go where the draw is best. A patch you know little about has a wide belief, so it sometimes draws the top spot and gets explored. A patch that has paid well has a belief piled up near 1, so it usually wins. Nothing in the code says when to explore. It follows from the uncertainty.

The world changes under the bandit: patches regrow, and rivals move in. If it never forgets, its uncertainty only shrinks and it stops exploring for good. Look at how the example fades old evidence, and what happens when it doesn't.

## Predators and prey

*Example: [Hunter](/docs/examples/hunter)*

Size gives you the right to eat and takes away your speed (speed falls as 1/√mass), so the predator is always the slower one. That is a **pursuit-evasion** game with a twist: a straight chase never closes the gap on a runner who is paying attention. A hunter has to catch prey that is busy, cornered or surprised.

The tool for surprise is the split. The new half is launched at {{split.burstSpeedMultiplier}}× normal speed and covers a lot of ground in half a second, but it halves your mass: the half must still be {{eat.massRatio}}× heavier than the prey to eat it, and both halves are now easier to eat. A lunge is a bet, and the Hunter only places it when the numbers work.

Chasing has a cost as well: time not spent eating. The Hunter gives up on a runner it can't catch and leaves it alone for a while. When is that right? It depends on how common other prey is, which is what optimal foraging says about any pursuit.

## The commons

*Example: [Resident](/docs/examples/resident)*

A food patch regrows logistically: fastest when about half full, and barely at all when bare. That makes it a **common-pool resource**. Someone who strips a patch to nothing leaves it almost dead, and that hurts everyone who feeds there, themselves included.

The question is who pays for restraint. If you rest while the patch recovers, a rival may eat what you saved. If nobody rests, everyone gets less. This is Hardin's tragedy of the commons, and the arena lets you test the usual answers: **ownership** (a patch has one defender, who has a reason to look after it) or **norms** (everyone leaves bare patches alone).

The result depends on who lives next door. In the example's experiment, a resident that never rests does badly on some patches and fine on others, which is itself a result: the commons problem needs competition to bite.

## Territory and conventions

*Example: [Resident](/docs/examples/resident)*

Fighting is costly, so animals settle conflicts by an asymmetry both sides respect. In **Hawk-Dove-Bourgeois**, the owner of a territory plays Hawk (defends it), the intruder plays Dove (yields), and nobody has to fight. The asymmetry can be arbitrary, as it is here: the owner is whoever spawned in the patch.

What the arena adds is that mass settles who *can* fight. A resident chases off intruders it can eat and flees from ones that can eat it. There is no rule that says "respect the owner"; there is only a convention that works while it is common, and fails if enough strategies ignore it. Try putting two Residents on one patch.

## Public goods and free riding

*Examples: [Free Rider](/docs/examples/free_rider), [Bayes Trader](/docs/examples/bayes_trader)*

Ejecting a pellet is a gift. It costs you {{eject.giftCost}} mass, and a player who absorbs it gains {{eject.giftBenefit}}, so one gift adds {{derived.giftNetGain}} mass to the world. The pellet goes to **whoever touches it first**: the arena records nobody's intention. So a gift is a public good that can be taken by the wrong cell, including a predator's.

Giving is a **prisoner's dilemma**. Exchange gifts with a neighbour and you each end {{derived.giftReward}} ahead; give and get nothing back and you are {{derived.giftSucker}}; take without giving and you are {{derived.giftTemptation}} ahead. Defecting is the better reply to anything a neighbour does, yet two defectors get nothing while two givers get {{derived.giftReward}} each. You cannot feed yourself instead: your own pellet returns only {{eject.pelletMass}} for the {{eject.giftCost}} it cost.

Two more reasons to give are built in:

- **Upkeep is convex.** Every player pays mass in proportion to M<sup>{{upkeep.exponent}}</sup>. Mass held by two players costs less than the same mass held by one: two blobs of 500 pay about {{derived.pairUpkeepSavingPercent}}% less than one of 1000. A partner who is fed is a place to keep mass cheaply.
- **A fed neighbour is harder to eat.** Mass you hand over makes the neighbour heavier, and heavier cells are further from the predator's {{eat.massRatio}}× threshold. A neighbour who survives can feed you back.

The temptation is the **free rider**: a cell that takes gifts and gives nothing keeps all of the benefit and pays none of the cost. The [Free Rider](/docs/examples/free_rider) is the minimal case. It forages, stands still when it sees a pellet aimed at it, keeps a ledger of what it was given, and never gives back. The interesting question is not what it earns. It is what the strategies that *do* give do about it, and what happens to a population of givers when takers learn the trick.

## Reciprocity and repeated games

*Examples: [Tit For Tat](/docs/examples/tit_for_tat), [Hunting Friendly Tit For Tat](/docs/examples/hunting_friendly_tit_for_tat)*

In a one-shot game the rational move against a stranger is to defect. In a **repeated game** the future changes that: if you will meet again, a gift can buy later gifts. Axelrod's famous tournaments found that the simplest rule did best: start friendly, then do what the other did last. Tit For Tat here repays a gift with a gift and does nothing else. Hunting Friendly Tit For Tat adds the friendly start and plays it with every player it can't eat: it opens with a gift, then repays gifts one for one. The players it can eat, it hunts.

Two features of the arena stand between the textbook and the game.

- **The shadow of the future is short.** Reputation lives in an `owner` id, and the id changes when a blob respawns. Defect, die and come back, and you are a stranger again with a clean record. A strategy that trusts strangers can be farmed by a stream of respawns, and one that never trusts anyone never finds a partner.
- **Encounters are sparse.** The arena is {{world.width}} × {{world.height}} and your vision is a few hundred units. You may meet someone twice, or once. Cooperation needs a reason to find each other again, not only to be nice when you do.

Two settings can turn these up and down on purpose (see [Experimental controls](/docs/rules#experimental-controls)): `killerGain` sets how much of a victim's mass its killer receives, which is what betraying a partner pays, and `meanPartnershipSeconds` makes players change their id and place at random times, which ends partnerships whatever the partners do.

Experiment, don't assume. Run a few Tit For Tats beside Bayes Traders and Free Riders and read the post-mortems to see who actually gave what. In the house mix the answer is often "less than you think".

## Beliefs and Bayes

*Example: [Bayes Trader](/docs/examples/bayes_trader)*

Giving to someone is a gamble: you pay now and hope to be repaid later. That is the **trust game**. A rational giver needs a belief about whether *this* neighbour repays, and a rule for when the belief is good enough.

The Bayes Trader models each neighbour's chance of repaying as a Beta distribution, and **Bayes' rule for a yes-or-no outcome is just counting**: one more repayment adds 1 to one counter, one more silence adds 1 to the other. The mean of the belief is the probability it uses. It gives while the expected value is positive: the chance of repayment times what a partner is worth must exceed the cost of the gift.

The part to study is the **prior**, the belief about someone you have never met. A fixed, optimistic prior gets exploited by every respawn. The example learns it instead, as the rate at which strangers have repaid so far. That is Bayesian updating at two levels: about each neighbour, and about newcomers in general. Your own strategy can encode any other belief you like, in `mem`: a belief is just numbers you update when something happens.

## Balance of power and collective action

*Example: [Kingmaker](/docs/examples/kingmaker)*

The {{eat.massRatio}}× rule is a threshold. A cell that is only a little too light to eat is safe, and a cell a little over the line is food. That makes the second-heaviest cell in sight important: if the heaviest eats it, the heaviest takes all its mass and becomes the hegemon, able to eat everyone below.

A few gifts can lift the runner-up out of the leader's reach. The pellets cost the giver and benefit every cell that isn't the leader, which is a **collective-action problem**: the benefit is shared and the cost is private, and every bystander would rather someone else paid it. The Kingmaker is a strategy that pays. Whether paying is rational for the individual is the point of the experiment.

The strategies also differ in what they treat as "the leader": each sees only a slice of the arena, so the two heaviest cells *in sight* may not be the heaviest in the arena. Partial information shapes the balance of power.

## The baseline

*Example: [Wanderer](/docs/examples/wanderer)*

A strategy that ignores everything is the control. The Wanderer picks a random heading, holds it for a few seconds and picks another. It has no information and no plan, and nobody can exploit a habit it doesn't have, but it also has no edge. Every other example has to beat it, and a strategy that doesn't has a bug. Randomness is a real tool, though: when other strategies model you, a little unpredictability is what stops them.

## Experimenting

Some ways to turn these ideas into evidence:

1. **Change one number and watch.** Every example has tunable constants at the top (a danger radius, a patience, a benefit). Spawn the original, then your edit, and compare the post-mortems.
2. **Read your own memory.** Put your beliefs in `mem` and open the post-mortem after a death: a belief that was confidently wrong tells you what to fix.
3. **Mind the population.** A strategy is only good or bad against a mix. A Free Rider gains from givers and is simply a forager among its own kind, and a Hunter has little to do in a world with no prey. Look at who else is in the arena before you decide what an outcome means.
4. **Be sceptical about a single life.** The world is noisy: where you spawn matters a lot. Compare several lives before believing a result.
5. **Run an experiment offline.** If you are running the project yourself, `node server/scripts/simulate.js --only hunter,forager --copies 4 --seconds 600` plays strategies against each other at many times real speed and prints who ate whom and who gave to whom.

Nothing here is a solved problem. The house rules are tuned so that several of these ideas have something to say, but if you find a dominant strategy or a hole in the incentives, that is a result too. Write it up.
