// Measure a strategy against the game's own clock. The strategy only gets the
// normal runningroot root API; this harness additionally watches the page to
// time "scene ready" (the camera prints "Current zoom" just before the level
// clock's StartTimer starts) and screenshots the LEVEL COMPLETE overlay, whose
// "Time played: Ns" is the official result.
//
// Usage: node experiments/measure.js <strategy.js> [runs]
// Estimated game time = floor(complete - ready - 2 s), since the score ticks
// once per second after a 2 s StartTimer. The screenshot is the ground truth.
const { chromium } = require('playwright');
const path = require('node:path');
const fs = require('node:fs');
const { createRunningRoot } = require('../runningroot');

async function once(strategy, outDir) {
    fs.mkdirSync(outDir, { recursive: true });
    const browser = await chromium.launch({ headless: false, channel: 'msedge' });
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const root = createRunningRoot(page, browser);
    let readyAt = null, doneAt = null;
    page.on('console', m => { if (readyAt === null && m.text().startsWith('Current zoom')) readyAt = Date.now(); });
    root.perceive(s => { if (s.completed && doneAt === null) doneAt = Date.now(); });
    try {
        await page.goto('https://runningroot.com', { waitUntil: 'networkidle' });
        await page.bringToFront();
        await strategy(root);
        await page.waitForTimeout(800);
        await page.screenshot({ path: path.join(outDir, 'end.png') });
    } finally {
        root.dispose();
        await browser.close();
    }
    const secs = doneAt && readyAt ? (doneAt - readyAt) / 1000 : null;
    return { secs, gameTimeEstimate: secs === null ? null : Math.max(0, Math.floor(secs - 2)) };
}

(async () => {
    const file = process.argv[2];
    const runs = Number(process.argv[3] || 1);
    const mod = require(path.resolve(file));
    const strategy = mod.chase || mod.play;
    for (let i = 1; i <= runs; i++) {
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const dir = path.join(__dirname, '..', 'logs', `measure-${path.basename(file, '.js')}-${stamp}`);
        const r = await once(strategy, dir);
        console.log(`MEASURE run ${i}: ready->complete=${r.secs ?? 'n/a'}s  est. game "Time played"=${r.gameTimeEstimate ?? 'n/a'}s  (${dir})`);
    }
})().catch(e => { console.error('[measure]', e); process.exitCode = 1; });
