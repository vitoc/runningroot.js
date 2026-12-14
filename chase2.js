// chase v2 - SEARCH / CATCH phases plus a world model.
//
// Facts learned by probing the game (2026-12-14):
//  - target.direction is RELATIVE to the avatar's facing, degrees clockwise,
//    0 = straight ahead. Vision is a cone of roughly +/-60 degrees.
//  - The game never reports x,y positions, only direction + distance in view.
//  - Holding two arrows flips `facing` every frame, so move on one axis at a time.
//  - The game logs only when the view changes (~20-25 frames/s while moving).
//    A grabbed chicken vanishes without a new log, so after a catch press only
//    newer frames count.
//
// World model (new in v2):
//  - Self position: buildings are static landmarks. The first sighting pins a
//    building on the map; later sightings give pos = building - offset. With no
//    building in view, dead-reckon from walking direction * measured speed.
//  - Chickens: every sighting is stored as a map point with a velocity estimate,
//    so a chicken that leaves the cone can still be chased by position.
//
// CATCH:  chicken in view -> walk toward its predicted position (lead), dash
//         when lined up, turn then grab when close.
// SEARCH: no chicken in view -> go to the remembered map position; once there,
//         scan the 4 facings; with no memory, scan then expanding spiral.
const { run } = require('./runningroot');

const STEP_MS = 25;          // game logs at ~60 Hz (p50 gap 16 ms), so react faster than 50 ms
const GRAB_DIST = 70;        // press catch while closing in from this distance
const FRESH_MS = 1500;
const CATCH_DIST = 40;
const CATCH_ALIGN = 35;
const SLIDE_MIN = 45;
const SLIDE_COOLDOWN_MS = 500;
const LEAD_MS = 300;         // aim where the chicken will be this far ahead
const KEEP_FACING_DEG = 40;  // don't switch axis while the chicken is within this of ahead

// Opening book: spawn points observed in 13 runs on 2026-12-14 (the game does
// not randomize them). Map coordinates relative to the start position, +y down.
// Chicken: seen facing up at ~12 deg, ~165 away  -> about (34, -161).
// Chicken2: seen facing right at ~15 deg, ~417 away after the first catch -> about (430, -40).
// They are only a prior: if a chicken is not there, search forgets it and falls back.
// Set OPENING=off to play without this prior knowledge.
const OPENING = (process.env.OPENING || 'on').toLowerCase() !== 'off';
const OPENING_PRIORS = [
    { name: 'Chicken', p: [34, -161] },
    { name: 'Chicken2', p: [430, -40] }
];
const MEMORY_MS = 12000;     // trust a chicken's map position this long
const ARRIVE_DIST = 60;      // close enough to a remembered spot to start scanning
const STUCK_MS = 400;
const TIME_LIMIT_MS = 180000;

const FACING_ANGLE = { right: 0, down: 90, left: 180, up: 270 };
const ANGLE_FACING = ['right', 'down', 'left', 'up'];
const UNIT = { right: [1, 0], down: [0, 1], left: [-1, 0], up: [0, -1] };
const norm = a => ((a % 360) + 360) % 360;
const rel = a => { const r = norm(a); return r > 180 ? r - 360 : r; };
const facingFor = abs => ANGLE_FACING[Math.round(norm(abs) / 90) % 4];
const isChicken = t => t && (t.type === 'chicken' || /^chicken/i.test(t.name || ''));
const vec = (absDeg, d) => [Math.cos(absDeg * Math.PI / 180) * d, Math.sin(absDeg * Math.PI / 180) * d];
const bearing = (from, to) => norm(Math.atan2(to[1] - from[1], to[0] - from[0]) * 180 / Math.PI);
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
const median = xs => { const s = [...xs].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };

