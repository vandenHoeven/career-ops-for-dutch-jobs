import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import type { ProfileConfig, WorkArrangement } from "../../src/types";
import LocationSettings from "./LocationSettings";
import { ListField, roleLabel } from "./SettingsFields";
import { useWorkspaceSettings, type ProfileMode, type WorkspaceSettings } from "./WorkspaceSettings";

const seniorities = [["junior", "Junior"], ["mid", "Mid-level"], ["senior", "Senior"], ["unspecified", "Unspecified"]] as const;
const arrangements = [["onsite", "On-site"], ["hybrid", "Hybrid"], ["remote", "Remote"]] as const;
const jobLanguages = [["English", ["english", "engels"]], ["Dutch", ["dutch", "nederlands"]]] as const;
const toggle = <T,>(values: T[] = [], value: T, enabled: boolean) =>
  enabled ? [...new Set([...values, value])] : values.filter(entry => entry !== value);

export function ModePicker({ mode, select, recommendCustom = false }: {
  mode: ProfileMode;
  select: (mode: ProfileMode) => void;
  recommendCustom?: boolean;
}) {
  return <div className="mode-options">
    <label className="mode-option">
      <input type="radio" name="profile-mode" value="diego" checked={mode === "diego"} onChange={() => select("diego")} />
      <span><strong>Diego mode</strong><small>Use Diego’s search profile. You can adjust its location and commute settings.</small></span>
    </label>
    <label className="mode-option">
      <input type="radio" name="profile-mode" value="custom" checked={mode === "custom"} onChange={() => select("custom")} />
      <span><strong>Custom mode{recommendCustom && <small className="mode-recommended">Recommended</small>}</strong>
        <small>Build your own search profile for Data Science and AI jobs in the Netherlands.</small></span>
    </label>
  </div>;
}

export function RoleTargets({ profile, onChange }: { profile: ProfileConfig; onChange: (value: ProfileConfig) => void }) {
  return <div className="settings-grid role-targets">
    {Object.keys(profile.roleFamilies).map(family => {
      const priority = profile.preferredRoleFamilies?.includes(family) ? "preferred" :
        profile.acceptableRoleFamilies?.includes(family) ? "acceptable" : "off";
      return <label key={family}>{roleLabel(family)}
        <select value={priority} onChange={event => {
          const value = event.target.value;
          onChange({
            ...profile,
            preferredRoleFamilies: toggle(profile.preferredRoleFamilies, family, value === "preferred"),
            acceptableRoleFamilies: toggle(profile.acceptableRoleFamilies, family, value === "acceptable"),
          });
        }}>
          <option value="preferred">Primary target</option>
          <option value="acceptable">Also include</option>
          <option value="off">Off</option>
        </select>
      </label>;
    })}
  </div>;
}

function SearchProfile({ profile, onChange }: { profile: ProfileConfig; onChange: (value: ProfileConfig) => void }) {
  const skills = profile.skills ?? [];
  const targets = [...(profile.preferredRoleFamilies ?? []), ...(profile.acceptableRoleFamilies ?? [])];
  function updateSkill(index: number, patch: Partial<(typeof skills)[number]>) {
    onChange({ ...profile, skills: skills.map((skill, i) => i === index ? { ...skill, ...patch } : skill) });
  }
  return <>
    <section className="evidence-section location-settings">
      <h2>Target roles</h2>
      <p>Primary targets rank higher. Both target levels contribute to discovery searches.</p>
      <RoleTargets profile={profile} onChange={onChange} />
      {targets.length > 0 && <details className="role-phrases">
        <summary>Edit job title phrases</summary>
        <div className="settings-grid">
          {targets.map(family => <ListField key={family} label={`${roleLabel(family)} titles`} values={profile.roleFamilies[family]} lines
            onChange={value => onChange({ ...profile, roleFamilies: { ...profile.roleFamilies, [family]: value } })} />)}
        </div>
      </details>}
    </section>
    <section className="evidence-section location-settings">
      <div className="section-heading">
        <h2>Skills</h2>
        <button type="button" onClick={() => onChange({ ...profile, skills: [...skills, { term: "", weight: 3 }] })}>Add skill</button>
      </div>
      <p>A higher weight gives a skill more influence on the match score.</p>
      <div className="skill-settings">
        {skills.map((skill, index) => <div className="skill-setting" key={index}>
          <label>Skill {index + 1}<input required value={skill.term} onChange={event => updateSkill(index, { term: event.target.value })} /></label>
          <label>Weight<input required type="number" min={0.01} step="any" value={Number.isFinite(skill.weight) ? skill.weight : ""}
            onChange={event => updateSkill(index, { weight: event.target.valueAsNumber })} /></label>
          <button type="button" aria-label={`Remove skill ${index + 1}`}
            onClick={() => onChange({ ...profile, skills: skills.filter((_, position) => position !== index) })}>Remove</button>
        </div>)}
      </div>
    </section>
    <section className="evidence-section location-settings">
      <h2>Job preferences</h2>
      <div className="settings-grid">
        <fieldset className="profile-checkboxes">
          <legend>Preferred seniority</legend>
          {seniorities.map(([value, name]) => <label key={value}>
            <input type="checkbox" checked={profile.desiredSeniority?.includes(value) ?? false}
              onChange={event => onChange({ ...profile,
                desiredSeniority: toggle(profile.desiredSeniority, value, event.target.checked),
                excludedSeniority: event.target.checked ? toggle(profile.excludedSeniority, value, false) : profile.excludedSeniority,
              })} />{name}
          </label>)}
        </fieldset>
        <fieldset className="profile-checkboxes">
          <legend>Excluded seniority</legend>
          {seniorities.map(([value, name]) => <label key={value}>
            <input type="checkbox" checked={profile.excludedSeniority?.includes(value) ?? false}
              onChange={event => onChange({ ...profile,
                excludedSeniority: toggle(profile.excludedSeniority, value, event.target.checked),
                desiredSeniority: event.target.checked ? toggle(profile.desiredSeniority, value, false) : profile.desiredSeniority,
              })} />{name}
          </label>)}
        </fieldset>
        <fieldset className="profile-checkboxes">
          <legend>Preferred work arrangement</legend>
          {arrangements.map(([value, name]) => <label key={value}>
            <input type="checkbox" checked={profile.preferredWorkArrangements?.includes(value) ?? false}
              onChange={event => onChange({ ...profile, preferredWorkArrangements: toggle<WorkArrangement>(profile.preferredWorkArrangements, value, event.target.checked) })} />{name}
          </label>)}
        </fieldset>
        <fieldset className="profile-checkboxes">
          <legend>Preferred job languages</legend>
          {jobLanguages.map(([name, aliases]) => <label key={name}>
            <input type="checkbox" checked={aliases.some(alias => profile.languages?.includes(alias))}
              onChange={event => {
                const other = (profile.languages ?? []).filter(language => !aliases.some(alias => alias === language));
                onChange({ ...profile, languages: event.target.checked ? [...other, ...aliases] : other });
              }} />{name}
          </label>)}
          <small>Leave both unchecked to include either language. This preference applies when the vacancy specifies a language.</small>
        </fieldset>
        <ListField label="Deal-breakers" values={profile.dealBreakers} onChange={dealBreakers => onChange({ ...profile, dealBreakers })} lines />
        <ListField label="Excluded title terms" values={profile.excludeTitleTerms} onChange={excludeTitleTerms => onChange({ ...profile, excludeTitleTerms })} lines />
      </div>
    </section>
  </>;
}

