"""Resident
summary: Claims the food patch it spawns in, chases off smaller intruders, yields to bigger ones and grazes its patch sustainably.
concepts: territoriality, Hawk-Dove-Bourgeois, commons
level: intermediate
try: Set LOW = -1 so it never rests and eats every pellet as it appears: on a bad day it keeps its patch bare and stalls near 200 mass. Then spawn two Residents and see who keeps a contested patch.
"""
import math

NAME = "Resident"

PATCHES = 10   # the arena is a 10 x 10 grid of food patches
LOW = 5        # rest (stop eating) when the patch is down to this many pellets...
HIGH = 15      # ...and graze again once it is back up to this many
MARGIN = 40    # the territory reaches this far past the patch edge
EAT = 1.2
DANGER = 130
SPEED = 1200

# Hawk-Dove-Bourgeois: fighting is costly, so conflicts are settled by an asymmetry that both
# sides respect. The owner plays Hawk against anyone it can eat (it chases them off, or eats
# them) and everybody plays Dove against anyone who can eat them (they flee). Mass decides
# who can; ownership is the convention that makes the owner stay and defend this patch instead
# of grazing wherever the food looks best. Which patch we own is arbitrary (the one we spawned
# in), and that is the point: any rule works as long as everyone follows it.
#
# The commons: a patch regrows fastest when it is about half full and barely at all when it is
# bare. A forager that eats every pellet it sees can hold its own patch at zero, where it
# yields almost nothing. An owner has a reason to rest: LOW and HIGH make it stop eating
# while the stock rebuilds, then resume.


def tick(view, mem, rng):
    me = view.me
    width, height = view.world.width, view.world.height
    sw, sh = width / PATCHES, height / PATCHES
    if "home" not in mem:
        mem["home"] = [int(me.x // sw), int(me.y // sh)]
    cx, cy = (mem["home"][0] + 0.5) * sw, (mem["home"][1] + 0.5) * sh

    def mine(p):
        return abs(p.x - cx) < sw / 2 + MARGIN and abs(p.y - cy) < sh / 2 + MARGIN

    bigger = [b for b in view.blobs if b.mass >= EAT * me.mass]
    close = [b for b in bigger if gap(me, b) < DANGER]
    if close:
        return {"move": flee(me, close, width, height)}

    intruders = [b for b in view.blobs if EAT * b.mass <= me.mass and mine(b)]
    if intruders:
        b = intruders[0]
        lead = min(math.hypot(b.x - me.x, b.y - me.y) * math.sqrt(me.mass) / SPEED, 1.5)
        return {"move": math.atan2(b.y + b.vy * lead - me.y, b.x + b.vx * lead - me.x)}

    if any(mine(b) for b in bigger):  # a stronger cell has taken our patch: graze elsewhere, safely
        meal = next((f for f in view.food if all(gap(f, t) > DANGER for t in bigger)), None)
    else:
        food = [f for f in view.food if mine(f)]
        stock = sum(1 for f in food if f.mass < 5)  # ordinary pellets: the part that regrows
        if stock <= LOW:
            mem["rest"] = True
        elif stock >= HIGH:
            mem["rest"] = False
        meal = next((f for f in food if f.mass >= 5 or not mem.get("rest")), None)  # never leave a gift lying
    if meal:
        return {"move": math.atan2(meal.y - me.y, meal.x - me.x)}

    if math.hypot(cx - me.x, cy - me.y) > 40:  # nothing to eat: wait in the middle of the patch
        return {"move": math.atan2(cy - me.y, cx - me.x)}
    return {}  # no move: stop and let the patch regrow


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
