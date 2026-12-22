"""Friendly TFT
summary: Opens with a gift to any player at least 80% of its size, then repays gifts one for one and gives nothing to a taker; hunts every player that is smaller.
concepts: tit-for-tat, niceness, reciprocity, predator-prey
level: intermediate
try: Put two copies in the arena and watch them trade gifts, then add Free Rider: it gets one opening gift and no more. Change PEER to 0.5 (nearly everyone is a friend) or to 1.0 (only equals and bigger) and see who becomes prey.
"""
import math

NAME = "Friendly TFT"

PEER = 0.8        # a player at least this fraction of our mass is a peer: we trade with it. A lighter one is prey
REACH = 90        # eject when the other cell's edge is this close: a pellet flies about 150 units
NEAR = 250        # make an opening gift only to a stranger this close: chasing one that walks away wastes time
OPEN_EVERY = 8.0  # seconds between opening gifts, so that a crowd of strangers can't drain us
PATIENCE = 20.0   # seconds we keep trying to repay a gift
MAX_OWED = 2      # we never owe more than this many gifts to one player
MAX_SHOTS = 2     # pellets thrown at one player for one gift before we let it go
MIN_MASS = 100    # never give below this
COST = 12         # what a gift costs us
GIFT = 10         # what a gift adds to the receiver
EAT = 1.2         # a cell eats any cell that is at least this much lighter
DANGER = 130      # flee when a threat's edge is this close to our centre
SPEED = 1200      # speed = SPEED / sqrt(mass) units per second
LUNGE = 1.0       # split when prey is within this many "half-cell reaches" (0 = never split)
CHASE = 6.0       # seconds without getting closer before we give up a chase
SULK = 20.0       # how long we then leave that player alone

# Two games, chosen by size. A player at least PEER (80%) as heavy as we are is a peer, and with
# peers we play tit for tat in its friendly form: the first move is a gift, and after that a peer
# gets one gift from us for every gift it gives us, and nothing otherwise. A peer that took our
# opening gift and never gave anything back is not fed again, and not attacked either: tit for tat
# punishes by withholding, not by escalating. Players lighter than that are prey, and we hunt
# them the way Hunter does.
#
# Size is the visible mass of everything an owner has in sight, so a player that has split counts
# once. Kindness only counts between players who can't eat each other: we never give to a cell
# that the gift would lift out of our reach (as in Tit For Tat), and anything that can eat us is
# fled from whether or not it was ever kind to us. Reputations live in the owner id, which is new
# after a respawn, so every life starts with everyone a stranger.


def tick(view, mem, rng):
    me = view.me
    width, height = view.world.width, view.world.height
    strongest = max(c.mass for c in me.cells)
    weakest = min(c.mass for c in me.cells)
    book = mem.setdefault("book", {})  # owner -> {gave, got, owed, since, shots}

    for e in view.events:
        if e.type != "absorbed":
            continue
        if e.by == me.id and e.owner != me.id:  # we took a pellet that someone ejected: a gift
            r = ledger(book, e.owner)
            r["got"] += 1
            r["owed"] = min(r["owed"] + 1, MAX_OWED)
            r["since"] = round(view.t, 1)
            r["shots"] = 0
        elif e.owner == me.id and e.by != me.id:  # our pellet reached someone, who may not be who we aimed at
            r = ledger(book, e.by)
            r["gave"] += 1
            r["owed"] = max(r["owed"] - 1, 0)
            r["shots"] = 0
    for r in book.values():
        if r["owed"] and view.t - r["since"] > PATIENCE:
            r["owed"] = 0  # a debt we couldn't deliver: let it go

    visible = {}  # owner -> the mass we can see of it
    nearest = {}  # owner -> its nearest cell: view.blobs is sorted nearest first
    for b in view.blobs:
        visible[b.owner] = visible.get(b.owner, 0.0) + b.mass
        nearest.setdefault(b.owner, b)
    peers = {o for o, m in visible.items() if m >= PEER * me.mass}

    threats = [b for b in view.blobs if b.mass >= EAT * weakest]
    close = [b for b in threats if gap(me, b) < DANGER]
    if close:
        return {"move": flee(me, close, width, height)}

    if len(me.cells) == 1 and me.mass >= MIN_MASS:  # every cell over the minimum ejects, so give from one
        after = EAT * (me.mass - COST)  # a gift must not leave the receiver able to eat us
        owing, strangers = [], []
        for o, c in nearest.items():
            if o not in peers or c.mass + GIFT >= after:
                continue
            r = book.get(o)
            if r and r["owed"] > 0:
                if r["shots"] < MAX_SHOTS:
                    owing.append(c)  # it fed us: our turn
            elif (not r or (r["gave"] == 0 and r["got"] == 0 and r["shots"] < MAX_SHOTS)) and gap(me, c) < NEAR:
                strangers.append(c)  # we have never traded: open with a gift
        target = owing[0] if owing else None
        if target is None and strangers and view.t - mem.get("opened", -99.0) >= OPEN_EVERY:
            target = strangers[0]
        if target:
            edge = gap(me, target) - 2 * math.sqrt(me.mass)  # between the two edges
            flight = 1 - math.sqrt(max(0.0, 1 - edge / 150))  # seconds the pellet takes to get there
            angle = math.atan2(target.y + target.vy * flight - me.y, target.x + target.vx * flight - me.x)
            if edge <= REACH and view.t - mem.get("shot", -9.0) > 1.5:
                r = ledger(book, target.owner)
                r["shots"] += 1
                mem["shot"] = view.t
                if r["owed"] == 0:
                    mem["opened"] = view.t
                return {"move": angle, "eject": angle}
            return {"move": angle}  # first get close enough for the pellet to land

    sulking = {o: t for o, t in mem.get("sulk", {}).items() if t > view.t}
    mem["sulk"] = sulking
    prey = next((b for b in view.blobs if b.owner not in peers and EAT * b.mass <= strongest and b.owner not in sulking), None)

    if prey:
        d = math.hypot(prey.x - me.x, prey.y - me.y)
        chase = mem.get("chase")
        if not chase or chase[0] != prey.owner:
            chase = mem["chase"] = [prey.owner, view.t, d]  # [who, last time we gained on it, closest so far]
        elif d < chase[2] - 5:
            chase[1], chase[2] = view.t, d
        elif view.t - chase[1] > CHASE:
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
        if all(gap(f, t) > DANGER for t in threats):  # best first, but never inside a danger zone
            return {"move": math.atan2(f.y - me.y, f.x - me.x)}
    return {"move": math.atan2(height / 2 - me.y, width / 2 - me.x)}


def ledger(book, owner):
    """The record for `owner`, created if need be and moved to the end; the one at the front is forgotten first."""
    r = book.pop(owner, None) or {"gave": 0, "got": 0, "owed": 0, "since": 0.0, "shots": 0}
    book[owner] = r
    while len(book) > 40:  # keep mem small
        del book[next(iter(book))]
    return r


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
