// Probe: tap each facing in turn and record what each facing sees,
// to learn whether target.direction is absolute or relative to facing.
const { run } = require('./runningroot');

async function probe(root) {
    const frames = [];
    const t0 = Date.now();
    root.perceive(s => frames.push({ t: Date.now() - t0, facing: s.facing, targets: s.targets }));

    await root.wait(1500);
    const dirs = ['right', 'down', 'left', 'up'];
    for (let cycle = 0; cycle < 4 && root.isActive(); cycle++) {
        for (const d of dirs) {
            const before = frames.length;
            await root.action(d, 25);
            await root.wait(300);
            const seen = frames.slice(before).at(-1);
            console.log(`PROBE ${d} -> facing=${seen?.facing} targets=${JSON.stringify(seen?.targets)} frames=${frames.length - before}`);
        }
    }
    // Idle check: do frames keep arriving while standing still?
    const before = frames.length;
    await root.wait(2000);
    console.log(`PROBE idle 2s frames=${frames.length - before}`);
    // Catch alone, standing still
    const b2 = frames.length;
    await root.action('catch', 60);
    await root.wait(500);
    console.log(`PROBE catch frames=${frames.length - b2}`);
}

run(probe).catch(e => { console.error(e); process.exitCode = 1; });