function ProfileEditor({ settings }: { settings: WorkspaceSettings }) {
  const { save, saving, reload } = useWorkspaceSettings();
  const [mode, setMode] = useState(settings.mode);
  const [drafts, setDrafts] = useState<Partial<WorkspaceSettings["profiles"]>>({});
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const profile = drafts[mode] ?? settings.profiles[mode];
  const changed = mode !== settings.mode || Boolean(drafts[mode]);
  const update = (value: ProfileConfig) => {
    setMessage("");
    setDrafts(current => ({ ...current, [mode]: value }));
  };

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!changed || saving) return;
    setError("");
    setMessage("");
    try {
      const saved = await save({ mode, profile: drafts[mode] });
      setDrafts(current => ({ ...current, [mode]: undefined }));
      setMessage(saved.updated ? `Settings saved. Reclassified ${saved.updated} ${saved.updated === 1 ? "job" : "jobs"}.` : "Settings saved.");
    } catch (failure) {
      setError((failure as Error).message);
    }
  }

  return <form className="workspace-settings" onSubmit={submit}>
    <fieldset className="settings-form" disabled={saving}>
      <section className="evidence-section location-settings">
        <h2>Search mode</h2>
        <ModePicker mode={mode} select={value => {
          setMessage("");
          setError("");
          setMode(value);
        }} />
        <p>Active mode is <strong>{settings.mode === "diego" ? "Diego" : "Custom"}</strong>. Saving a mode change updates job rankings and keeps your application history.</p>
      </section>
      <div key={`${mode}:${settings.revision}`}>
        {mode === "custom" && <SearchProfile profile={profile} onChange={update} />}
        <LocationSettings profile={profile} onChange={update} anchors={settings.anchors} custom={mode === "custom"} />
      </div>
      <div className="profile-save-bar">
        <div>
          {error && <p className="error" role="alert">{error} {error.includes("another tab") && <button type="button" onClick={() => {
            setDrafts({});
            setError("");
            reload();
          }}>Reload settings</button>}</p>}
          {message && !error && <p role="status">{message}</p>}
          {changed && !error && <p>Unsaved changes</p>}
        </div>
        <button className="primary" type="submit" disabled={!changed || saving}>{saving ? "Saving…" : mode !== settings.mode ? "Save and switch mode" : "Save settings"}</button>
      </div>
    </fieldset>
  </form>;
}

export default function SettingsPage() {
  const { settings, error, reload } = useWorkspaceSettings();
  return <>
    <header className="page-head dense-head"><div><h1>Settings</h1></div><Link className="button" to="/welcome">Open welcome guide</Link></header>
    {error ? <div className="error" role="alert">{error} <button type="button" onClick={reload}>Retry</button></div>
      : settings ? <ProfileEditor settings={settings} />
      : <p className="dense-empty" role="status">Loading settings…</p>}
  </>;
}
