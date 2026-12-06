import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { adaptiveDiscoveryPreview } from "../../src/discovery.js";
import type { AdaptiveDurationForecast, AdaptiveWaitingOption } from "../../src/adaptive-forecast.js";
import { api } from "./api";
import "./discovery-forecast.css";

type Preview = Awaited<ReturnType<typeof adaptiveDiscoveryPreview>>;

export function useDiscoveryPreview() {
  const [request, setRequest] = useState(0);
  const [state, setState] = useState<{ data?: Preview; loading: boolean; error?: string }>({ loading: true });
  useEffect(() => {
    const controller = new AbortController();
    setState(previous => ({ ...previous, loading: true, error: undefined }));
    const timeout = setTimeout(() => {
      controller.abort();
      setState(previous => ({ ...previous, loading: false, error: "The forecast request timed out." }));
    }, 8_000);
    void api<Preview>("/api/v1/discovery/plan", { signal: controller.signal })
      .then(data => {
        if (!Array.isArray(data?.forecast?.durations) || !data.forecast.durations.length || !Array.isArray(data.waitingOptions)) {
          throw new Error("The server returned an incomplete forecast.");
        }
        if (!controller.signal.aborted) setState({ data, loading: false });
      })
      .catch(error => {
        if (!controller.signal.aborted) setState(previous => ({ ...previous, loading: false, error: error instanceof Error ? error.message : String(error) }));
      })
      .finally(() => clearTimeout(timeout));
    return () => { clearTimeout(timeout); controller.abort(); };
  }, [request]);
  const reload = useCallback(() => setRequest(value => value + 1), []);
  return { ...state, reload };
}

const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 3 });
const priority = new Intl.NumberFormat(undefined, { maximumFractionDigits: 6 });
const percent = new Intl.NumberFormat(undefined, { style: "percent", maximumFractionDigits: 1 });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short", timeZone: "Europe/Amsterdam" });