async function chase(root) {
    const t0 = Date.now();
    const now = () => Date.now() - t0;
    const log = (...a) => console.log(`[chase ${(now() / 1000).toFixed(1)}s]`, ...a);

    // ---------------- world model ----------------
    let pos = [0, 0];                  // our map position
    let speed = 0.065;                 // map units per ms while walking (calibrated live)
    let lastFix = -Infinity;           // last time pos came from landmarks
    const landmarks = new Map();       // building name -> [x, y]
    const chickens = new Map();        // name -> { p, v, at }
    const frameGaps = [];
    let prevFrameAt = null;
    let moving = null;                 // { dir, slide } of the current key hold
    let firstFrameAt = null;           // play time is measured from here (excludes page load)
    log('OPENING', OPENING ? 'on' : 'off');
    if (OPENING) OPENING_PRIORS.forEach((o, i) => chickens.set(o.name, { p: o.p, v: [0, 0], at: 0, prior: i + 1 }));

    let frame = { at: -Infinity, facing: null, chickens: [], buildings: [] };
    root.perceive(s => {
        const t = now();
        if (s.status === 'completed') log('STATUS', s.level, s.status);
        if (!s.facing || !Array.isArray(s.targets)) return;
        if (firstFrameAt === null) { firstFrameAt = t; log('START first game frame'); }
        if (prevFrameAt !== null) frameGaps.push(t - prevFrameAt);
        prevFrameAt = t;

        const base = FACING_ANGLE[s.facing];
        const seen = s.targets.filter(x => x && Number.isFinite(x.direction) && Number.isFinite(x.distance))
            .map(x => ({ name: x.name, type: x.type, distance: x.distance, rel: rel(x.direction), abs: norm(base + x.direction) }));
        const buildings = seen.filter(x => !isChicken(x));

        // Localize from known landmarks (median rejects a mismatched one).
        const fixes = buildings.filter(b => landmarks.has(b.name)).map(b => {
            const L = landmarks.get(b.name), o = vec(b.abs, b.distance);
            return [L[0] - o[0], L[1] - o[1]];
        });
        if (fixes.length) {
            const fix = [median(fixes.map(f => f[0])), median(fixes.map(f => f[1]))];
            // Calibrate walking speed from consecutive fixes during a plain walk.
            if (moving && !moving.slide && t - lastFix < 200 && t - lastFix > 20) {
                const v = dist(fix, pos) / (t - lastFix);
                if (v > 0.01 && v < 0.3) speed = speed * 0.9 + v * 0.1;
            }
            pos = fix;
            lastFix = t;
        }
        for (const b of buildings) if (!landmarks.has(b.name)) {
            const o = vec(b.abs, b.distance);
            landmarks.set(b.name, [pos[0] + o[0], pos[1] + o[1]]);
        }

        // Chicken map points and velocities.
        const visibleChickens = seen.filter(isChicken);
        for (const c of visibleChickens) {
            const o = vec(c.abs, c.distance);
            const p = [pos[0] + o[0], pos[1] + o[1]];
            const prev = chickens.get(c.name);
            let v = [0, 0];
            if (prev && t - prev.at > 0 && t - prev.at < 500) {
                const inst = [(p[0] - prev.p[0]) / (t - prev.at), (p[1] - prev.p[1]) / (t - prev.at)];
                v = [prev.v[0] * 0.7 + inst[0] * 0.3, prev.v[1] * 0.7 + inst[1] * 0.3];
            } else if (prev) v = prev.v;
            chickens.set(c.name, { p, v, at: t });
        }

        frame = { at: t, facing: s.facing, chickens: visibleChickens, buildings };
    });

    // Dead reckoning for holds that got no landmark fix.
    async function hold(keys, ms) {
        const dir = keys.find(k => UNIT[k]);
        const slide = keys.includes('slide');
        moving = dir ? { dir, slide } : null;
        const start = now();
        await root.action(keys, ms);
        moving = null;
        if (dir && lastFix < start) {
            const k = speed * (now() - start) * (slide ? 1.8 : 1);
            pos = [pos[0] + UNIT[dir][0] * k, pos[1] + UNIT[dir][1] * k];
        }
    }

    const predicted = (name, leadMs) => {
        const c = chickens.get(name);
        const age = Math.min(now() - c.at + leadMs, 1500);   // don't extrapolate too far
        return [c.p[0] + c.v[0] * age, c.p[1] + c.v[1] * age];
    };

    // ---------------- movement with unstick ----------------
    let stuckRef = null, sidestep = null, sidestepFlip = false;
    function checkStuck(dir) {
        const cur = Object.fromEntries(frame.buildings.map(b => [b.name, b.distance]));
        const names = Object.keys(cur);
        if (!stuckRef || stuckRef.dir !== dir || names.length === 0) {
            stuckRef = { dir, buildings: cur, at: now() };
            return false;
        }
        const moved = names.some(n => stuckRef.buildings[n] === undefined || Math.abs(stuckRef.buildings[n] - cur[n]) > 2);
        if (moved) { stuckRef = { dir, buildings: cur, at: now() }; return false; }
        return now() - stuckRef.at > STUCK_MS;
    }
    async function walk(dir, extra = [], towardAbs) {
        if (sidestep) {
            if (now() < sidestep.until) { await hold([sidestep.dir], STEP_MS); return; }
            sidestep = null;
        }
        if (checkStuck(dir)) {
            const r = (towardAbs ?? Math.random() * 360) * Math.PI / 180;
            let side = (dir === 'left' || dir === 'right') ? (Math.sin(r) >= 0 ? 'down' : 'up') : (Math.cos(r) >= 0 ? 'right' : 'left');
            if (sidestepFlip) side = { up: 'down', down: 'up', left: 'right', right: 'left' }[side];
            sidestepFlip = !sidestepFlip;
            sidestep = { dir: side, until: now() + 450 };
            stuckRef = null;
            log('STUCK walking', dir, '-> sidestep', side);
            return;
        }
        await hold([dir, ...extra], STEP_MS);
    }

    // ---------------- phases ----------------
    const caught = new Set();
    let lastCatch = null, catchPressAt = -Infinity, lastSlide = -Infinity;
    let phase = 'SEARCH', scanIdx = 0, wanderIdx = 0, scannedAt = null;
    const setPhase = (p, why) => { if (p !== phase) { log(`${phase} -> ${p}`, why); phase = p; } };

    while (root.isActive() && now() < TIME_LIMIT_MS) {
        // Don't move before the game is running, or dead reckoning drifts from
        // the start point the opening book is measured from. If the game stays
        // silent, nudge it with a tap toward the first prior (up).
        if (firstFrameAt === null) {
            if (now() > 4000) await root.action('up', 20);
            await root.wait(100);
            continue;
        }
        // Just pressed catch: give the game a moment to report before deciding.
        if (frame.at <= catchPressAt && now() - catchPressAt < 120) { await root.wait(10); continue; }
        const fresh = now() - frame.at < FRESH_MS && frame.at > catchPressAt;

        if (fresh) for (const c of frame.chickens) if (caught.delete(c.name)) log('MISS', c.name, 'is still loose');
        if (lastCatch && now() - lastCatch.at > 300) {
            const stillThere = fresh && frame.chickens.some(c => c.name === lastCatch.name);
            // Vanished right after a grab from close range: count it (a wrong call
            // is undone by the MISS rule when the chicken shows up again).
            if (!stillThere && lastCatch.distance <= GRAB_DIST) {
                caught.add(lastCatch.name);
                chickens.delete(lastCatch.name);
                log('CAUGHT?', lastCatch.name, `(${caught.size} total)`);
            }
            lastCatch = null;
        }

        const visible = fresh ? frame.chickens.filter(c => !caught.has(c.name)) : [];
        const target = [...visible].sort((a, b) => a.distance - b.distance)[0];
        if (target) { scanIdx = 0; wanderIdx = 0; scannedAt = null; }
        setPhase(target ? 'CATCH' : 'SEARCH', target ? `${target.name} d=${target.distance}` : 'no chicken in view');

        if (phase === 'CATCH') {
            if (target.distance <= CATCH_DIST) {
                const dir = facingFor(target.abs);
                if (Math.abs(target.rel) > CATCH_ALIGN && dir !== frame.facing) { await hold([dir], 20); continue; }
                await hold([frame.facing, 'catch'], 60);
                lastCatch = { name: target.name, distance: target.distance, at: now() };
                catchPressAt = now();
                continue;
            }
            // Pick the walking axis. Keep the current facing while the chicken is
            // well inside the cone (hysteresis), otherwise use the leaded aim point,
            // but only if walking that way still keeps the chicken in view;
            // a noisy lead must never turn us away from a chicken we can see.
            const aimAbs = chickens.has(target.name) ? bearing(pos, predicted(target.name, LEAD_MS)) : target.abs;
            let dir = facingFor(target.abs);
            const leadDir = facingFor(aimAbs);
            if (Math.abs(rel(target.abs - FACING_ANGLE[leadDir])) < 50) dir = leadDir;
            if (frame.facing && Math.abs(target.rel) < KEEP_FACING_DEG) dir = frame.facing;
            const aligned = Math.abs(rel(target.abs - FACING_ANGLE[dir])) < 25;
            const slide = target.distance > SLIDE_MIN && aligned && dir === frame.facing && now() - lastSlide > SLIDE_COOLDOWN_MS;
            if (slide) lastSlide = now();
            // Close in with catch held, so a grab lands the moment we are in reach.
            const grab = target.distance <= GRAB_DIST && dir === frame.facing;
            const extra = [...(slide ? ['slide'] : []), ...(grab ? ['catch'] : [])];
            await walk(dir, extra, aimAbs);
            if (grab) {
                lastCatch = { name: target.name, distance: target.distance, at: now() };
                catchPressAt = now();
            }
            continue;
        }

        // SEARCH 1: go to the freshest real sighting on the map; with none,
        // to the next opening-book prior (they never expire, only get forgotten).
        const remembered = [...chickens.entries()]
            .filter(([n, c]) => !caught.has(n) && (c.prior || now() - c.at < MEMORY_MS))
            .sort((a, b) => (a[1].prior ? 1 : 0) - (b[1].prior ? 1 : 0)
                || (a[1].prior ? a[1].prior - b[1].prior : b[1].at - a[1].at))[0];
        if (remembered) {
            const [name, c] = remembered;
            const goal = predicted(name, 0);
            if (dist(pos, goal) > ARRIVE_DIST && scannedAt !== c.at) {
                await walk(facingFor(bearing(pos, goal)), [], bearing(pos, goal));
                continue;
            }
            // Arrived but not in view: scan once for this sighting, then forget it.
            if (scanIdx < 4) {
                const start = ANGLE_FACING.indexOf(facingFor(bearing(pos, goal)));
                await hold([ANGLE_FACING[(start + scanIdx) % 4]], 25);
                scanIdx++;
                await root.wait(90);
                continue;
            }
            log('lost', name, 'at its last spot, forgetting');
            chickens.delete(name);
            scanIdx = 0;
            continue;
        }

        // SEARCH 2: scan around, then expanding square spiral.
        if (scanIdx < 4) {
            await hold([ANGLE_FACING[scanIdx]], 25);
            scanIdx++;
            await root.wait(90);
            continue;
        }
        const dir = ANGLE_FACING[wanderIdx % 4];
        const legMs = 700 + 500 * Math.floor(wanderIdx / 2);
        wanderIdx = legMs > 4000 ? 0 : wanderIdx + 1;
        log('wander', dir, `${legMs}ms`);
        const until = now() + legMs;
        while (root.isActive() && now() < until
            && !(now() - frame.at < FRESH_MS && frame.at > catchPressAt && frame.chickens.some(c => !caught.has(c.name)))) {
            await walk(dir);
        }
        scanIdx = 0;
    }

    const gaps = [...frameGaps].sort((a, b) => a - b);
    const pct = p => gaps.length ? gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * p))] : NaN;
    log('FRAMES', `n=${gaps.length + 1} gap p50=${pct(0.5)}ms p95=${pct(0.95)}ms`, `speed=${speed.toFixed(3)}/ms landmarks=${landmarks.size}`);
    const play = firstFrameAt === null ? NaN : (now() - firstFrameAt) / 1000;
    log(root.perceive().completed ? 'COMPLETED' : 'STOPPED', `play=${play.toFixed(1)}s caught=${[...caught].join(',')}`);
}

if (require.main === module) {
    run(chase).catch(e => { console.error('[chase2]', e); process.exitCode = 1; });
}
module.exports = { chase };
