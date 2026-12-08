# Exhaustive Search implementation

Approved scope: active profile, verified seven-day publication window, enabled searches and known boards first, bounded directory exploration, configurable 60-minute sessions, and continuation of the original window. Preserve distinct requisitions and qualify any saturation claim.

## Checkpoints

- [x] Correct vacancy identity, Greenhouse publication dates on ingestion, malformed discovery records, false completion on empty advancing pages and failed pulls. Server suite passed 150/150.
- [x] Batch ranking SQL, remove redundant queue reads and dispatch queued work during source requests. Server suite passed 150/150. On the same database, five warm ranking passes measured 630–699 ms for all 104 searches. The identity lookup now uses URL, primary key and application URL indexes.
- [x] Persist and expose the additional mode through the discovery worker, dashboard, and CLI. Verified stable window across a SQLite reopen, cursor continuation, role and board priority, bounded directories, rate-limit backoff, and qualified saturation.
- [x] Run paired discovery replay, full regression suite and typecheck. The regression suites passed 158 server tests and 31 dashboard tests. The production dashboard built successfully, and a real worker reopened a temporary SQLite campaign and resumed the original window.

The pre-change audit measured 62 fresh strong matches across 182.3 minutes in six comparable timed runs. Five historical ranking passes took 42–47 seconds each. The read-only grouped query prototype matched all 104 configured ranking inputs in about 0.6 seconds.

## Paired replay

Five alternating runs per mode started from fresh in-memory databases with the same profile, 2-second ceiling, and five pages drawn from the existing 30-vacancy capture. The publication dates were set to one day before the replay so the fixture could exercise the rolling target. Source latency was 10 ms per page. Detail requests returned the captured description when present.

| Mode | Median runtime | Listing pulls | Detail requests | Retained jobs | Fresh strong |
|---|---:|---:|---:|---:|---:|
| Adaptive | 50 ms | 1 | 0 | 6 | 6 |
| Exhaustive Search | 159 ms | 5 | 8 | 21 | 14 |

With two fixture pages and a 300 ms delay on the second, the first candidate worker started at a median of 17 ms versus 318 ms before dispatch was reordered. All five updated runs made two pulls and saved both vacancies.

The replay verifies the application behavior against a fixed corpus. Live provider yield, rate limits, and market recall will vary. JobSpy subprocess pulls are counted, while its internal HTTP requests remain unavailable to the Node process.

## Operation

- Choose **Exhaustive Search** on Discovery. Start a 60-minute session or select a different budget. Resume incomplete searches in **Recent discovery runs**.
- CLI start `discover --mode exhaustive --minutes 60`. Add `--duplicate-pages 3` or `--directory-batches 2` to change the default limits for a new campaign. Resume with `discover --mode exhaustive --resume RUN_ID --minutes 60`.
- Each session has a 2,000-pull safeguard. Ranked feeds that return repeated pages or hit a provider cap report their limits. Work blocked by a provider or still queued stays incomplete.
- Resume requires the original profile so the campaign cannot write match decisions for a different active profile. If the profile has changed, restore it to resume or start a fresh run.
