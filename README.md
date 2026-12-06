# Career Ops by Diego van den Hoeven

Career Ops is a local-first alpha dashboard for finding, reviewing, and tracking Data Science and AI jobs in the Netherlands. It searches public vacancy sources and ATS boards, evaluates matches against your search profile, and keeps the application workflow in one browser interface.

The dashboard is the primary product. Command-line tools are available for diagnostics, maintenance, and development, but they are not required for normal use.

## Quick start

### Requirements

- Node.js 22.13 or newer
- npm
- Python only if you enable the optional JobSpy integration

### Install and open the dashboard

For alpha testing, use the local PowerShell setup below. Each person should clone the repository into their own folder and run their own dashboard. A dashboard instance uses one local workspace for settings, jobs, notes, and application files.

**Docker and remote server setups are optional and have not been tested for this alpha.** The local setup works without either.

```powershell
cd "Diego career ops version"
npm install
npm run dev:api
```

Open <http://127.0.0.1:4310>.

On a fresh install, the welcome guide recommends **Custom mode** and helps you pick target roles before opening Discovery. You can skip the guide and reopen it from Settings or Help. Existing dashboards start in **Diego mode** the first time they upgrade.

Keep that PowerShell window open while using the dashboard. Stop the server with `Ctrl+C` when you are finished. The first startup builds both the dashboard and API before serving them from the same local address.

For a quick installation check:

```powershell
npm run dev -- doctor
```

## Optional and untested deployment

