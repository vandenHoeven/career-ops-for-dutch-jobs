import { useState } from "react";
import type { LocationAccessibilityPreferences, LocationAccessCityProfile, LocationTransportMode, ProfileConfig } from "../../src/types";
import { ListField } from "./SettingsFields";
import type { WorkspaceSettings } from "./WorkspaceSettings";

const modes: [LocationTransportMode, string][] = [
  ["direct-train", "Direct train"], ["train-transfer", "Train + transfer"], ["bus", "Bus-dominant"], ["car-only", "Car-only"],
];
const defaultAccess: LocationAccessibilityPreferences = {
  easyMaxMinutes: 45, mediumMaxMinutes: 75, closeOverrideKm: 40,
  modePenalties: { "direct-train": 0, "train-transfer": 10, bus: 20 }, cityProfiles: [],
};
const emptyCity: LocationAccessCityProfile = { city: "", aliases: [], distanceKm: 0, mode: "direct-train", source: "Manual estimate" };
const cityLabel = (city: string) => city.replace(/(^|[ -])([a-z])/g, (_, prefix, letter) => prefix + letter.toUpperCase());

type Preferences = NonNullable<ProfileConfig["locationPreferences"]>;

export default function LocationSettings({ profile, onChange, anchors, custom }: {
  profile: ProfileConfig;
  onChange: (profile: ProfileConfig) => void;
  anchors: WorkspaceSettings["anchors"];
  custom: boolean;
}) {
  const [cityRowsVersion, setCityRowsVersion] = useState(0);
  const preferences = profile.locationPreferences;
  const accessibility = preferences?.accessibility ?? defaultAccess;
  const update = (changes: Partial<Preferences>) => {
    if (preferences) onChange({ ...profile, locationPreferences: { ...preferences, ...changes } });
  };
  const updateAccess = (changes: Partial<LocationAccessibilityPreferences>) =>
    update({ accessibility: { ...accessibility, ...changes } });
  const updateCity = (index: number, changes: Partial<LocationAccessCityProfile>) =>
    updateAccess({ cityProfiles: accessibility.cityProfiles.map((city, position) => position === index ? { ...city, ...changes } : city) });
  const changeHome = (city: string, coordinates: Preferences["anchor"]) => {
    const anchor = { ...coordinates, city };
    const cityProfiles: LocationAccessCityProfile[] = city
      ? [{ city, distanceKm: 0, publicTransportMinutes: 0, mode: "direct-train", source: "Commute origin" }]
      : [];
    onChange({
      ...profile,
      locationPreferences: {
        ...preferences,
        anchor,
        stronglyPreferredCities: preferences?.stronglyPreferredCities ?? profile.preferredLocations ?? [],
        nearbyCities: preferences?.nearbyCities ?? [],
        accessibility: { ...accessibility, cityProfiles },
      },
    });
    setCityRowsVersion(version => version + 1);
  };
  const changeOrigin = (value: string) => {
    if (value === "none") {
      onChange({ ...profile, preferredLocations: preferences?.stronglyPreferredCities ?? profile.preferredLocations, locationPreferences: undefined });
    } else if (value === "manual") {
      changeHome("", { city: "", latitude: Number.NaN, longitude: Number.NaN });
    } else {
      changeHome(cityLabel(value), { city: cityLabel(value), ...anchors[value] });
    }
  };
  const origin = preferences ? (Object.hasOwn(anchors, preferences.anchor.city.toLowerCase()) ? preferences.anchor.city.toLowerCase() : "manual") : "none";
  const updateManualCity = (city: string) => {
    if (!preferences) return;
    const profiles = accessibility.cityProfiles;
    const cityProfiles = profiles[0]?.source === "Commute origin"
      ? (city.trim() ? [{ ...profiles[0], city }, ...profiles.slice(1)] : profiles.slice(1))
      : (city.trim() ? [{ ...emptyCity, city, publicTransportMinutes: 0, source: "Commute origin" }, ...profiles] : profiles);
    update({ anchor: { ...preferences.anchor, city }, accessibility: { ...accessibility, cityProfiles } });
  };
  return <>
    <section className="evidence-section location-settings">
      <div className="section-heading"><h2>Location priorities</h2></div>
      <div className="settings-grid" key={preferences ? "with-anchor" : "no-anchor"}>
        {custom && <label>Commute origin<select value={origin} onChange={event => changeOrigin(event.target.value)}>
          <option value="none">No commute origin</option>
          {Object.keys(anchors).sort().map(city => <option key={city} value={city}>{cityLabel(city)}</option>)}
          <option value="manual">Enter another city</option>
        </select><small>Changing the origin replaces estimates from the previous city.</small></label>}
        <ListField label="Strongly preferred cities" values={preferences?.stronglyPreferredCities ?? profile.preferredLocations}
          onChange={cities => preferences ? update({ stronglyPreferredCities: cities }) : onChange({ ...profile, preferredLocations: cities })} />
        {preferences && <>
          <ListField label="Nearby cities" values={preferences.nearbyCities} onChange={nearbyCities => update({ nearbyCities })} />
          <label>Scoring distance band<input type="number" min={1} value={preferences.distanceBandKm ?? 60}
            onChange={event => update({ distanceBandKm: Number(event.target.value) })} /><small>Kilometres from the commute origin</small></label>
        </>}
      </div>
      {custom && preferences && origin === "manual" && <div className="settings-grid manual-coordinates">
        <label>Origin city<input required value={preferences.anchor.city} onChange={event => updateManualCity(event.target.value)} /></label>
        {(["latitude", "longitude"] as const).map(field => <label key={field}>{field === "latitude" ? "Latitude" : "Longitude"}
          <input required type="number" step="any" min={field === "latitude" ? -90 : -180} max={field === "latitude" ? 90 : 180}
            value={Number.isFinite(preferences.anchor[field]) ? preferences.anchor[field] : ""}
            onChange={event => update({ anchor: { ...preferences.anchor, [field]: event.target.valueAsNumber } })} />
        </label>)}
      </div>}
    </section>
    {preferences && <section className="evidence-section location-settings">
      <div className="section-heading"><h2>Commute from {preferences.anchor.city || "your city"}</h2></div>
      <div className="access-thresholds">
        <label>Easy up to<input type="number" min={0} value={accessibility.easyMaxMinutes}
          onChange={event => updateAccess({ easyMaxMinutes: Number(event.target.value) })} /><small>Effective minutes</small></label>
        <label>Medium up to<input type="number" min={1} value={accessibility.mediumMaxMinutes}
          onChange={event => updateAccess({ mediumMaxMinutes: Number(event.target.value) })} /><small>Effective minutes</small></label>
        <label>Local override<input type="number" min={0} value={accessibility.closeOverrideKm}
          onChange={event => updateAccess({ closeOverrideKm: Number(event.target.value) })} /><small>Kilometres</small></label>
        <label>Transfer penalty<input type="number" min={0} value={accessibility.modePenalties["train-transfer"]}
          onChange={event => updateAccess({ modePenalties: { ...accessibility.modePenalties, "train-transfer": Number(event.target.value) } })} /><small>Minutes</small></label>
        <label>Bus penalty<input type="number" min={0} value={accessibility.modePenalties.bus}
          onChange={event => updateAccess({ modePenalties: { ...accessibility.modePenalties, bus: Number(event.target.value) } })} /><small>Minutes</small></label>
      </div>
      <div className="city-profile-head">
        <div><strong>City estimates</strong><small>Enter typical station-to-station travel times for the cities you consider commutable.</small></div>
        <button type="button" onClick={() => updateAccess({ cityProfiles: [...accessibility.cityProfiles, { ...emptyCity }] })}>Add city</button>
      </div>
      {accessibility.cityProfiles.length > 0 && <div className="city-profile-wrap">
        <table className="city-profile-table">
          <thead><tr><th>City and aliases</th><th>Distance</th><th>Transit</th><th>Mode</th><th>Evidence</th><th /></tr></thead>
          <tbody key={cityRowsVersion}>
            {accessibility.cityProfiles.map((city, index) => {
              const label = city.city || `City ${index + 1}`;
              return <tr key={index}>
                <td><input aria-label={`City ${index + 1}`} required value={city.city} onChange={event => updateCity(index, { city: event.target.value })} />
                  <ListField label={`${label} aliases`} values={city.aliases} onChange={aliases => updateCity(index, { aliases })} /></td>
                <td><input aria-label={`${label} distance`} type="number" min={0} step="any" value={city.distanceKm} onChange={event => updateCity(index, { distanceKm: Number(event.target.value) })} /><small>km</small></td>
                <td><input aria-label={`${label} travel minutes`} type="number" min={0} disabled={city.mode === "car-only"} value={city.publicTransportMinutes ?? ""} onChange={event => updateCity(index, { publicTransportMinutes: Number.isNaN(event.target.valueAsNumber) ? undefined : event.target.valueAsNumber })} /><small>minutes</small></td>
                <td><select aria-label={`${label} transport mode`} value={city.mode} onChange={event => {
                  const mode = event.target.value as LocationTransportMode;
                  updateCity(index, { mode, publicTransportMinutes: mode === "car-only" ? undefined : city.publicTransportMinutes });
                }}>{modes.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></td>
                <td><input aria-label={`${label} source`} value={city.source ?? ""} onChange={event => updateCity(index, { source: event.target.value })} />{city.updatedAt && <small>Updated {city.updatedAt}</small>}</td>
                <td><button type="button" aria-label={`Remove ${label}`} className="remove-city" onClick={() => {
                  updateAccess({ cityProfiles: accessibility.cityProfiles.filter((_, position) => position !== index) });
                  setCityRowsVersion(version => version + 1);
                }}>×</button></td>
              </tr>;
            })}
          </tbody>
        </table>
      </div>}
    </section>}
  </>;
}
