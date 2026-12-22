"""Patch Bandit
summary: Keeps a Beta belief about each food patch and samples it to decide where to graze next.
concepts: exploration vs exploitation, Thompson sampling
level: intermediate
try: Run two or three Patch Bandits and watch them spread out. Then set FORGET to 100000 (never forget) and see how it camps on whatever paid first.
"""
import math

NAME = "Patch Bandit"

PATCHES = 10     # the arena is a 10 x 10 grid of food patches
PRIOR = (2, 2)   # Beta(a, b) for a patch we know nothing about: "probably average"
WORTH = 8        # a visit counts as a success if it paid at least this much mass
FORGET = 60.0    # half-life of what we learned, in seconds: patches regrow and rivals move
REGROW = 20.0    # a patch we just stripped needs about this long to recover
STAY = 8.0       # typical grazing time, to weigh travel against payoff
GIVE_UP = 100    # leave a patch when its nearest pellet is farther than this
MAX_STAY = 25.0
EAT = 1.2
DANGER = 130
SPEED = 1200

# Each patch is an arm of a bandit. Our belief about arm i is Beta(a, b): a-1 good visits and
# b-1 bad ones, on top of the prior. Thompson sampling: draw one number from every belief and
# go to the arm with the best draw, discounted by travel time. A patch we know little about
# has a wide belief, so it sometimes draws the top spot (exploration); a patch that paid well
# has a belief piled up near 1, so it usually wins (exploitation). Nothing in the code says
# when to explore: it falls out of the uncertainty.
#
# The world changes, so evidence fades (FORGET); without that, uncertainty only shrinks and
# exploration would stop for good. GIVE_UP is the patch-leaving rule from foraging theory:
# move on when the pickings here are worse than what the trip to a fresh patch would pay.


def tick(view, mem, rng):
    me = view.me
    width, height = view.world.width, view.world.height
    sw, sh = width / PATCHES, height / PATCHES

    threats = [b for b in view.blobs if b.mass >= EAT * me.mass and gap(me, b) < DANGER]
    if threats:
        return {"move": flee(me, threats, width, height)}

    beliefs = mem.setdefault("beliefs", {})  # patch -> [good visits, bad visits, when we left it]
    if "go" not in mem:
        mem["go"] = choose(me, beliefs, view.t, rng, sw, sh)

    here = pellets_in(view.food, mem["go"], sw, sh)  # nearest first
    if "m0" not in mem and patch_of(me.x, me.y, sw, sh) == mem["go"]:
        mem["m0"], mem["since"] = me.mass, view.t  # arrived: start the books on this visit

    exhausted = not here or math.hypot(here[0].x - me.x, here[0].y - me.y) > GIVE_UP
    if "m0" in mem and (exhausted or view.t - mem["since"] > MAX_STAY):
        good = me.mass - mem["m0"] >= WORTH  # leaving: record how the visit went
        s, f, _ = beliefs.get(str(mem["go"]), (0, 0, 0))
        beliefs[str(mem["go"])] = [s + good, f + (not good), int(view.t)]
        del mem["m0"]
        mem["go"] = choose(me, beliefs, view.t, rng, sw, sh)
        here = pellets_in(view.food, mem["go"], sw, sh)

    if here:
        return {"move": math.atan2(here[0].y - me.y, here[0].x - me.x)}
    cx, cy = centre(mem["go"], sw, sh)
    return {"move": math.atan2(cy - me.y, cx - me.x)}


def choose(me, beliefs, now, rng, sw, sh):
    speed = SPEED / math.sqrt(me.mass)
    best, best_score = 0, -1.0
    for i in range(PATCHES * PATCHES):
        s, f, left = beliefs.get(str(i), (0, 0, -1e6))
        if now - left < REGROW:
            continue
        fade = 0.5 ** ((now - left) / FORGET)
        p = rng.betavariate(PRIOR[0] + s * fade, PRIOR[1] + f * fade)  # one draw from our belief
        cx, cy = centre(i, sw, sh)
        score = p / (math.hypot(cx - me.x, cy - me.y) / speed + STAY)
        if score > best_score:
            best, best_score = i, score
    return best


def pellets_in(food, patch, sw, sh):
    return [f for f in food if patch_of(f.x, f.y, sw, sh) == patch]


def patch_of(x, y, sw, sh):
    col = min(max(int(x // sw), 0), PATCHES - 1)
    row = min(max(int(y // sh), 0), PATCHES - 1)
    return row * PATCHES + col


def centre(i, sw, sh):
    return (i % PATCHES + 0.5) * sw, (i // PATCHES + 0.5) * sh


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
