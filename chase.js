// chase v1 - chicken catcher for Running Root: two phases, SEARCH and CATCH.
//
// Facts learned by probing the game (2026-12-14):
//  - target.direction is RELATIVE to the avatar's facing, degrees clockwise,
//    0 = straight ahead (play.js treats it as absolute).
//  - Vision is a cone of roughly +/-60 degrees in front of the avatar.
//  - Holding two arrows flips `facing` every frame, so move on one axis at a time.
//  - The game only logs when something in view changes. After a catch nothing
//    moves, so the last snapshot goes stale: only act on fresh frames.
//  - Buildings are static, so unchanged building distances while walking = blocked.
//
// SEARCH: head to the last known bearing, else scan the 4 facings, else wander.
// CATCH:  walk the dominant axis toward the nearest chicken (keeps it in the cone),
//         slide when far and aligned, line up and press catch when close.
// Both phases share an unstick routine that sidesteps when walking into a building.
const { run } = require('./runningroot');

const STEP_MS = 50;
const FRESH_MS = 1500;       // a frame older than this is stale
const CATCH_DIST = 40;
const CATCH_ALIGN = 35;
const SLIDE_MIN = 45;
const SLIDE_COOLDOWN_MS = 500;
const MEMORY_MS = 2500;      // how long to trust a lost chicken's last bearing
const STUCK_MS = 400;        // building distances frozen this long while walking = blocked
const TIME_LIMIT_MS = 180000;

const FACING_ANGLE = { right: 0, down: 90, left: 180, up: 270 };
const ANGLE_FACING = ['right', 'down', 'left', 'up'];
const norm = a => ((a % 360) + 360) % 360;
const rel = a => { const r = norm(a); return r > 180 ? r - 360 : r; };
const facingFor = abs => ANGLE_FACING[Math.round(norm(abs) / 90) % 4];
const isChicken = t => t && (t.type === 'chicken' || /^chicken/i.test(t.name || ''));

