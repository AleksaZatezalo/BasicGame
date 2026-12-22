"""Hunter
summary: Chases the nearest cell it can eat and splits to lunge at it when it is in reach; grazes while nothing is edible.
concepts: predator-prey, pursuit-evasion
level: intermediate
try: Compare its mass with Forager's over a few minutes. Then set LUNGE = 0 (never split) and count how many chases it gives up on.
"""
import math

NAME = "Hunter"

EAT = 1.2        # a cell eats any cell that is at least this much lighter
DANGER = 130     # flee when a threat's edge is this close to our centre
SPEED = 1200     # speed = SPEED / sqrt(mass) units per second
LUNGE = 1.0      # split when prey is within this many "half-cell reaches" (0 = never split)
PATIENCE = 6.0   # seconds without getting closer before we give up a chase
SULK = 20.0      # how long we then leave that cell alone

# Pursuit-evasion: prey that is lighter than us is also faster, so a straight chase never
# closes the gap on a runner. What works is catching prey that is busy (eating, wandering),
# cornered by a wall, or surprised by a split: the new half is launched at four times
# normal speed and covers about one second's worth of travel in half a second.
# A split halves our cells, so it is only worth it if a half can still eat the prey.


def tick(view, mem, rng):
    me = view.me
    width, height = view.world.width, view.world.height
    strongest = max(c.mass for c in me.cells)
    weakest = min(c.mass for c in me.cells)

    threats = [b for b in view.blobs if b.mass >= EAT * weakest]
    close = [b for b in threats if gap(me, b) < DANGER]
    if close:
        return {"move": flee(me, close, width, height)}

    sulking = {o: t for o, t in mem.get("sulk", {}).items() if t > view.t}
    mem["sulk"] = sulking
    prey = next((b for b in view.blobs if EAT * b.mass <= strongest and b.owner not in sulking), None)

    if prey:
        d = math.hypot(prey.x - me.x, prey.y - me.y)
        chase = mem.get("chase")
        if not chase or chase[0] != prey.owner:
            chase = mem["chase"] = [prey.owner, view.t, d]  # [who, last time we gained on it, closest so far]
        elif d < chase[2] - 5:
            chase[1], chase[2] = view.t, d
        elif view.t - chase[1] > PATIENCE:
            sulking[prey.owner] = view.t + SULK  # a runner we can't catch: stop wasting time
            del mem["chase"]
            prey = None

    if prey:
        speed = SPEED / math.sqrt(strongest)
        lead = min(d / speed, 1.5)  # aim where it will be, not where it is
        angle = math.atan2(prey.y + prey.vy * lead - me.y, prey.x + prey.vx * lead - me.x)
        action = {"move": angle}
        half = strongest / 2
        reach = 2 * math.sqrt(half) + SPEED / math.sqrt(half)  # a half-cell's body plus its burst
        if (len(me.cells) == 1 and half >= 30 and strongest >= 60 and EAT * prey.mass <= half
                and 2 * math.sqrt(strongest) * 1.5 < d <= LUNGE * reach):
            action["split"] = angle
        return action

    for f in sorted(view.food, key=lambda p: -p.mass / (math.hypot(p.x - me.x, p.y - me.y) + 20)):
        if all(gap(f, t) > DANGER for t in threats):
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
