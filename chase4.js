// chase v4 - scan, park at an egg, grab on hatch; tuned for a stable result (see v3 notes below), using only the runningroot.js API (perceive/action/wait)
// and game rules an agent can learn by experimenting. No map coordinates, no
// spawn points, no pause, no in-page code.
//
// Game rules used (learned by playing; also confirmed in the game's scripts):
//  - target.direction is relative to facing, degrees clockwise; vision 420 px, +/-63 deg.
//  - Walking is 300 px/s per axis; holding two arrows walks diagonally (both axes).
//    Facing while diagonal follows priority down > left > right > up.
//  - Slide (Z) is a ~400 px dash that ignores input and blocks catching: never used.
//  - Chickens are eggs for ~3 s after load: they don't move and can't be caught.
//    A hatched chicken walks 50 px/s in random directions; it does not flee.
//  - Catch needs: close (<= ~18 px), X pressed, facing == dominant axis toward the
//    chicken. Facing anything else while that close gets you pecked.
//  - Each catch press freezes you 0.15 s. The level completes when all are caught.
//
// Plan: scan 360 at start; build a map from buildings (pinned on first sight,
// then used to localize); use the egg window to explore toward the buildings
// seen; park next to the nearest chicken facing it and grab as it hatches;
// then go to the next one diagonally, finishing on a single axis.
const { run } = require('./runningroot');

const WALK = 0.30;                 // px per ms per axis
const REACH = 18, ALIGN = 6, PARK = 15;
const MAX_HOLD = 220;
const EXPLORE_UNTIL_MS = 1700;
const EXPLORE_LEG_MS = 300;        // explore in 0.3 s legs (~90 px per axis), scanning every 2 legs
const HATCH_MS = 2900;             // eggs hatch ~3 s after load
const TRACE = process.env.TRACE === '1';     // of the ~3 s egg window, leave time to get back
const TIME_LIMIT_MS = 120000;
const FA = { right: 0, down: 90, left: 180, up: 270 };
const UNIT = { right: [1, 0], down: [0, 1], left: [-1, 0], up: [0, -1] };
const DIRS = ['right', 'down', 'left', 'up'];
const median = xs => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

