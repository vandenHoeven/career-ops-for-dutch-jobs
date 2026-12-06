import type { DatabaseSync } from "node:sqlite";
import type { ProfileConfig } from "./types.js";

export type ProfileMode = "diego" | "custom";

export interface ProfileState {
  mode: ProfileMode;
  onboardingComplete: boolean;
  revision: number;
  diego?: ProfileConfig;
  custom?: ProfileConfig;
}

export function readProfileState(db: DatabaseSync): ProfileState | undefined {
  const row = db.prepare("SELECT value FROM dashboard_profile WHERE id = 1").get();
  return row ? JSON.parse(String(row.value)) as ProfileState : undefined;
}

export function writeProfileState(db: DatabaseSync, state: ProfileState): void {
  db.prepare("UPDATE dashboard_profile SET value = ? WHERE id = 1").run(JSON.stringify(state));
}

export function customStarter(diego: ProfileConfig): ProfileConfig {
  const targets = ["data-science", "machine-learning", "ai-engineer", "data-analytics"]
    .filter(family => Object.hasOwn(diego.roleFamilies, family));
  return {
    country: diego.country,
    countryAliases: diego.countryAliases,
    remoteAliases: diego.remoteAliases,
    roleFamilies: {
      "data-engineering": ["data engineer", "data platform engineer", "data pipeline engineer", "data-ingenieur"],
      "analytics-engineering": ["analytics engineer", "analytics engineering"],
      ...diego.roleFamilies,
    },
    technicalEvidenceTerms: diego.technicalEvidenceTerms,
    descriptionRoleTerms: diego.descriptionRoleTerms,
    evidenceRequiredTitleTerms: diego.evidenceRequiredTitleTerms,
    structuredRoleTerms: diego.structuredRoleTerms,
    minimumDescriptionTechnicalEvidence: diego.minimumDescriptionTechnicalEvidence,
    preferredRoleFamilies: targets.length ? targets : Object.keys(diego.roleFamilies).slice(0, 1),
    acceptableRoleFamilies: [],
    excludeTitleTerms: [],
    expiryAfterMissedScans: diego.expiryAfterMissedScans,
    skills: [{ term: "Python", weight: 3 }, { term: "SQL", weight: 3 }, { term: "machine learning", weight: 3 }],
  };
}

export function effectiveProfile(state: ProfileState | undefined, diego: ProfileConfig): ProfileConfig {
  if (state?.mode !== "custom") return state?.diego ?? diego;
  const profile = state.custom ?? customStarter(diego);
  const selected = new Set([...(profile.preferredRoleFamilies ?? []), ...(profile.acceptableRoleFamilies ?? [])]);
  const selectedTerms = (terms: Record<string, string[]> = {}) =>
    Object.fromEntries(Object.entries(terms).filter(([family]) => selected.has(family)));
  return {
    ...profile,
    languages: profile.languages?.length ? profile.languages : ["english", "engels", "dutch", "nederlands"],
    preferredLocations: profile.locationPreferences?.stronglyPreferredCities ?? profile.preferredLocations,
    roleFamilies: selectedTerms(profile.roleFamilies),
    technicalEvidenceTerms: selectedTerms(profile.technicalEvidenceTerms),
    descriptionRoleTerms: selectedTerms(profile.descriptionRoleTerms),
    evidenceRequiredTitleTerms: selectedTerms(profile.evidenceRequiredTitleTerms),
    structuredRoleTerms: selectedTerms(profile.structuredRoleTerms),
  };
}