> **Untested in this alpha.** The Docker Compose, remote server, and private browser access instructions below are for experimentation. Use the [local quick start](#quick-start) to try the dashboard.

Docker packages the Node server, dashboard, Playwright Chromium, and the optional pinned JobSpy runtime together. The Compose setup reuses the existing `data` and `config` directories, so jobs, notes, application documents, backups, and Settings changes remain on the host and survive container replacement.

Use one dashboard instance per database. Press `Ctrl+C` to stop the PowerShell server before starting Docker. Run `docker compose stop diego` before switching back to `npm run dev:api`. Let standalone scans or discovery commands using the same database finish before switching.

### Run with Docker (untested)

Install and start Docker Desktop, then run this from the project directory:

```powershell
docker compose up --build -d
Invoke-RestMethod http://127.0.0.1:4310/health
```

The first build downloads the Node, Python, and Chromium runtime layers and can take several minutes. Later starts can use:

```powershell
docker compose up -d
```

Open <http://127.0.0.1:4310> on the desktop. Stop the application manually with:

```powershell
docker compose down
```

`docker compose down` does not remove the bind-mounted data. Do not delete `data` or `config` unless you deliberately want to delete the corresponding local state. `.env.local` is passed to the container at runtime and is never copied into the image.

### Private browser access from another machine (untested)

For access from the laptop at home or away, install Tailscale on both machines and sign them into the same tailnet. With the container running, start a foreground private HTTPS proxy on the desktop:

```powershell
tailscale serve 4310
```

Open the displayed `https://...ts.net` URL on the laptop while Tailscale is connected. Press `Ctrl+C` in the Serve terminal when finished. Tailscale Serve is private to the tailnet; do not replace it with Tailscale Funnel, router port forwarding, or a publicly published Docker port. See the [Tailscale Serve documentation](https://tailscale.com/docs/features/tailscale-serve) for client setup and access-control details.

The container listens on all of its own interfaces, but Compose publishes port 4310 only on the host's `127.0.0.1`. This lets the local Tailscale proxy reach the app without exposing its unauthenticated API directly to the LAN or internet.

### Move the installation later

Stop the server before copying an installation to another computer. Copy `data`, `config`, and `.env.local` together, including any SQLite `-wal` and `-shm` files, then build and start Compose on the destination. This avoids creating a database copy from files captured at different points in time.

## Dashboard guide

### Overview

The Overview is the daily starting point. It shows:

- jobs that still need a decision;
- saved jobs and applications in preparation;
- active applications and follow-ups due;
- the highest-ranked recent matches; and
- recent discovery runs and their outcomes.

### Discovery

Discovery is the main collection workspace.

1. Choose a 5, 10, 20, or 30 minute run.
2. Compare the expected fresh strong matches, 80% likely range, chance of finding at least one or five, and matches per minute for every duration.
3. Review the **Best value** duration and whether running now, in 6 hours, in 12 hours, or tomorrow is materially better.
4. Select **Start discovery**.
5. Watch the live clock, active work, freshness counts, scheduler decisions, and source trace.
6. Review the completed run, then open new jobs from Overview or Jobs.

Only one discovery run can be active at a time. Repeated starts attach to the existing run instead of creating competing collectors. **Cancel safely** stops new work and preserves completed results.

The Discovery page also provides:

- **Add a vacancy by URL** for importing and saving one public vacancy directly;
- description-enrichment status and a **Run due now** action; and
- expandable history with source-level results and technical traces.

### Jobs

Jobs is the review table. It combines strong and possible matches by default and provides quick views for new, saved, submitted, declined, active, and expired jobs. Filters cover match state, role family, source/provider, work arrangement, commute accessibility, review state, and application stage.

Open a job to see the complete evidence behind its classification and score: role evidence, location evidence, source history, points ledger, description, and discovery trace. From there you can save or decline it, change its application stage, add notes and follow-up dates, and attach application documents.

Search combines words across the title, company, location, summary, and description. For example, `machine learning Utrecht` can match a role title and a city in different fields. Search defaults to relevance. The score view puts confirmed matches first and can rank a vacancy with corroborated duties above a weaker exact-title match.

Excluded observations remain available through the match-state filters, so uncertain or rejected records do not silently disappear.

### Applications

Applications can be managed as a board or table. The pipeline uses these exact stages:

`saved`, `preparing`, `applied`, `screening`, `interview` (First interview), `second_interview`, `assessment`, `offer`, `hired`, `rejected`, and `withdrawn`.

Drag a card to another column or use its stage selector. Each card shows the original **Applied** date and the latest move into its current stage, for example **Moved to First interview · 28 Nov**. Editing notes or reminders leaves the stage date unchanged. Older cards without a recorded move show **Stage date unavailable**.

Hired applications appear in the Offer column. Rejected and Withdrawn have separate collapsible columns. Follow-up reminders are available in the Applications table, job details, and the Overview’s **Follow-ups due** list. Job details also show notes, documents, and the full stage history.

For active stages after an employer response, the dashboard recommends a follow-up when the stage has not changed for a while: Screening after 7 business days, either interview stage after 5, Assessment after 7, and Offer after 3. Business days are Monday through Friday in the Europe/Amsterdam time zone. A manual follow-up date takes precedence. A due recommendation can be set as today’s reminder or dismissed until the application changes stage; Applied and closed stages do not receive automatic recommendations.

### Advanced

Open **Advanced** to find **Employers** and **Search Performance**.

#### Employers

Employers shows which organizations have been observed, whether they are hiring in the Netherlands, their known boards and board health, recent vacancies, and stored matches. Employer detail pages separate verified evidence from unknown company attributes.

### Sources

Sources explains where results are coming from and how each source is performing. It includes recent and lifetime yield, acquisition and processing cost, errors, duplicate overlap, Dutch coverage indicators, and source-specific candidate attempts. Use it to distinguish a low-yield source from a source that was never attempted or is temporarily cooling down.

#### Search Performance

Search Performance shows jobs ready for review, the output of recent completed discovery runs, and links to source-level evidence.

### Settings

**Diego mode** starts with Diego’s existing search profile and gives you access to its location and commute controls. **Custom mode** starts with a general Data Science and AI profile. Use Settings to choose target roles and skills, set seniority and language preferences, set work arrangements and deal-breakers, and configure preferred cities or commute estimates.

Each mode remembers its saved settings in the local database. Saving a change or switching modes reclassifies jobs when the active search profile changes and preserves your review and application history. If discovery is running, wait for it to finish or cancel it before saving a profile change.

## Recommended daily workflow

1. Open Overview and clear jobs in **Needs review**.
2. Open Discovery and choose the recommended duration, or wait when the expected improvement is material.
3. Review the run summary, especially fresh strong matches posted within seven days, duplicate rate, and source errors.
4. Use Jobs to save, decline, or investigate new results.
5. Move saved roles through Applications and set follow-up dates.
6. Check Sources when a run looks unexpectedly weak; it shows whether the cause was low supply, repeated results, slow boards, cooldowns, or collection failures.

Longer runs give the scheduler more time to exhaust additional search arms and ATS pages. Forecasts model diminishing returns, so a 30-minute run is not assumed to produce six times the result of a 5-minute run.

## How adaptive discovery works

Dashboard discovery optimizes for distinct, newly discovered, strong Netherlands matches posted within the last seven days. This is a binary objective:

| Posting age | Reward |
| --- | ---: |
| 0-7 days | 1.0 |
| More than 7 days | 0 |
| Unknown, invalid, or future date | 0 |

Matches older than seven days may still be stored and shown as strong matches, but they do not influence source reward, the headline forecast, **Best value**, or waiting advice.

The scheduler considers both acquisition time and the later cost of resolving a board, fetching vacancies, evaluating jobs, and saving results. Repeated candidates, failures, cooling search arms, and slow processing reduce priority. Sparse or new sources retain an exploration allowance so that historical winners do not permanently crowd them out.

### Match forecast and duration recommendation

The Discovery page forecasts all four run durations together. Each option reports:

- expected fresh strong matches;
- an 80% likely range;
- the probability of finding at least one and at least five;
- expected matches per minute; and
- marginal gain over the preceding duration.

**Best value** is the shortest duration with at least an 80% chance of finding five fresh strong matches. If no duration reaches that threshold, the option with the strongest marginal yield is selected.

The forecast uses the last 56 days of timed adaptive discovery history. Completed, partial, interrupted, and failed runs can contribute their observed results and productive search time. Active runs enter training after they finish.

The vacancy battery estimates how many fresh, strong vacancies are available to discover. It uses separate weekday and weekend refill rates calculated from current-profile vacancies with mature posting dates. Evidence begins with the first timed adaptive-scheduler run, so vacancies collected by earlier discovery methods never influence the refill rate. Recent days receive more weight, zero-result days remain in the estimate, and the newest seven posting days wait for late discoveries before contributing.

The daily refill arrives linearly from 08:00 through 18:00 Amsterdam time and is zero outside that window. Vacancies age out after seven days. Expected yield is the available count multiplied by the share the run is expected to find. The model assumes sixty productive minutes find half of what remains and estimates productive time from the operation success rate of up to ten recent runs. A run drains the matches it found up to the estimated share it searched, which leaves room for undiscovered vacancies after an unusually large catch.

The dashboard loads one forecast for all four durations. **How this forecast works** shows the estimated battery, refill rate, and share found. **How workers are assigned** shows the separate source rankings. The forecast saved at the start of a run is reconciled with the final fresh-strong outcome. The dashboard labels results **Early estimate** until at least 40 reconciled forecasts from completed or partial runs demonstrate acceptable 80% interval coverage.

Waiting advice compares now with the next three 08:00 and 18:00 slots in Amsterdam, assuming no runs in between. It recommends the first later slot that improves expected yield by at least 20% and half a match.

LinkedIn Guest and every enabled JobSpy platform get priority for their first three available pulls. Where possible, those pulls cover different role families, starting with the least recently searched. Current pull sizes are 25 results for LinkedIn Guest, 20 requested results for JobSpy, and 10 candidates for other discovery sources. JobSpy applies its own per-search caps after that request.

Timed runs start with six candidate-processing workers. Concurrency is bounded per destination host and provider: Workday and Ashby use one request per host, other hosts use at most two, and recent provider failures can reduce that provider's capacity without slowing unrelated sources. Five consecutive transient failures open a circuit for the affected host or provider.

At the selected deadline, the scheduler stops launching new work and allows active requests up to 30 seconds to drain. Results are committed after every completed candidate, so the dashboard does not wait for the slowest task before updating.

### What the run counters mean

- **Fresh strong ≤7 days**: a strong Netherlands match first stored during this run with a verified posting age of seven days or less. This is the optimized result.
- **Strong total**: every strong Netherlands match first stored during the run, including matches older than seven days.
- **Older or unknown-date strong match**: stored and visible, but ignored by the discovery reward and forecast.
- **Processed**: employer boards or embedded-feed candidates fully evaluated; this is not the number of vacancies returned.
- **Returned**: raw candidates returned by a source pull.
- **Uniquely queued**: returned candidates that were not already in the run queue.
- **True duplicates**: repeated candidates merged before processing.

All Netherlands vacancies contribute employer and source-health evidence. Full job records retain strong and plausible possible matches. Other vacancies retain lightweight identity and decision evidence, which remains visible through the Excluded or All filters.

## Search profile

[`config/profile.json`](config/profile.json) supplies the initial Diego profile and the role vocabulary for the Custom starter. It defines:

- target country and recognized Dutch locations;
- preferred and acceptable role families;
- title, description, and technical-evidence terms;
- seniority and exclusion rules;
- location preferences and commute categories; and
- scoring and expiry behavior.

Use **Settings** for day-to-day profile edits. Once you save a mode’s profile in the dashboard, that local copy takes precedence over its starter. If you maintain an installation’s starter profile directly, stop the dashboard before editing the file and run the checks below:

```powershell
npm run dev -- doctor
npm run dev -- rescore --all
npm run dev:api
```

Rescoring preserves applications, notes, review states, documents, and first-seen dates.

When upgrading the scoring rules, run `npm.cmd run dev -- rescore --all --outdated-only` with the dashboard stopped. This updates stored jobs with older scoring or profile versions in batches. The first open after the upgrade builds the search index from existing jobs.

Employer discovery is automatic. [`config/sources.json`](config/sources.json) is an optional override for corrected or unsupported employer boards, not the main way to populate the database. Verified benchmark career URLs live in [`config/employers.json`](config/employers.json).

## Discovery sources

Built-in discovery includes public Dutch feeds, ATS directories, known employer boards, benchmark employers, and provider manifests. Provider resolution supports Greenhouse, Lever, Ashby, Workable, Recruitee, SmartRecruiters, Workday, iCIMS, Personio public XML boards, and constrained public-page fallback.

Optional sources are disabled until explicitly configured.

### LinkedIn Guest

LinkedIn Guest is experimental and is not registered unless both opt-ins are present:

```dotenv
DIEGO_ENABLE_LINKEDIN_GUEST=true
DIEGO_LINKEDIN_GUEST_PERMISSION_CONFIRMED=true
```

The permission flag acknowledges that you have appropriate permission to use the public endpoint. Keywords are derived from the search profile unless overridden:

```dotenv
DIEGO_LINKEDIN_GUEST_KEYWORDS="data scientist OR machine learning engineer"
DIEGO_LINKEDIN_GUEST_LOCATION=Netherlands
```

Timed discovery uses focused profile queries and continues from each query’s returned offset, with up to two pulls per query per run. Plausible listings go to the existing background queue for descriptions.

### JobSpy

JobSpy is an optional multi-board layer and is disabled by default. Install the pinned integration, preferably in a dedicated Python virtual environment:

```powershell
py -m pip install -r requirements-jobspy.txt
```

Then enable the integration and explicitly confirm each selected board:

```dotenv
DIEGO_ENABLE_JOBSPY=true
DIEGO_JOBSPY_SITES=indeed,glassdoor
DIEGO_JOBSPY_INDEED_PERMISSION_CONFIRMED=true
DIEGO_JOBSPY_GLASSDOOR_PERMISSION_CONFIRMED=true
```

An unconfirmed platform is neither registered nor queried. JobSpy's LinkedIn scraper is intentionally unavailable through this bridge; LinkedIn Guest is a separate adapter.

JobSpy uses focused role/city search arms. The default freshness window is seven days (`168` hours), with a maximum of 15 results per national role search, 10 per preferred-city search, and 100 per platform per collection call. The hard platform cap is 200.

Custom `DIEGO_JOBSPY_QUERIES` are combined with profile queries. Set `DIEGO_JOBSPY_PROFILE_QUERIES=false` with explicit queries to use only your custom searches.

Common overrides:

```dotenv
DIEGO_JOBSPY_COMMAND=C:\path\to\jobspy.exe
DIEGO_JOBSPY_HOURS_OLD=168
DIEGO_JOBSPY_QUERIES=data scientist;machine learning engineer
DIEGO_JOBSPY_PREFERRED_CITIES=Amsterdam;Utrecht;Eindhoven
DIEGO_JOBSPY_LOCATION=Netherlands
DIEGO_JOBSPY_COUNTRY=Netherlands
DIEGO_JOBSPY_TIMEOUT_MS=120000
DIEGO_JOBSPY_MAX_PER_SEARCH=15
DIEGO_JOBSPY_MAX_PER_CITY=10
DIEGO_JOBSPY_MAX_PER_PLATFORM=100
```

See [`docs/jobspy-integration.md`](docs/jobspy-integration.md) for implementation and troubleshooting details.

### Brave Search fallback

Brave Search is optional and never required:

```dotenv
DIEGO_SEARCH_ENABLED=true
DIEGO_SEARCH_API_KEY=your-key
```

### Optional AI scoring

Rules-based matching and scoring always work locally. AI scoring is off by default:

```dotenv
DIEGO_AI_ENABLED=true
DIEGO_AI_BASE_URL=https://your-compatible-endpoint.example/v1
DIEGO_AI_API_KEY=your-key
DIEGO_AI_MODEL=your-model
```

Keys stay in environment variables and are not stored in SQLite or checked-in configuration files. Application notes and provider response bodies are not sent for AI scoring.

Place local environment settings in `.env.local`; this file is ignored by Git.

## Description enrichment and recall

Discovery does not wait for every description. Plausible jobs with missing or short descriptions enter a persistent enrichment queue. The background runner processes batches of 20 with at most two concurrent requests, and only while discovery is idle. Starting discovery pauses enrichment without consuming a retry.

Exact-title, structured-metadata, and description-derived matches remain distinct in the job evidence and scoring ledger. A generic Remote or Europe-wide location is treated as uncertain rather than automatically Dutch; structured foreign-country evidence excludes it.

Transient enrichment failures use cooldowns and `Retry-After`, with at most four automatic attempts. Permanent HTTP failures and pages without a usable description become terminal immediately.

## Local data and privacy

The dashboard and API bind to `127.0.0.1` by default. Data stays on the machine unless an enabled source or optional AI endpoint is called.

Default storage:

- SQLite database and saved profile settings: `data/diego-career-ops.sqlite`
- automatic migration backups: `data/backups`
- uploaded application documents: managed under the local data directory
- starter search profile: `config/profile.json`

Override the data locations with `DIEGO_DATA_DIR` or `DIEGO_DB_PATH`. Server binding can be changed with `DIEGO_HOST` or `serve --host`; it remains `127.0.0.1` by default. The Docker configuration uses `0.0.0.0` only inside the container and restricts the published host port separately.

Only public HTTPS pages are collected. Redirects are validated and limited, private-network destinations and credentials in URLs are rejected, and the collectors do not bypass authentication, CAPTCHAs, or access controls. Experimental sources fail independently and do not abort unrelated sources.

To restore a database backup, stop the dashboard and all collectors first. Move the current SQLite database and its `-wal` and `-shm` files aside, restore the selected backup under the configured database filename, and keep the displaced files until the restored database has been verified.

## Troubleshooting

### `EADDRINUSE: address already in use 127.0.0.1:4310`

Another Diego server is already using port 4310. Usually the dashboard is already running, so open <http://127.0.0.1:4310> instead of starting a second copy. Otherwise, return to the PowerShell window running Diego and press `Ctrl+C`.

If the page still loads after refreshing, a server process may still be running. Use **Help → Restart the dashboard** for steps to identify the process listening on the port and stop the correct instance.

To use another port:

```powershell
npm run dev:api -- --port 4311
```

Then open <http://127.0.0.1:4311>.

### SQLite experimental warning

Node 22 may print:

```text
ExperimentalWarning: SQLite is an experimental feature
```

This is a Node runtime warning, not a Diego startup failure. The line after it should show the dashboard address. An actual startup failure includes an error such as `EADDRINUSE`.

### SQLite reports `database is locked`

Background recovery retries after five seconds if SQLite is busy. If the lock persists, check that PowerShell, Docker, and any maintenance commands are using the database one at a time.

### The discovery forecast times out

Select **Retry** to request a new forecast. Discovery can start while the forecast loads. The latest successful estimate stays visible if a refresh fails.

### Dashboard does not open

- Confirm that the terminal still shows `Career Ops by Diego van den Hoeven: http://127.0.0.1:4310`.
- Run `npm run dev -- doctor` after stopping the server.
- Check that no local firewall or security tool is blocking the selected loopback port.
- Run `npm run build` to surface dashboard or TypeScript build errors.

### An optional source is missing

- Confirm its enable flag in `.env.local`.
- Confirm every required permission flag.
- Restart the dashboard after changing environment variables.
- For JobSpy, confirm that the configured command is installed and callable.
- Open Sources and the latest Discovery run to distinguish disabled, cooling, exhausted, and failed sources.

### A run found fewer jobs than expected

Open its history on Discovery and inspect Returned, Uniquely queued, True duplicates, Processed, source errors, and the technical trace. A low total can mean the source returned little new inventory, results were already known, search arms were cooling down, boards were slow, or the run ended before more pages could be processed. Sources provides the longer-term comparison.

## Command line reference

The CLI is an advanced interface. Normal discovery, review, and application tracking belong in the dashboard.

```powershell
# Health and configuration
npm run dev -- doctor

# Read-only reports
npm run dev -- jobs --summary
npm run dev -- employers
npm run dev -- sources
npm run dev -- coverage
npm run dev -- stats
npm run dev -- discovery-failures --retryable

# Maintenance
npm run dev -- rescore --all
npm run dev -- rescore --all --outdated-only
npm run dev -- enrich --pending --limit 100

# Legacy candidate-budget discovery
npm run dev -- discover --limit 100 --workers 6
npm run dev -- discover --mode refresh-known --limit 100
npm run dev -- discover --retry-failures --limit 50
```

CLI discovery uses a candidate budget rather than the dashboard's processing-time window. `Ctrl+C` cancels active HTTP work, saves the checkpoint, and leaves pending candidates resumable with `--resume`.

## API reference

The browser uses the local JSON API. The most useful integration endpoints are:

- `GET /health`
- `GET /api/v1/overview`
- `GET /api/v1/jobs` and `GET /api/v1/jobs/:id`
- `PATCH /api/v1/jobs/:id/review`
- `PUT|PATCH /api/v1/jobs/:id/application`
- `GET /api/v1/applications`
- `GET /api/v1/employers` and `GET /api/v1/employers/:id`
- `GET /api/v1/source-performance`
- `GET /api/v1/coverage` and `GET /api/v1/coverage/overlap`
- `GET /api/v1/discovery/plan?durationMinutes=10`
- `POST /api/v1/discovery/forecast` with `{ "durationMinutes": 10 }` to save a preview
- `POST /api/v1/discovery` with `{ "durationMinutes": 10 }`
- `GET /api/v1/discovery/active`
- `GET /api/v1/discovery/runs` and `GET /api/v1/discovery/runs/:id`
- `GET /api/v1/discovery/runs/:id/trace`
- `POST /api/v1/discovery/runs/:id/cancel`
- `POST /api/v1/discovery/manual` with `{ "url": "https://...", "saveToPipeline": true }`
- `GET /api/v1/enrichment/queue`
- `POST /api/v1/enrichment/queue/process`
- `GET|PUT /api/v1/profile`
- `GET|PUT /api/v1/settings`

Jobs support query filters including `q`, `company`, `roleFamily`, `provider`, `status`, `matchState`, `minScore`, `reviewState`, `applicationStage`, `seniority`, `workArrangement`, `locationAccess`, `sort`, `limit`, and `offset`.

`GET /api/v1/discovery/plan` is read-only and returns all four duration estimates, waiting options, and the inputs behind the forecast and source ranking. In `GET /api/v1/applications`, `stage_changed_at` is the latest recorded entry into the current stage and is `null` when that history is unavailable.

## Development

```powershell
npm run typecheck
npm test
npm run test:web
npm run build
```

`npm test` builds and runs the server tests. `npm run test:web` runs the dashboard tests. `npm run build` creates the production server and web assets in `dist`.

Recall verification is available for changes to collection or matching behavior:

```powershell
npm run dev -- recall-check --file tests/fixtures/recall-30.json
npm run dev -- recall-check --file tests/fixtures/recall-30.json --live
```

## Attribution

Selected Feashliaa ATS directories remain included under CC BY-NC 4.0. See [`NOTICE.md`](NOTICE.md) for attribution and third-party notices.
