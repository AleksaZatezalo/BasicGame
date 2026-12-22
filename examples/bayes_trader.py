"""Bayes Trader
summary: Gives to neighbours it expects to repay, keeping a Beta belief about each one and updating it with Bayes' rule.
concepts: Bayesian updating, trust game, reputation
level: advanced
try: Change BENEFIT: at 12 or less it never gives, at 100 it feeds everyone. Then replace the learned prior in p() with a fixed 0.5 and watch what a stream of respawning strangers does to it.
"""
import math

NAME = "Bayes Trader"

COST = 12        # what a gift costs us: the eject cost
GIFT = 24        # what a gift adds to the receiver (a different player who absorbs it gains this)
BENEFIT = 36     # what a partner who repays is worth to us (one repayment is GIFT, so this assumes 1.5 of them). A belief about the future, not a rule
COOLDOWN = 5.0   # the engine lets a player eject once per this many seconds, and drops an earlier one
WINDOW = 20.0    # seconds we wait for a repayment before we read silence as a "no"
REACH = 90       # eject when the other cell's edge is this close: a pellet flies about 150 units, then rests
NEAR = 250       # only look for partners this close; chasing a runner wastes time
MIN_MASS = 200   # never give below this
EAT = 1.2
DANGER = 130
SPEED = 1200

# The trust game. Giving is a gamble: we pay now and hope to be paid back later. Our belief
# about a neighbour is a Beta distribution over "the chance they repay", and Bayes' rule for a
# yes/no outcome is just counting: one more repayment adds 1 to a, one more silence adds 1 to
# b. We give only while the expected value is positive: P(repay) x BENEFIT > COST.
#
# Reputation lives in the owner id, and an id is new after a respawn: whoever dies comes back
# as a stranger. So a fixed, optimistic prior for strangers gets farmed by every respawn. The
# prior here is learned instead: it is the rate at which strangers have repaid so far (`pool`).
# That is Bayesian updating at two levels: about each neighbour, and about newcomers in general.
#
# A pellet is absorbed by whoever it touches first, so we approach before we eject, aim ahead
# of a moving target, and start the repayment clock only when an `absorbed` event tells us the
# gift actually arrived.


def tick(view, mem, rng):
    me = view.me
    width, height = view.world.width, view.world.height
    trust = mem.setdefault("trust", {})      # owner -> [repayments, silences] seen from them
    pool = mem.setdefault("pool", [2, 2])    # the same, for strangers' first outcome
    waiting = mem.setdefault("waiting", {})  # owner -> when our gift reached them

    def p(owner):
        a, b = trust.get(owner, (0, 0))
        prior = pool[0] / (pool[0] + pool[1])  # what a stranger is likely to do
        return (2 * prior + a) / (2 + a + b)   # mean of Beta(2*prior + a, 2*(1 - prior) + b)

    def learn(owner, repaid):
        a, b = trust.pop(owner, (0, 0))
        if a + b == 0:
            pool[0 if repaid else 1] += 1    # a stranger's first move (repaying, or giving) teaches us about strangers
        trust[owner] = [a + 1, b] if repaid else [a, b + 1]
        while len(trust) > 40:               # keep mem small: forget the neighbour we heard of longest ago
            del trust[next(iter(trust))]

    for e in view.events:
        if e.type != "absorbed":
            continue
        if e.owner == me.id:                 # a pellet of ours was absorbed by e.by
            waiting.setdefault(e.by, view.t)
        elif e.by == me.id:                  # we absorbed a pellet of e.owner: they gave to us
            learn(e.owner, True)
            waiting.pop(e.owner, None)
    for owner, since in list(waiting.items()):
        if view.t - since > WINDOW:
            learn(owner, False)
            del waiting[owner]

    threats = [b for b in view.blobs if b.mass >= EAT * me.mass]
    close = [b for b in threats if gap(me, b) < DANGER]
    if close:
        return {"move": flee(me, close, width, height)}

    nearest = {}  # the nearest cell of each owner: view.blobs is sorted nearest first
    for b in view.blobs:
        nearest.setdefault(b.owner, b)
    after = EAT * (me.mass - COST)  # a gift must not leave us edible by the one we feed
    partners = [b for o, b in nearest.items()
                if b.mass + GIFT < after and o not in waiting and p(o) * BENEFIT > COST and gap(me, b) < NEAR]
    if partners and me.mass >= MIN_MASS:
        target = max(partners, key=lambda b: p(b.owner))  # the most trusted; ties go to the nearest
        edge = gap(me, target) - 2 * math.sqrt(me.mass)  # between the two edges
        flight = 1 - math.sqrt(max(0.0, 1 - edge / 150))  # seconds the pellet takes to get there
        angle = math.atan2(target.y + target.vy * flight - me.y, target.x + target.vx * flight - me.x)
        if edge <= REACH and view.t - mem.get("shot", -99.0) > COOLDOWN:
            mem["shot"] = view.t
            return {"move": angle, "eject": angle}
        return {"move": angle}

    for f in sorted(view.food, key=lambda p: -p.mass / (math.hypot(p.x - me.x, p.y - me.y) + 20)):
        if all(gap(f, t) > DANGER for t in threats):  # best first, but never inside a danger zone
            return {"move": math.atan2(f.y - me.y, f.x - me.x)}
    return {"move": math.atan2(height / 2 - me.y, width / 2 - me.x)}


def gap(a, b):
    """Distance from a point `a` to the edge of cell `b`."""
    return math.hypot(a.x - b.x, a.y - b.y) - 2 * math.sqrt(b.mass)


def flee(me, threats, width, height):
    fx = fy = 0.0
    for t in threats:
        d = math.hypot(me.x - t.x, me.y - t.y) or 1.0
        push = 1.0 / (max(gap(me, t), 0.0) + 30.0)
        fx += (me.x - t.x) / d * push
        fy += (me.y - t.y) / d * push
    away = math.atan2(fy, fx)

    reach = 1.5 * SPEED / math.sqrt(me.mass)
    margin = 2 * math.sqrt(me.mass) + 20
    for k in (0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6):
        angle = away + 0.5 * k
        x, y = me.x + reach * math.cos(angle), me.y + reach * math.sin(angle)
        if margin < x < width - margin and margin < y < height - margin:
            return angle
    return away
