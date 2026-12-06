import { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import type { ProfileConfig } from "../../src/types";
import { ModePicker, RoleTargets } from "./SettingsPage";
import { useWorkspaceSettings, type ProfileMode } from "./WorkspaceSettings";

export function JobWorkflow() {
  return <section className="evidence-section guide-section">
    <h2>From discovery to application</h2>
    <ol className="workflow-steps">
      <li><Link to="/discovery">Discover vacancies</Link><p>Start a discovery run or paste a vacancy link you found yourself.</p></li>
      <li><Link to="/jobs">Choose interesting jobs</Link><p>Review matches, open the vacancy details, and save the jobs you want to pursue.</p></li>
      <li><Link to="/applications">Work through your applications</Link><p>Move saved jobs through your pipeline, record notes and follow-up dates, and attach your CV or motivation documents.</p></li>
    </ol>
  </section>;
}

function AlphaNotice() {
  return <section className="evidence-section guide-alpha">
    <h2>Using the alpha</h2>
    <p><strong>Docker and remote server setups are optional and untested in this alpha.</strong> Run your own local copy using PowerShell to get started.</p>
    <p>Rapid repeated clicks, a busy SQLite database, or an unexpected bug can interrupt a task. Give the app time to finish. If it still looks stuck, refresh and check whether your last action completed before retrying.</p>
    <p>If SQLite reports a lock or the dashboard stays unresponsive, open <Link to="/help#restart">Restart the dashboard</Link>.</p>
  </section>;
}

export function HelpPage() {
  const { hash } = useLocation();
  useEffect(() => {
    if (hash === "#restart") document.getElementById("restart")?.scrollIntoView?.();
  }, [hash]);
  return <>
    <header className="page-head dense-head"><div><h1>Help</h1></div><Link className="button" to="/welcome">Open welcome guide</Link></header>
    <JobWorkflow />
    <AlphaNotice />
    <section className="evidence-section guide-section" id="restart">
      <h2>Restart the dashboard</h2>
      <ol>
        <li>Finish or cancel any discovery run you can still access. Closing the browser tab leaves the local server running.</li>
        <li>In the PowerShell window that started the dashboard, press <kbd>Ctrl</kbd> + <kbd>C</kbd>.</li>
        <li>If the page still loads after a refresh, or the next launch says the port is in use, a server process may still be running. In PowerShell, check who is listening:
          <pre><code>Get-NetTCPConnection -LocalPort 4310 -State Listen | Select-Object LocalAddress, OwningProcess</code></pre>
          Replace 4310 if you use a different port. Check the process in Task Manager or with <code>Get-Process -Id &lt;OwningProcess&gt;</code>. Once you’ve identified the local dashboard process, stop it in Task Manager or run <code>Stop-Process -Id &lt;OwningProcess&gt;</code>.
        </li>
        <li>Check that only one dashboard or maintenance process is using the database. Start the dashboard again from the project folder with <code>npm.cmd run dev:api</code>, then refresh the page.</li>
      </ol>
      <p>Your saved jobs, application notes, attached files, and settings are stored locally and persist across normal restarts.</p>
      <p><strong>Optional Docker setup (untested).</strong> If you started the dashboard with Docker Compose, the README documents stopping it with <code>docker compose stop diego</code> and starting it again with <code>docker compose up -d</code>.</p>
    </section>
  </>;
}

export function WelcomePage() {
  const { settings, error: loadError, saving, reload, save } = useWorkspaceSettings();
  const [mode, setMode] = useState<ProfileMode>("custom");
  const [draft, setDraft] = useState<ProfileConfig>();
  const [error, setError] = useState("");
  const navigate = useNavigate();

  async function finish(skip: boolean) {
    if (!settings || saving) return;
    setError("");
    try {
      await save(skip ? { completeWelcome: true } :
        { mode, profile: mode === "custom" ? draft : undefined, completeWelcome: true });
      navigate(skip ? "/" : "/discovery");
    } catch (failure) {
      setError((failure as Error).message);
    }
  }

  return <>
    <header className="page-head dense-head"><div><p>Getting started</p><h1>Career Ops by Diego van den Hoeven</h1></div></header>
    <JobWorkflow />
    <AlphaNotice />
    {settings?.showWelcome ? <form className="evidence-section guide-section" onSubmit={event => {
      event.preventDefault();
      void finish(false);
    }}>
      <fieldset className="settings-form" disabled={saving}>
        <h2>Choose your search profile</h2>
        <ModePicker mode={mode} select={setMode} recommendCustom />
        {mode === "custom" && <div className="location-settings">
          <h3>Set your target roles</h3>
          <RoleTargets profile={draft ?? settings.profiles.custom} onChange={setDraft} />
          <p>Fine-tune skills, seniority, and location in Settings whenever you’re ready.</p>
        </div>}
        {error && <p className="error" role="alert">{error} {error.includes("another tab") && <button type="button" onClick={reload}>Reload settings</button>}</p>}
        <div className="guide-actions">
          <button type="submit" className="primary">{saving ? "Saving…" : "Continue to Discovery"}</button>
          <button type="button" onClick={() => void finish(true)}>Skip for now</button>
        </div>
      </fieldset>
    </form> : settings ? <div className="guide-actions">
      <Link className="button primary" to="/settings">Edit search profile</Link>
      <Link className="button" to="/discovery">Open Discovery</Link>
    </div> : loadError ? <p className="error" role="alert">{loadError} <button type="button" onClick={reload}>Retry</button></p>
      : <p className="dense-empty" role="status">Loading your workspace…</p>}
  </>;
}
