# chase: strategies for Running Root

A series of strategies built on `runningroot.js`, from a first
two-phase searcher to `chase4.js`, which reaches **"Time played: 3s"** on the
level-complete screen. All of them use only the `root` API (`perceive`,
`action`, `wait`, `isActive`). They read no hidden game state and use no
hard-coded map.

## Files

| File | What it is |
| --- | --- |
| `chase4.js` | **Latest (v4.3).** Scan, explore during the egg window, park next to an egg, grab on hatch, chase the next one. |
| `chase3.js` | v3: first version built around the game rules listed below. |
| `chase2.js` | v2: SEARCH/CATCH phases with a self-built map (buildings as landmarks) and an optional opening prior (`OPENING=off` disables it). |
| `chase.js` | v1: first working two-phase (search / catch) strategy. |
| `probe.js` | Small probe used to find out that `target.direction` is relative to facing. |
| `experiments/measure.js` | Harness: runs a strategy and screenshots the LEVEL COMPLETE overlay (`logs/measure-*/end.png`). |
| `experiments/loop.sh` | Runs a strategy N times and appends one CSV row per run (`logs/loop.csv`). |
| `bench.ps1` | Older PowerShell benchmark used for v1/v2 (`results.csv`). |
| `docs/chase-v4.en.d2`, `docs/chase-v4.d2` | Strategy diagrams (English / Thai). Render at <https://play.d2lang.com>. |
| `results/` | Screenshots of 3 s runs and the 20-run loop CSV. |

## Run

```powershell
npm ci
npx playwright install ffmpeg
node .\chase4.js                                # play once (run() from runningroot.js)
node .\experiments\measure.js chase4.js 5       # 5 runs + end screenshots
bash experiments/loop.sh chase4.js 20           # 20 runs -> logs/loop.csv
```

## Game rules the strategies rely on

These were found by playing and logging. A few of them (the 3 s egg time, the
catch rule) were then confirmed by reading the game's scripts.

- `target.direction` is **relative to the facing direction**, in degrees
  clockwise, with 0 straight ahead. `play.js` treats it as absolute, so its
  heading is off whenever the avatar is not facing right.
- Vision is about 420 px within roughly ±63° of the facing direction. The log is
  printed only when the view changes, so no frames arrive while nothing moves.
- Walking speed is 300 px/s per axis, and holding two arrows walks diagonally.
  Holding two arrows also flips `facing` (down > left > right > up), which
  moves the vision cone.
- Slide (Z) is a long dash (~400 px) that ignores input and blocks catching.
- Chickens are eggs for about 3 s after load: they cannot be caught and do not
  move. Once hatched they walk slowly (~50 px/s) in random directions. They do
  not flee.
- A catch works when you are within about 18 px, **facing the chicken's main
  axis**, and press X. Facing anything else at that distance gets you pecked.
- The level completes only when every chicken is caught. Score ticks once per
  second, starting about 2 s after load.

## Results (game clock, from the end screenshots)

| Version | Result |
| --- | --- |
| v1 / v2 | ~20–60 s wall time |
| v4.3, 20 runs | Chicken2 found in 18/18 valid runs, 16/18 finished, median ~6.9 s from load, best **3s** |

The first two of the 20 runs overlapped with another run on the same machine
and are excluded.

## Benchmark (chase4.js, v4.3)

| | |
| --- | --- |
| Runs | 20 (18 valid; the first 2 overlapped with another run on the same machine) |
| Finished | 16 / 18 (all chickens found in 18 / 18) |
| Best | **Time played: 3s** on screen, 5.27 s from level load |
| Average | 7.44 s from level load (median 6.88 s, worst 14.25 s), finished runs only |
| Model | Claude Opus 5.5 (`claude-opus-5-5`) in Claude Code wrote the code; the bot itself calls no model while playing |
| Prompt | Iterative conversation rather than one prompt: summarize the docs, build a search/catch bot, tune with versioning, stay within in-game information, make 3 s stable |

Per-run data: `results/loop-v4.3.csv`. Only the best run's in-game time is
read from a screenshot; averages use wall time from level load.

## Limitations

- Tuned on this single level. The exploration heuristic is to head toward the
  buildings seen. Thresholds such as the 18 px reach and the explore deadline
  were also set on this level.
- Timing depends on Playwright round-trip latency (~30–80 ms per action) on the
  local machine.
- The current bottleneck is that the first catch lands ~4.8 s after load
  instead of ~3 s, because exploring uses most of the egg window.
