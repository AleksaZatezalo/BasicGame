"""Tit For Tat
summary: Feeds whoever fed it last, and nobody else.
concepts: reciprocity, repeated games
level: intermediate
try: Pit it against Bayes Trader (who gives first) and Free Rider (who never repays). Then add an opening gift to a stranger, as Axelrod's winner did, and see whether Free Rider exploits it.
"""
import math

NAME = "Tit For Tat"

REACH = 90        # eject when the other cell's edge is this close: a pellet flies about 150 units
PATIENCE = 20.0   # seconds we keep trying to repay a gift
MIN_MASS = 100    # never give below this
COST = 12         # what a gift costs us
GIFT = 24         # what a gift adds to the receiver (a different player who absorbs it gains this)
COOLDOWN = 5.0    # the engine lets a player eject once per this many seconds, and drops an earlier one
EAT = 1.2
DANGER = 130
SPEED = 1200

# Reciprocity in a repeated game: no first move, no grudges, no scorekeeping beyond the last
# gift. It repays exactly one gift with one gift, and the only way to be fed by it is to have
# fed it. The same rule defeats a free rider (who is never fed twice) and rewards a partner
# (who is fed back every time).
#
# The debt is "owed" to the owner of the last pellet that we ourselves absorbed. We only
# honour it with someone who can't eat us: a hand held out by something much bigger might be bait.
# A gift costs us COST and is worth GIFT to the receiver, so a pair that keeps trading each ends up
# ahead (GIFT - COST per exchange), and the only way to lose is to give to someone who never gives back.


def tick(view, mem, rng):
    me = view.me
    width, height = view.world.width, view.world.height

    for e in view.events:
        if e.type != "absorbed":
            continue
        if e.by == me.id and e.owner != me.id:  # we took a pellet that someone ejected: a gift
            mem["owed"] = [e.owner, view.t, 0]  # [who, when, shots fired]
        elif e.owner == me.id and mem.get("owed") and e.by == mem["owed"][0]:
            del mem["owed"]  # our pellet reached them: quits

    owed = mem.get("owed")
    if owed and (view.t - owed[1] > PATIENCE or owed[2] >= 2):
        del mem["owed"]  # give up on a debt we can't deliver
        owed = None

    threats = [b for b in view.blobs if b.mass >= EAT * me.mass]
    close = [b for b in threats if gap(me, b) < DANGER]
    if close:
        return {"move": flee(me, close, width, height)}

    if owed and me.mass >= MIN_MASS:
        after = EAT * (me.mass - COST)  # a gift must not leave us edible by the one we feed
        target = next((b for b in view.blobs if b.owner == owed[0] and b.mass + GIFT < after), None)
        if target:
            edge = gap(me, target) - 2 * math.sqrt(me.mass)
            flight = 1 - math.sqrt(max(0.0, 1 - edge / 150))  # seconds the pellet takes to get there
            angle = math.atan2(target.y + target.vy * flight - me.y, target.x + target.vx * flight - me.x)
            if edge <= REACH and view.t - mem.get("shot", -99.0) > COOLDOWN:
                mem["shot"] = view.t
                owed[2] += 1
                return {"move": angle, "eject": angle}
            return {"move": angle}  # first get close enough for the pellet to land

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