async function chase(root) {
    const t0 = Date.now();
    const now = () => Date.now() - t0;
    const log = (...a) => console.log(`[chase ${(now() / 1000).toFixed(1)}s]`, ...a);

    // Frame bookkeeping, fed by the console stream.
    let frame = { at: -Infinity, facing: null, chickens: [], buildings: {} };
    root.perceive(s => {
        if (s.status === 'completed') log('STATUS', s.level, s.status);
        if (!s.facing || !Array.isArray(s.targets)) return;
        const base = FACING_ANGLE[s.facing];
        const buildings = {};
        for (const t of s.targets) if (!isChicken(t) && t?.name) buildings[t.name] = t.distance;
        frame = {
            at: now(),
            facing: s.facing,
            buildings,
            chickens: s.targets.filter(isChicken)
                .filter(t => Number.isFinite(t.direction) && Number.isFinite(t.distance))
                .map(t => ({ name: t.name, distance: t.distance, rel: rel(t.direction), abs: norm(base + t.direction) }))
        };
    });

    const caught = new Set();
    let memory = null;           // last sighting { name, abs, distance, at }
    let lastCatch = null;        // { name, at }
    let phase = 'SEARCH';
    let scanIdx = 0;
    let wanderIdx = 0;
    let lastSlide = -Infinity;
    let catchPressAt = -Infinity;

    // --- unstick: compare building distances while walking one direction ---
    let stuckRef = null;         // { dir, buildings, at }
    let sidestep = null;         // { dir, until }
    let sidestepFlip = false;
    function checkStuck(dir) {
        const names = Object.keys(frame.buildings);
        if (!stuckRef || stuckRef.dir !== dir || names.length === 0) {
            stuckRef = { dir, buildings: frame.buildings, at: now() };
            return false;
        }
        const moved = names.some(n => stuckRef.buildings[n] === undefined
            || Math.abs(stuckRef.buildings[n] - frame.buildings[n]) > 2);
        if (moved) { stuckRef = { dir, buildings: frame.buildings, at: now() }; return false; }
        return now() - stuckRef.at > STUCK_MS;
    }
    function startSidestep(dir, towardAbs) {
        const r = (towardAbs ?? Math.random() * 360) * Math.PI / 180;
        const horizontal = dir === 'left' || dir === 'right';
        let side = horizontal ? (Math.sin(r) >= 0 ? 'down' : 'up') : (Math.cos(r) >= 0 ? 'right' : 'left');
        if (sidestepFlip) side = { up: 'down', down: 'up', left: 'right', right: 'left' }[side];
        sidestepFlip = !sidestepFlip;   // alternate sides if we keep getting stuck
        sidestep = { dir: side, until: now() + 450 };
        stuckRef = null;
        log('STUCK walking', dir, '-> sidestep', side);
    }
    async function walk(dir, extraKeys = [], towardAbs) {
        if (sidestep) {
            if (now() < sidestep.until) { await root.action(sidestep.dir, STEP_MS); return; }
            sidestep = null;
        }
        if (checkStuck(dir)) { startSidestep(dir, towardAbs); return; }
        await root.action([dir, ...extraKeys], STEP_MS);
    }

    function setPhase(p, why) { if (p !== phase) { log(`${phase} -> ${p}`, why); phase = p; } }

    while (root.isActive() && now() < TIME_LIMIT_MS) {
        // The game only logs on change, so a quiet stream usually means "same view".
        // The exception is right after a catch press: a grabbed chicken vanishes
        // without a new log, so then only frames newer than the press count.
        const fresh = now() - frame.at < FRESH_MS && frame.at > catchPressAt;

        // A "caught" chicken that shows up again was a miss: chase it again.
        if (fresh) for (const c of frame.chickens) {
            if (caught.delete(c.name)) log('MISS', c.name, 'is still loose');
        }
        // Confirm a catch: a chicken grabbed at close range then vanished.
        // (One that merely ran out of the cone is un-caught by the rule above.)
        if (lastCatch && now() - lastCatch.at > 300) {
            const stillThere = fresh && frame.chickens.some(c => c.name === lastCatch.name);
            if (!stillThere && lastCatch.distance <= 25) {
                caught.add(lastCatch.name); log('CAUGHT?', lastCatch.name, `(${caught.size} total)`); memory = null;
            }
            lastCatch = null;
        }

        const visible = fresh ? frame.chickens.filter(c => !caught.has(c.name)) : [];
        const target = visible.sort((a, b) => a.distance - b.distance)[0];
        if (target) { memory = { ...target, at: now() }; scanIdx = 0; wanderIdx = 0; }
        setPhase(target ? 'CATCH' : 'SEARCH', target ? `${target.name} d=${target.distance}` : 'no chicken in view');

        if (phase === 'CATCH') {
            const dir = facingFor(target.abs);
            if (target.distance <= CATCH_DIST) {
                if (Math.abs(target.rel) > CATCH_ALIGN && dir !== frame.facing) {
                    // Turn first (short tap), grab on the next tick once it is ahead.
                    await root.action(dir, 20);
                    continue;
                }
                await root.action([frame.facing, 'catch'], 60);
                lastCatch = { name: target.name, distance: target.distance, at: now() };
                catchPressAt = now();
                continue;
            }
            // Dash in whenever lined up and the slide is off cooldown, so the
            // chicken has less time to break sideways out of the cone.
            const aligned = Math.abs(rel(target.abs - FACING_ANGLE[dir])) < 25;
            const slide = target.distance > SLIDE_MIN && aligned && dir === frame.facing
                && now() - lastSlide > SLIDE_COOLDOWN_MS;
            if (slide) lastSlide = now();
            await walk(dir, slide ? ['slide'] : [], target.abs);
            continue;
        }

        // SEARCH
        if (memory && now() - memory.at < MEMORY_MS && !caught.has(memory.name)) {
            await walk(facingFor(memory.abs), [], memory.abs);
            continue;
        }
        if (scanIdx < 4) {
            const start = memory ? ANGLE_FACING.indexOf(facingFor(memory.abs)) : 0;
            await root.action(ANGLE_FACING[(start + scanIdx) % 4], 25);
            scanIdx++;
            await root.wait(90);
            continue;
        }
        // Expanding square spiral: right, down, left, up with growing legs.
        const dir = ANGLE_FACING[wanderIdx % 4];
        const legMs = 700 + 500 * Math.floor(wanderIdx / 2);
        wanderIdx = legMs > 4000 ? 0 : wanderIdx + 1;
        log('wander', dir, `${legMs}ms`);
        const until = now() + legMs;
        while (root.isActive() && now() < until
            && !(now() - frame.at < FRESH_MS && frame.chickens.some(c => !caught.has(c.name)))) {
            await walk(dir);
        }
        scanIdx = 0;
    }
    log(root.perceive().completed ? 'COMPLETED' : 'STOPPED', `caught=${[...caught].join(',')}`);
}

if (require.main === module) {
    run(chase).catch(e => { console.error('[chase]', e); process.exitCode = 1; });
}
module.exports = { chase };