async function chase(root) {
    const T0 = Date.now(), now = () => Date.now() - T0;
    let firstAt = null;
    const since = () => (firstAt === null ? 0 : now() - firstAt);
    const log = (...a) => console.log(`[chase ${(now() / 1000).toFixed(2)}s]`, ...a);
    log('chase v4');

    // ---- perception + self-built map ----
    let pos = [0, 0], lastFix = -1;
    const marks = new Map();               // building -> [x, y], pinned on first sight
    const chicks = new Map();              // name -> { p, at, moved }
    let frame = { at: -1, facing: 'down', chickens: [] };
    root.perceive(s => {
        if (!s.facing || !Array.isArray(s.targets)) return;
        const t = now();
        if (firstAt === null) { firstAt = t; log('first frame'); }
        const seen = s.targets.filter(x => x && Number.isFinite(x.direction) && Number.isFinite(x.distance)).map(x => {
            const a = (FA[s.facing] + x.direction) * Math.PI / 180;
            return { name: x.name, chicken: x.type === 'chicken', d: x.distance,
                rel: x.direction > 180 ? x.direction - 360 : x.direction, off: [Math.cos(a) * x.distance, Math.sin(a) * x.distance] };
        });
        const fixes = seen.filter(x => !x.chicken && marks.has(x.name)).map(x => [marks.get(x.name)[0] - x.off[0], marks.get(x.name)[1] - x.off[1]]);
        if (fixes.length) { pos = [median(fixes.map(f => f[0])), median(fixes.map(f => f[1]))]; lastFix = t; }
        for (const x of seen) if (!x.chicken && !marks.has(x.name)) marks.set(x.name, [pos[0] + x.off[0], pos[1] + x.off[1]]);
        const chickens = seen.filter(x => x.chicken);
        for (const c of chickens) {
            const p = [pos[0] + c.off[0], pos[1] + c.off[1]], prev = chicks.get(c.name);
            // Eggs hatch ~3 s after load (the first frame is ~load when we nudge at once).
            // Position-change detection was too noisy: our own fix jitter looks like motion.
            const moved = t - firstAt > HATCH_MS;
            if (!prev) log('spotted', c.name, `d=${c.d}`, `at (${p.map(Math.round)})`);
            chicks.set(c.name, { p, at: t, moved });
        }
        frame = { at: t, facing: s.facing, chickens };
    });

    // Hold keys for ms; dead-reckon if no landmark fix arrived meanwhile.
    let lastMoveAt = -1;
    async function hold(keys, ms) {
        const start = now();
        if (keys.some(k => UNIT[k])) lastMoveAt = start;
        if (TRACE) log('hold', keys.join('+'), `${Math.round(ms)}ms`, `pos=(${pos.map(Math.round)}) facing=${frame.facing}`);
        await root.action(keys, ms);
        if (lastFix < start) for (const k of keys) if (UNIT[k]) {
            const v = WALK * (now() - start);
            pos = [pos[0] + UNIT[k][0] * v, pos[1] + UNIT[k][1] * v];
        }
    }
    async function scan() {                 // 4 short taps: 360 degrees of vision
        const order = DIRS.slice(DIRS.indexOf(frame.facing) + 1).concat(DIRS.slice(0, DIRS.indexOf(frame.facing) + 1));
        for (const d of order) { await root.action(d, 12); await root.wait(30); }
    }
    // Walk toward a map point: diagonal while the minor offset remains, then the
    // major axis alone, so we arrive facing it. Returns false when blocked.
    let blockedDir = null, blockedUntil = 0;
    async function stepToward(g, stopAt = 0) {
        const dx = g[0] - pos[0], dy = g[1] - pos[1];
        const horiz = Math.abs(dx) >= Math.abs(dy);
        const major = horiz ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
        const minor = horiz ? (dy > 0 ? 'down' : 'up') : (dx > 0 ? 'right' : 'left');
        const minorOff = Math.abs(horiz ? dy : dx), majorOff = Math.abs(horiz ? dx : dy) - stopAt;
        let keys, dist;
        if (minorOff > ALIGN && majorOff > 0) { keys = [major, minor]; dist = Math.min(minorOff, majorOff); }
        else if (minorOff > ALIGN) { keys = [minor]; dist = minorOff; }
        else { keys = [major]; dist = majorOff; }
        if (blockedDir && now() < blockedUntil && keys.includes(blockedDir)) {
            // Go around: the free axis first, then a perpendicular side step.
            keys = keys.filter(k => k !== blockedDir);
            if (!keys.length) keys = [({ right: 'down', left: 'down', up: 'right', down: 'right' })[blockedDir]];
            dist = 60;
        }
        if (dist <= 0) return true;
        const before = [...pos], fixBefore = lastFix, start = now();
        // Short holds near the target so a live sighting can stop us before we
        // walk past it (and get pecked from behind).
        const cap = Math.hypot(g[0] - pos[0], g[1] - pos[1]) < 80 ? 50 : MAX_HOLD;
        await hold(keys, Math.max(12, Math.min(cap, dist / WALK)));
        if (lastFix > start && fixBefore >= 0 && Math.hypot(pos[0] - before[0], pos[1] - before[1]) < 3) {
            blockedDir = keys[0]; blockedUntil = now() + 700;
            log('blocked', keys.join('+'), `at (${pos.map(Math.round)})`);
        }
        return true;
    }

    // ---- wait for the game, then look around ----
    while (root.isActive() && firstAt === null && now() < 30000) { await root.action('up', 15); await root.wait(120); }
    await scan();

    const caught = new Set();
    let grabbedAt = -1, grabbedName = null, grabbedFacing = null, exploreLegs = 0, explored = false, exploreKeys = null;
    while (root.isActive() && now() < TIME_LIMIT_MS) {
        // Grab result: when a chicken is caught the game logs a frame without it.
        // Only trust a frame with the same facing and no move since the grab;
        // turning away also drops a chicken from view (that was a false CAUGHT).
        if (grabbedName && frame.at > grabbedAt + 20) {
            if (frame.facing === grabbedFacing && lastMoveAt < grabbedAt && !frame.chickens.some(c => c.name === grabbedName)) {
                caught.add(grabbedName); chicks.delete(grabbedName); log('CAUGHT', grabbedName);
            }
            grabbedName = null;
        }
        const known = [...chicks.entries()].filter(([n]) => !caught.has(n));
        const dist = p => Math.hypot(p[0] - pos[0], p[1] - pos[1]);

        // Egg window, v4: ONE long diagonal leg (few API round trips) toward what we
        // have seen (chickens + buildings), then a 360 scan, then go park. While
        // walking diagonally the facing is the horizontal key, so we also see
        // sideways ahead during the leg.
        // v4.2: keep exploring for the whole egg window, not one fixed leg: a far
        // chicken first shows up at the 420 px edge, so stopping one leg short
        // (e.g. bumping a building) meant never seeing it. The deadline leaves
        // time to walk back to the nearest known egg before it hatches.
        const nearest = known.length ? Math.min(...known.map(([, c]) => dist(c.p))) : 0;
        const exploreDeadline = HATCH_MS - 450 - nearest / WALK;
        if (!explored && since() < exploreDeadline) {
            if (!exploreKeys) {
                const pts = [...marks.values(), ...[...chicks.values()].map(c => c.p)];
                const cxy = pts.length ? [pts.reduce((s, m) => s + m[0], 0) / pts.length, pts.reduce((s, m) => s + m[1], 0) / pts.length] : [pos[0] + 1, pos[1] - 1];
                exploreKeys = [cxy[0] >= pos[0] ? 'right' : 'left', cxy[1] >= pos[1] ? 'down' : 'up'];
                log('explore', exploreKeys.join('+'));
            }
            const before = [...pos];
            await hold(exploreKeys, Math.min(EXPLORE_LEG_MS, Math.max(60, exploreDeadline - since())));
            // Blocked (barely moved): drop the vertical key and keep going sideways,
            // since walking sideways also faces sideways and keeps looking ahead.
            if (Math.hypot(pos[0] - before[0], pos[1] - before[1]) < 20 && exploreKeys.length === 2) {
                exploreKeys = [exploreKeys[0]];
                log('explore blocked -> sideways', exploreKeys[0]);
            }
            // A scan costs ~0.3 s of round trips: skip it when it would overrun the deadline.
            if (++exploreLegs % 2 === 0 && exploreDeadline - since() > 400) await scan();
            continue;
        }
        if (!explored) { explored = true; exploreLegs = 0; if (HATCH_MS - since() > 700) await scan(); log('explore done', `chickens known: ${known.map(([n]) => n).join(',') || '-'}`); continue; }
        if (!known.length) {
            // Nothing known: expanding square spiral (legs 0.5, 0.5, 1, 1, 1.5 s ...),
            // starting toward the buildings seen, with a 360 scan at every corner.
            const pts = [...marks.values()];
            const c0 = pts.length ? [pts.reduce((s, m) => s + m[0], 0) / pts.length - pos[0], pts.reduce((s, m) => s + m[1], 0) / pts.length - pos[1]] : [1, 0];
            const first = Math.abs(c0[0]) >= Math.abs(c0[1]) ? (c0[0] > 0 ? 'right' : 'left') : (c0[1] > 0 ? 'down' : 'up');
            const dir = DIRS[(DIRS.indexOf(first) + exploreLegs) % 4];
            const legMs = 500 * (1 + Math.floor(exploreLegs / 2));
            exploreLegs++;
            log('spiral', dir, `${legMs}ms`);
            for (let t = 0; t < legMs && root.isActive() && !chicks.size; t += MAX_HOLD) await hold([dir], MAX_HOLD);
            await scan();
            continue;
        }
        // Target: nearest known chicken.
        const [name, c] = known.sort((a, b) => dist(a[1].p) - dist(b[1].p))[0];
        // The game logs only on change: while we stand still next to an egg there
        // are no frames, and the last one is still the truth.
        // A move that changes the view always produces a frame within a few game
        // frames, so if none came within 120 ms of our last move, the view did not
        // change and the last frame still holds (v4 lost ~1.5 s here every run).
        const fresh = now() - frame.at < 250 || frame.at > lastMoveAt || now() - lastMoveAt > 120;
        const live = fresh ? frame.chickens.find(x => x.name === name) : null;
        if (live && live.d <= REACH) {
            const a = Math.atan2(live.off[1], live.off[0]);
            const want = Math.abs(Math.cos(a)) > Math.abs(Math.sin(a)) ? (Math.cos(a) > 0 ? 'right' : 'left') : (Math.sin(a) > 0 ? 'down' : 'up');
            if (frame.facing !== want) { await hold([want], 12); continue; }
            // Still an egg: grab now and then; close to hatching, every ~100 ms.
            if (!c.moved) { await root.wait(15); if (now() - grabbedAt < (since() > HATCH_MS - 200 ? 90 : 400)) continue; }
            await root.action('catch', 30);
            grabbedAt = now(); grabbedName = name; grabbedFacing = frame.facing;
            await root.wait(40);
            continue;
        }
        if (!live && dist(c.p) <= REACH) {   // should be right here but not in view: face it
            const dx = c.p[0] - pos[0], dy = c.p[1] - pos[1];
            await root.action(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up'), 12);
            if (now() - c.at > 1500) { log('lost', name); chicks.delete(name); await scan(); }
            continue;
        }
        // Close in on a live sighting with short steps on its dominant axis, so we
        // stop at the real distance (estimates drift by ~10 px).
        if (live && live.d <= 70) {
            const a = Math.atan2(live.off[1], live.off[0]);
            const dir = Math.abs(Math.cos(a)) > Math.abs(Math.sin(a)) ? (Math.cos(a) > 0 ? 'right' : 'left') : (Math.sin(a) > 0 ? 'down' : 'up');
            const lateral = Math.abs(Math.abs(Math.cos(a)) > Math.abs(Math.sin(a)) ? live.off[1] : live.off[0]);
            const side = Math.abs(Math.cos(a)) > Math.abs(Math.sin(a)) ? (live.off[1] > 0 ? 'down' : 'up') : (live.off[0] > 0 ? 'right' : 'left');
            // Pecks happen when we are in the chicken's reach but not facing it. A
            // diagonal hold faces the horizontal key, so never go diagonal near it:
            // fix the lateral offset while still > 40 px away, then go straight in.
            const keys = live.d > 40 ? (lateral > 8 ? [side] : [dir]) : [dir];
            await hold(keys, Math.max(12, Math.min(60, (live.d - PARK) / WALK)));
            continue;
        }
        await stepToward(c.p, c.moved ? REACH * 0.5 : PARK);
    }
    log(root.perceive().completed ? 'COMPLETED' : 'STOPPED', `since_first_frame=${(since() / 1000).toFixed(2)}s caught=${[...caught].join(',')}`);
}

if (require.main === module) {
    run(chase).catch(e => { console.error('[chase3]', e); process.exitCode = 1; });
}
module.exports = { chase };
