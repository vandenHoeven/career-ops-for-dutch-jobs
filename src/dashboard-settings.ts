import { loadDiegoProfile, validateProfile } from "./config.js";
import type { Store } from "./database.js";
import { commuteAnchors } from "./locations.js";
import { customStarter, effectiveProfile, readProfileState, writeProfileState, type ProfileMode, type ProfileState } from "./profile-state.js";
import { reclassifyForProfile } from "./quality.js";
import { profileFingerprint } from "./scoring.js";
import type { ProfileConfig } from "./types.js";

type SettingsChange = {
  revision: number;
  mode?: ProfileMode;
  profile?: ProfileConfig;
  completeWelcome?: true;
};

function settingsView(state: ProfileState, diego: ProfileConfig) {
  const active = effectiveProfile(state, diego);
  const anchor = active.locationPreferences?.anchor;
  return {
    mode: state.mode,
    revision: state.revision,
    showWelcome: !state.onboardingComplete,
    commuteCity: anchor?.aliases?.[0] ?? anchor?.city,
    easyQueue: state.mode === "diego",
    profiles: { diego: state.diego ?? diego, custom: state.custom ?? customStarter(diego) },
    anchors: commuteAnchors,
  };
}

export async function dashboardSettings(store: Store) {
  const diego = await loadDiegoProfile();
  return settingsView(readProfileState(store.db)!, diego);
}

export async function changeDashboardSettings(
  store: Store,
  change: SettingsChange | { legacyProfile: ProfileConfig },
  beforeReclassification: () => void,
) {
  const diego = await loadDiegoProfile();
  return store.transaction(() => {
    const current = readProfileState(store.db)!;
    const legacy = "legacyProfile" in change;
    if (!legacy && !Number.isInteger(change.revision))
      throw Object.assign(new Error("A settings revision is required."), { statusCode: 400 });
    if (!legacy && change.revision !== current.revision)
      throw Object.assign(new Error("Settings changed in another tab. Reload and try again."), { statusCode: 409 });
    const mode = legacy ? current.mode : change.mode ?? current.mode;
    if (mode !== "diego" && mode !== "custom")
      throw Object.assign(new Error("Choose Diego mode or Custom mode."), { statusCode: 400 });
    const next = { ...current, mode, revision: current.revision + 1 };
    if (!legacy && change.completeWelcome === true) next.onboardingComplete = true;
    const profile = legacy ? change.legacyProfile : change.profile;
    if (profile !== undefined) {
      validateProfile(profile);
      if (mode === "custom") {
        const targets = [...(profile.preferredRoleFamilies ?? []), ...(profile.acceptableRoleFamilies ?? [])];
        if (profile.country !== "Netherlands" || !targets.length)
          throw Object.assign(new Error("Select at least one target role for your Netherlands search."), { statusCode: 400 });
        if (targets.some(family => !profile.roleFamilies[family]?.length))
          throw Object.assign(new Error("Each selected role needs at least one job title phrase."), { statusCode: 400 });
      }
      if (legacy && mode === "custom") {
        const catalog = current.custom ?? customStarter(diego);
        next.custom = {
          ...profile,
          roleFamilies: { ...catalog.roleFamilies, ...profile.roleFamilies },
          technicalEvidenceTerms: { ...catalog.technicalEvidenceTerms, ...profile.technicalEvidenceTerms },
          descriptionRoleTerms: { ...catalog.descriptionRoleTerms, ...profile.descriptionRoleTerms },
          evidenceRequiredTitleTerms: { ...catalog.evidenceRequiredTitleTerms, ...profile.evidenceRequiredTitleTerms },
          structuredRoleTerms: { ...catalog.structuredRoleTerms, ...profile.structuredRoleTerms },
        };
      } else {
        next[mode] = profile;
      }
    }
    const active = effectiveProfile(next, diego);
    let updated = 0;
    if (profileFingerprint(active) !== profileFingerprint(effectiveProfile(current, diego))) {
      beforeReclassification();
      updated = reclassifyForProfile(store, active);
    }
    writeProfileState(store.db, next);
    return { ...settingsView(next, diego), profile: active, updated };
  });
}
