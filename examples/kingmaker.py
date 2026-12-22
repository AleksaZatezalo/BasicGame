"""Kingmaker
summary: Props up the second-heaviest cell in sight with gifts, so that the heaviest can no longer eat it.
concepts: balance of power, collective action
level: advanced
try: Spawn it next to a Hunter and a Forager and watch who it backs. Then set MAX_SHORT = 0 (never help) and compare how often the runner-up gets eaten.
"""
import math

NAME = "Kingmaker"

MAX_SHORT = 60   # only help if this much mass (about three gifts) would make the runner-up safe
REACH = 90       # eject when the runner-up's edge is this close: a pellet flies about 150 units
PAUSE = 20.0     # after a gift is intercepted, leave the matter alone this long
MIN_MASS = 150   # never give below this
COST = 12        # what a gift costs us
GIFT = 24        # what a gift adds to the receiver (a different player who absorbs it gains this)
COOLDOWN = 5.0   # the engine lets a player eject once per this many seconds, and drops an earlier one
EAT = 1.2
DANGER = 130
SPEED = 1200

# Balance of power. A cell that eats the runner-up takes all its mass and becomes the hegemon,
# which can then eat everyone. The 1.2x rule is a threshold, so a few gifts can lift the
# runner-up out of the leader's reach: the pellets cost us 12 each, are worth 24 to whoever
# absorbs them, and benefit everybody but the leader. That is also why this is a
# collective-action problem: the benefit is shared, the cost is private, and every other
# bystander would rather someone else paid it.
#
# The view only shows what is nearby, so "leader" and "runner-up" mean the two heaviest cells
# in sight. A gift is a pellet that anyone can absorb, so we stand off from the leader and
# only throw when it is not about to catch the pellet.


def tick(view, mem, rng):
    me = view.me
    width, height = view.world.width, view.world.height

    for e in view.events:  # one of our pellets absorbed by someone: if it was the leader, back off
        if e.type == "absorbed" and e.owner == me.id and e.by == mem.get("leader"):
            mem["pause_until"] = view.t + PAUSE

    threats = [b for b in view.blobs if b.mass >= EAT * me.mass]
    close = [b for b in threats if gap(me, b) < DANGER]
    if close:
        return {"move": flee(me, close, width, height)}

    heaviest = {}  # owner -> its heaviest visible cell
    for b in view.blobs:
        if b.owner not in heaviest or b.mass > heaviest[b.owner].mass:
            heaviest[b.owner] = b
    ranked = sorted(heaviest.values(), key=lambda b: -b.mass)

    if len(ranked) >= 2 and me.mass >= MIN_MASS and view.t >= mem.get("pause_until", 0.0):
        leader, runner = ranked[0], ranked[1]
        short = leader.mass / EAT - runner.mass  # how much the runner-up must grow to be safe
        apart = math.hypot(leader.x - runner.x, leader.y - runner.y)
        if leader.mass > me.mass and 0 <= short <= MAX_SHORT and runner.mass + GIFT < EAT * (me.mass - COST) and apart > 150:
            mem["leader"] = leader.owner
            edge = gap(me, runner) - 2 * math.sqrt(me.mass)
            flight = 1 - math.sqrt(max(0.0, 1 - edge / 150))
            angle = math.atan2(runner.y + runner.vy * flight - me.y, runner.x + runner.vx * flight - me.x)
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