function ForecastDetails({ data, selected, bestWaiting }: {
  data: Preview; selected: AdaptiveDurationForecast; bestWaiting: AdaptiveWaitingOption | undefined;
}) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const { forecast, generatedAt } = data;
  const model = forecast.explanation;
  const battery = forecast.battery;
  const bestDuration = forecast.durations.find(row => row.bestValue);
  const now = data.waitingOptions.find(row => row.hours === 0);
  const inputs = [
    ["Estimated available now", `~${number.format(battery.available)} fresh strong vacancies`],
    ["Weekday refill", `~${number.format(battery.weekdayRefill)} vacancies · 08:00–18:00`],
    ["Weekend refill", `~${number.format(battery.weekendRefill)} vacancies · 08:00–18:00`],
    ["Posting-date evidence", battery.refillEvidence.source === "historical-posting-dates"
      ? `${battery.refillEvidence.weekdayDays} weekdays · ${battery.refillEvidence.weekendDays} weekend days · ${battery.refillEvidence.firstDay}–${battery.refillEvidence.lastDay}`
      : "Temporary run-yield fallback"],
    ["Last run", battery.lastRun ? `${battery.lastRun.found} found · ${dateTime.format(new Date(battery.lastRun.finishedAt))}` : "No previous run"],
    ["Productive search time", `${number.format(selected.effectiveMinutes)} of ${selected.durationMinutes} minutes`],
    ["Recent operation success", `${percent.format(model.reliability)} across ${model.reliabilitySamples} runs`],
    ["Estimated share found", percent.format(selected.captureFraction)],
  ];
  return <>
    <button type="button" ref={trigger} aria-haspopup="dialog" onClick={() => {
      dialog.current?.showModal();
      close.current?.focus();
    }}>How this forecast works</button>
    <dialog className="forecast-dialog" aria-labelledby={id} ref={dialog}
      onCancel={event => { event.preventDefault(); dialog.current?.close(); }} onClose={() => trigger.current?.focus()}>
      <header className="forecast-dialog-header">
        <div><h2 id={id}>How this forecast works</h2><p>{model.algorithm} · {forecast.modelVersion} · {dateTime.format(new Date(generatedAt))} (Amsterdam)</p></div>
        <button type="button" ref={close} onClick={() => dialog.current?.close()}>Close</button>
      </header>
      <section aria-label="Forecast and timing">
        <h3>{selected.durationMinutes} minutes · {number.format(selected.expectedFreshStrongMatches)} expected fresh strong matches</h3>
        <p>{percent.format(selected.likelyRange.level)} likely range of {selected.likelyRange.lower}–{selected.likelyRange.upper}. The estimate counts {forecast.targetDefinition.charAt(0).toLowerCase() + forecast.targetDefinition.slice(1)}</p>
        <dl className="forecast-inputs">{inputs.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
        <p>The battery fills linearly from 08:00 through 18:00 Amsterdam time and does not refill outside that window. Weekdays and weekends have separate rates. Vacancies age out after {battery.freshnessDays} days.</p>
        <p>The refill rates use current-profile vacancies with mature posting dates from the last {model.historyDays} days. Days with no observed vacancies count as zero, recent days receive more weight, and the newest seven posting days wait for late discoveries before entering the estimate.</p>
        <p>Expected yield is available vacancies multiplied by the share a run is expected to find. Every {model.halfCaptureMinutes} productive minutes is assumed to find half of what remains. A run drains its observed catches up to the share it was expected to find. This leaves room for undiscovered vacancies after an unusually large catch.</p>
        <p>An overdispersed count model supplies the range and probabilities.</p>
        <p><strong>Calibration</strong> · {forecast.confidence} · {forecast.calibration.samples} compared forecasts{forecast.calibration.coverage80 === null ? "" : ` · ${percent.format(forecast.calibration.coverage80)} of actual outcomes within their likely range`}</p>
        {bestDuration && <p><strong>Best value · {bestDuration.durationMinutes} minutes</strong> · {model.bestValueReason === "probability"
          ? `Shortest duration with at least a ${model.bestValueProbability}% chance of finding ${model.bestValueMatches} fresh strong matches.`
          : `Highest gain per additional minute. No duration reached a ${model.bestValueProbability}% chance of finding ${model.bestValueMatches} fresh strong matches.`}</p>}
        <p>Timing options compare now with morning (08:00) and evening (18:00) in Amsterdam. Later estimates assume no discovery run in between.</p>
        {bestWaiting && now && <p><strong>Best time · {bestWaiting.label}</strong> · {bestWaiting.hours
          ? `Expected ${bestWaiting.expectedFreshStrongMatches} matches versus ${now.expectedFreshStrongMatches} now. The gain meets both the ${model.waitingMinimumPercent}% and ${model.waitingMinimumGain}-match thresholds.`
          : `No later option improves the estimate by both ${model.waitingMinimumPercent}% and ${model.waitingMinimumGain} matches.`}</p>}
      </section>
    </dialog>
  </>;
}

function SourceRanking({ sources, scheduler }: Pick<Preview, "sources" | "scheduler">) {
  return <section className="adaptive-ranking" aria-label="Source ranking">
    <div className="section-heading"><div><p>Worker assignment</p><h3>Source ranking</h3></div><small>Rankings change after every completed pull.</small></div>
    {sources.map((arm, index) => <article key={arm.armId}><b>{index + 1}</b><div><strong>{arm.label}</strong><small>{arm.reason} · {arm.evidence} evidence</small></div><span>{arm.expectedRewardPerMinute.toFixed(2)} fresh strong/min</span></article>)}
    {scheduler && <details>
        <summary>How workers are assigned</summary>
        <p>Priority combines the expected fresh matches per minute and an exploration bonus, then applies multipliers for reliability, duplicates, and recovery since the last pull. The scheduler uses a {scheduler.explorationPriorSeconds}-second prior based on overall yield.</p>
        <p>During a run, LinkedIn and JobSpy get priority for their first {scheduler.targetedPulls} available pulls. The scheduler rotates role families when possible. Recently queried searches cool down for {scheduler.searchCooldownMinutes} minutes.</p>
        <div className="forecast-source-table" tabIndex={0} role="region" aria-label="Source ranking inputs">
          <table><thead><tr><th scope="col">Source</th><th scope="col">Recent evidence</th><th scope="col">Priority inputs</th><th scope="col">Starting priority</th></tr></thead>
            <tbody>{sources.map(arm => <tr key={arm.armId}>
              <th scope="row">{arm.label}<small>{arm.reason}</small></th>
              <td>{arm.pulls} pulls · {number.format(arm.workerMs / 60_000)} acquisition and processing min<small>{arm.reward} fresh strong · {arm.failures} failures · {arm.duplicates} duplicates</small><small>{arm.adjustments.hoursSincePull === null ? "No previous pull" : `Last pull ${number.format(arm.adjustments.hoursSincePull)} h ago`}</small></td>
              <td>{number.format(arm.expectedRewardPerMinute)} fresh strong/min · +{number.format(arm.confidenceBonus)} exploration<small>Reliability ×{number.format(arm.adjustments.reliability)} · duplicates ×{number.format(arm.adjustments.duplicateMultiplier)} · recovery ×{number.format(arm.adjustments.recoveryMultiplier)}</small></td>
              <td>{priority.format(arm.score)}</td>
            </tr>)}</tbody>
          </table>
        </div>
    </details>}
  </section>;
}

