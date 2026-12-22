"""Forager
summary: Eats the best pellet in sight, and runs from any cell big enough to eat it.
concepts: optimal foraging, flight
level: beginner
try: Run it beside a Hunter and watch what flight costs it. Then try DANGER = 50 (too bold) and 400 (too timid), or score pellets by distance alone.
"""
import math

NAME = "Forager"

EAT = 1.2       # a cell eats any cell that is at least this much lighter
DANGER = 130    # flee when a threat's edge is this close to our centre
SPEED = 1200    # speed = SPEED / sqrt(mass) units per second: bigger means slower

# Optimal foraging: rank food by what it pays per unit of travel (mass / distance), not by
# distance alone. Ordinary pellets weigh 1, so the nearest wins; a 24-mass pellet (somebody's
# ejection) is worth a detour twenty-four times as long.
#
# Flight: a cell that can eat us is heavier, so it is slower. In open ground we always win the
# race; we only lose in corners, so the escape heading is bent away from the walls.


def tick(view, mem, rng):
    me = view.me
    width, height = view.world.width, view.world.height

    threats = [b for b in view.blobs if b.mass >= EAT * me.mass]
    close = [b for b in threats if gap(me, b) < DANGER]
    if close:
        return {"move": flee(me, close, width, height)}

    # Best pellet first, but not inside a threat's danger zone: we'd only dither at its edge.
    for f in sorted(view.food, key=lambda p: -p.mass / (math.hypot(p.x - me.x, p.y - me.y) + 20)):
        if all(gap(f, t) > DANGER for t in threats):
            return {"move": math.atan2(f.y - me.y, f.x - me.x)}
    return {"move": math.atan2(height / 2 - me.y, width / 2 - me.x)}  # nothing in sight: head for the middle


def gap(a, b):
    """Distance from a point `a` to the edge of cell `b`."""
    return math.hypot(a.x - b.x, a.y - b.y) - 2 * math.sqrt(b.mass)


def flee(me, threats, width, height):
    fx = fy = 0.0
    for t in threats:  # push away from each threat, harder the closer its edge is
        d = math.hypot(me.x - t.x, me.y - t.y) or 1.0
        push = 1.0 / (max(gap(me, t), 0.0) + 30.0)
        fx += (me.x - t.x) / d * push
        fy += (me.y - t.y) / d * push
    away = math.atan2(fy, fx)

    reach = 1.5 * SPEED / math.sqrt(me.mass)  # where 1.5 s of running would take us
    margin = 2 * math.sqrt(me.mass) + 20
    for k in (0, 1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6):  # nearest-to-straight heading that stays in bounds
        angle = away + 0.5 * k
        x, y = me.x + reach * math.cos(angle), me.y + reach * math.sin(angle)
        if margin < x < width - margin and margin < y < height - margin:
            return angle
    return away
