"""Wanderer
summary: Picks a random heading, holds it for a few seconds, then picks another; it never looks at anything.
concepts: baseline, randomised play
level: beginner
try: Put a Forager next to it: same body and speed, but Forager looks at the food. Then change TURN_EVERY and see how persistence changes the ground it covers.
"""
import math

NAME = "Wanderer"

TURN_EVERY = (2.0, 6.0)  # seconds between new headings (min, max)

# The baseline every other strategy has to beat. It has no information and no plan; it eats
# whatever its body happens to touch. Randomness makes it unpredictable (nobody can exploit a
# habit it doesn't have) but also gives it no edge: it neither flees nor hunts.
#
# It holds each heading for a while instead of re-rolling every call. Re-rolling five times a
# second makes a blob jitter on the spot; a persistent random walk covers ground.


def tick(view, mem, rng):
    me = view.me
    width, height = view.world.width, view.world.height

    heading = mem.get("heading", 0.0)
    ahead_x = me.x + 100 * math.cos(heading)
    ahead_y = me.y + 100 * math.sin(heading)
    blocked = not (0 < ahead_x < width and 0 < ahead_y < height)  # about to hit a wall

    if "heading" not in mem or blocked or view.t >= mem["turn_at"]:
        mem["heading"] = rng.uniform(-math.pi, math.pi)
        mem["turn_at"] = view.t + rng.uniform(*TURN_EVERY)

    return {"move": mem["heading"]}