const durationOptions = [5, 10, 20, 30];

export function DiscoveryForecast({ preview, durationMinutes, onDurationChange, disabled }: {
  preview: ReturnType<typeof useDiscoveryPreview>; durationMinutes: number; onDurationChange: (value: number) => void; disabled: boolean;
}) {
  const data = preview.data;
  const forecast = data?.forecast;
  const selected = forecast?.durations.find(row => row.durationMinutes === durationMinutes);
  const bestWaiting = data?.waitingOptions.find(item => item.recommended) ?? data?.waitingOptions[0];
  return <>
    <div className="section-heading">
      <div><p>Choose processing time</p><h2>Adaptive discovery</h2></div>
      <small>The scheduler moves workers toward sources producing recent, strong Netherlands matches.</small>
      {data && selected && forecast?.explanation && data.generatedAt && <ForecastDetails data={data} selected={selected} bestWaiting={bestWaiting} />}
    </div>
    <div className="duration-presets forecast-options" role="radiogroup" aria-label="Discovery processing time">
      {durationOptions.map(value => {
        const row = forecast?.durations.find(item => item.durationMinutes === value);
        return <label className={`${durationMinutes === value ? "selected" : ""} ${row?.bestValue ? "best-value" : ""}`} key={value}>
          <input type="radio" name="duration" checked={durationMinutes === value} disabled={disabled} onChange={() => onDurationChange(value)} />
          <span><strong>{value} minutes {row?.bestValue && <em>Best value</em>}</strong>
            {row && <><b>~{row.expectedFreshStrongMatches} fresh strong</b><small>Likely {row.likelyRange.lower}–{row.likelyRange.upper} · {row.probabilityAtLeastOne}% chance ≥1 · {row.probabilityAtLeastFive}% chance ≥5 · {row.expectedPerMinute}/min</small></>}
          </span>
        </label>;
      })}
    </div>
    {preview.loading && <p className="forecast-status" role="status">{data ? "Refreshing forecast…" : "Loading forecast…"}</p>}
    {preview.error && <div className="forecast-status error" aria-live="polite"><span>{preview.error}{data ? " Showing the last forecast." : ""}</span> <button type="button" onClick={preview.reload}>Retry</button></div>}
    {forecast && selected && <>
      <div className="adaptive-forecast">
        <article><span>Selected forecast</span><strong>~{selected.expectedFreshStrongMatches}</strong><small>Fresh strong matches posted within 7 days · likely {selected.likelyRange.lower}–{selected.likelyRange.upper}</small></article>
        <article><span>Vacancy battery</span><strong>~{forecast.battery.available} available</strong><small>~{forecast.battery.dailyRefill} scheduled today · {forecast.confidence} · {forecast.trainingRuns} runs</small></article>
        <article><span>Best time</span><strong>{bestWaiting?.label ?? "Now"}</strong><small>{bestWaiting ? `Best-value ${bestWaiting.bestDurationMinutes}-minute run · ~${bestWaiting.expectedFreshStrongMatches} fresh strong` : "Collecting refill evidence"}</small></article>
      </div>
      {forecast.warnings?.map(warning => <p className="forecast-warning" key={warning}>{warning}</p>)}
      <div className="waiting-options">{data?.waitingOptions.map(item => <article className={item === bestWaiting ? "recommended" : ""} key={item.startsAt}><strong>{item.label}</strong><span>~{item.expectedFreshStrongMatches} fresh strong</span><small>~{item.available} available · best-value {item.bestDurationMinutes} min</small></article>)}</div>
    </>}
    {data?.sources.length ? <SourceRanking sources={data.sources} scheduler={data.scheduler} /> : null}
  </>;
}
