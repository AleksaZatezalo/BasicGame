"""Free Rider
summary: Forages, holds still when someone aims a pellet at it, keeps a ledger of what it was given, and never gives anything back.
concepts: defection, free riding
level: beginner
try: Put it in an arena with Bayes Trader and Tit For Tat and compare their masses after ten minutes. Who pays for the ride, and what happens when the givers stop giving?
"""
import math

NAME = "Free Rider"

EAT = 1.2
DANGER = 130
SPEED = 1200

# Defection in its purest form: a gift taken is a pure gain (it is worth 24 to whoever absorbs it
# and costs the receiver nothing), while giving costs 12 and a pellet fed to yourself returns only 10,
# so the free rider never ejects. It does cooperate in one way, and only in its own interest:
# when it sees a pellet being aimed at it, it stops so that the gift lands.
#
# It is a "test subject". Strategies that give (Bayes Trader, Tit For Tat) have to decide
# what to do about a neighbour who takes and never repays: read its ledger in the post-mortem.


def tick(view, mem, rng):
    me = view.me
    width, height = view.world.width, view.world.height

    for e in view.events:
        if e.type == "absorbed" and e.by == me.id and e.owner != me.id:
            mem["taken"] = mem.get("taken", 0) + e.mass  # the ledger of what gifts were worth to us: given is always 0
        elif e.type == "eject" and e.owner != me.id:
            toward_me = math.atan2(me.y - e.y, me.x - e.x)
            aimed = abs((e.angle - toward_me + math.pi) % (2 * math.pi) - math.pi) < 0.35
            if aimed and math.hypot(me.x - e.x, me.y - e.y) < 250:
                mem["catch_until"] = view.t + 1.0

    threats = [b for b in view.blobs if b.mass >= EAT * me.mass]
    close = [b for b in threats if gap(me, b) < DANGER]
    if close:
        return {"move": flee(me, close, width, height)}

    if view.t < mem.get("catch_until", 0.0):
        return {}  # no move: stand still and let the pellet arrive

    # Same pellet choice as Forager: mass per unit of travel, so a 10-mass gift outranks 1-mass food.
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
