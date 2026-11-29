import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, date } from "./api";
import "./intelligence.css";

function useData<T>(path: string) {
  const [state, setState] = useState<{ data?: T; loading: boolean; error?: string }>({ loading: true });
  useEffect(() => {
    let live = true;
    setState({ loading: true });
    api<T>(path)
      .then((data) => live && setState({ data, loading: false }))
      .catch((error: Error) => live && setState({ loading: false, error: error.message }));
    return () => { live = false; };
  }, [path]);
  return state;
}

type EmployerRow = {
  id: string;
  canonical_name: string;
  profile_matches_30d: number;
  vacancies_30d: number;
  last_hiring_signal_at?: string;
};

export function EmployersPage() {
  const [name, setName] = useState("");
  const [allEmployers, setAllEmployers] = useState(false);
  const [page, setPage] = useState(0);
  const limit = 50;
  const query = new URLSearchParams({
    name, sort: "matches", limit: String(limit), offset: String(page * limit),
  });
  if (!allEmployers) query.set("matches", "true");
  const state = useData<{ items: EmployerRow[]; total: number }>(`/api/v1/employers?${query}`);

  return <>
    <header className="page-head dense-head">
      <div><p>Company research</p><h1>Employers</h1></div>
      {state.data && <div className="result-count"><strong>{state.data.total}</strong> employers</div>}
    </header>
    <p>Find companies where we’ve seen jobs that match your profile and open their careers boards.</p>
    <div className="employer-search intel-filters">
      <input type="search" aria-label="Search employers" placeholder="Search employers"
        value={name} onChange={(event) => { setName(event.target.value); setPage(0); }} />
      <label><input type="checkbox" checked={allEmployers}
        onChange={(event) => { setAllEmployers(event.target.checked); setPage(0); }} /> All employers</label>
    </div>
    {state.loading ? <div className="dense-empty">Loading employers…</div>
      : state.error ? <p role="alert">{state.error}</p>
      : !state.data?.items.length ? <div className="dense-empty">{allEmployers
        ? "No employers match your search."
        : "No employers with profile matches observed in the last 30 days. Turn on All employers to broaden your search."}</div>
      : <>
        <div className="data-table-wrap">
          <table className="employer-table">
            <thead><tr><th>Employer</th><th>Profile matches · 30 days</th><th>NL vacancies observed · 30 days</th><th>Latest observed hiring</th></tr></thead>
            <tbody>{state.data.items.map((row) => <tr key={row.id}>
              <td><Link to={`/employers/${row.id}`}>{row.canonical_name}</Link></td>
              <td>{row.profile_matches_30d}</td><td>{row.vacancies_30d}</td>
              <td>{date(row.last_hiring_signal_at)}</td>
            </tr>)}</tbody>
          </table>
        </div>
        {state.data.total > limit && <div className="pagination">
          <button disabled={!page} onClick={() => setPage(page - 1)}>Previous</button>
          <span>Page {page + 1} of {Math.ceil(state.data.total / limit)}</span>
          <button disabled={(page + 1) * limit >= state.data.total} onClick={() => setPage(page + 1)}>Next</button>
        </div>}
      </>}
  </>;
}

type EmployerEvidence = {
  canonical_name: string;
  last_hiring_signal_at?: string;
  headquarters?: string;
  first_discovered_at?: string;
  boards: { id: string; board_url: string; provider?: string; status: string; discovery_source?: string; last_checked_at?: string; failure_reason?: string }[];
  jobs: { id: string; title: string; location?: string; overall_score?: number; status: string }[];
  observations: { fingerprint: string; title: string; url: string; source_id: string; observed_at: string; matched_profile: number }[];
  attempts: { source_id: string; started_at: string; result: string; error_message?: string }[];
};

export function EmployerDetail() {
  const { id } = useParams();
  const state = useData<EmployerEvidence>(`/api/v1/employers/${id}`);
  if (state.loading) return <div className="dense-empty">Loading employer…</div>;
  if (state.error || !state.data) return <p role="alert">{state.error || "Employer not found"}</p>;
  const employer = state.data;
  return <>
    <header className="page-head dense-head">
      <div><p>Employer</p><h1>{employer.canonical_name}</h1></div>
      <Link className="button" to="/employers">Back to Employers</Link>
    </header>
    {employer.last_hiring_signal_at && <p>Latest observed hiring activity on {date(employer.last_hiring_signal_at)}</p>}
    <section className="evidence-section">
      <h2>Stored matching jobs</h2>
      {employer.jobs.length ? <div className="data-table-wrap"><table>
        <thead><tr><th>Job</th><th>Location</th><th>Score</th><th>Status</th></tr></thead>
        <tbody>{employer.jobs.map((job) => <tr key={job.id}>
          <td><Link to={`/jobs/${job.id}`}>{job.title}</Link></td>
          <td>{job.location}</td><td>{job.overall_score ?? "Unavailable"}</td><td>{job.status}</td>
        </tr>)}</tbody>
      </table></div> : <p>No stored profile matches for this employer.</p>}
    </section>
    <section className="evidence-section">
      <h2>Careers boards</h2>
      {employer.boards.length ? <ul>{employer.boards.map((board) => <li key={board.id}>
        <a href={board.board_url} target="_blank" rel="noreferrer">{board.board_url}</a>
      </li>)}</ul> : <p>No careers boards have been recorded for this employer.</p>}
    </section>
    <details className="evidence-section source-diagnostics">
      <summary>Board health and collection history</summary>
      <p>Headquarters {employer.headquarters ?? "Unknown"} · First discovered {date(employer.first_discovered_at)}</p>
      {employer.boards.length > 0 && <div className="data-table-wrap"><table>
        <thead><tr><th>Board</th><th>Status</th><th>Source</th><th>Last checked</th><th>Error</th></tr></thead>
        <tbody>{employer.boards.map((board) => <tr key={board.id}>
          <td>{board.board_url}<small>{board.provider}</small></td><td>{board.status}</td>
          <td>{board.discovery_source}</td><td>{date(board.last_checked_at)}</td><td>{board.failure_reason}</td>
        </tr>)}</tbody>
      </table></div>}
      <h3>Observed Netherlands vacancies</h3>
      {employer.observations.length ? <div className="data-table-wrap"><table>
        <thead><tr><th>Vacancy</th><th>Source</th><th>Profile match</th><th>Observed</th></tr></thead>
        <tbody>{employer.observations.map((vacancy) => <tr key={`${vacancy.fingerprint}-${vacancy.source_id}`}>
          <td><a href={vacancy.url} target="_blank" rel="noreferrer">{vacancy.title}</a></td>
          <td>{vacancy.source_id}</td><td>{vacancy.matched_profile ? "Yes" : "No"}</td><td>{date(vacancy.observed_at)}</td>
        </tr>)}</tbody>
      </table></div> : <p>No vacancies have been recorded.</p>}
      <h3>Collection attempts</h3>
      {employer.attempts.length ? <div className="data-table-wrap"><table>
        <thead><tr><th>Source</th><th>Attempted</th><th>Result</th></tr></thead>
        <tbody>{employer.attempts.map((attempt, index) => <tr key={`${attempt.source_id}-${attempt.started_at}-${index}`}>
          <td>{attempt.source_id}</td><td>{date(attempt.started_at)}</td>
          <td>{attempt.result}{attempt.error_message && <small>{attempt.error_message}</small>}</td>
        </tr>)}</tbody>
      </table></div> : <p>No collection attempts have been recorded.</p>}
    </details>
  </>;
}
