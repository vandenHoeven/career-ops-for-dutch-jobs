import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { basename, dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { effectiveProfile, readProfileState } from "./profile-state.js";
import type { ProfileConfig, SourceConfig } from "./types.js";

const moduleDirectory = dirname(fileURLToPath(import.meta.url));
const moduleParent = resolve(moduleDirectory, "..");
export const projectRoot = basename(moduleParent) === "dist" ? resolve(moduleParent, "..") : moduleParent;
export const dataDir = resolve(process.env.DIEGO_DATA_DIR ?? resolve(projectRoot, "data"));
export const databasePath = resolve(process.env.DIEGO_DB_PATH ?? resolve(dataDir, "diego-career-ops.sqlite"));

async function readJson<T>(path: string): Promise<T> { return JSON.parse(await readFile(path, "utf8")) as T; }
export const loadDiegoProfile = () => readJson<ProfileConfig>(resolve(projectRoot, "config/profile.json"));

export async function loadProfile(storeDb?: DatabaseSync): Promise<ProfileConfig> {
  const diego = await loadDiegoProfile();
  if (storeDb) return effectiveProfile(readProfileState(storeDb), diego);
  if (!existsSync(databasePath)) return diego;
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    db.exec("PRAGMA busy_timeout=5000");
    const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'dashboard_profile'").get();
    return table ? effectiveProfile(readProfileState(db), diego) : diego;
  } finally {
    db.close();
  }
}

const invalidProfile = (message: string): never => { throw Object.assign(new Error(message), { statusCode: 400 }); };
const record = (value: unknown) => Boolean(value && typeof value === "object" && !Array.isArray(value));
const terms = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every(item => typeof item === "string" && item.trim());

export function validateProfile(profile: ProfileConfig): void {
  if (!profile || typeof profile.country !== "string" || !profile.country.trim() || !terms(profile.countryAliases)
      || !terms(profile.remoteAliases) || !terms(profile.excludeTitleTerms) || !record(profile.roleFamilies)
      || !Number.isInteger(profile.expiryAfterMissedScans) || profile.expiryAfterMissedScans < 1)
    invalidProfile("Invalid profile configuration.");
  for (const map of [profile.roleFamilies, profile.technicalEvidenceTerms, profile.descriptionRoleTerms,
    profile.evidenceRequiredTitleTerms, profile.structuredRoleTerms]) {
    if (map !== undefined && (!record(map) || Object.entries(map).some(([key, value]) => !key.trim() || !terms(value))))
      invalidProfile("Role terms must be lists of non-empty phrases.");
  }
  for (const list of [profile.preferredRoleFamilies, profile.acceptableRoleFamilies, profile.languages,
    profile.desiredSeniority, profile.excludedSeniority, profile.preferredLocations, profile.dealBreakers,
    profile.negativeTerms, profile.broadCandidateTitleTerms]) {
    if (list !== undefined && !terms(list)) invalidProfile("Profile preferences must be lists of non-empty values.");
  }
  if ([...(profile.preferredRoleFamilies ?? []), ...(profile.acceptableRoleFamilies ?? [])]
    .some(family => !Object.hasOwn(profile.roleFamilies, family))) invalidProfile("Select a configured role family.");
  if (profile.skills !== undefined && (!Array.isArray(profile.skills) || profile.skills.some(skill =>
    !skill || typeof skill.term !== "string" || !skill.term.trim() || !Number.isFinite(skill.weight) || skill.weight <= 0)))
    invalidProfile("Each skill needs a name and a positive weight.");
  if (profile.preferredWorkArrangements !== undefined && (!Array.isArray(profile.preferredWorkArrangements)
    || profile.preferredWorkArrangements.some(value => !["onsite", "hybrid", "remote", "unknown"].includes(value))))
    invalidProfile("Invalid work arrangement.");
  const location = profile.locationPreferences;
  if (location !== undefined && (!location?.anchor || typeof location.anchor.city !== "string" || !location.anchor.city.trim()
    || !Number.isFinite(location.anchor.latitude) || Math.abs(location.anchor.latitude) > 90
    || !Number.isFinite(location.anchor.longitude) || Math.abs(location.anchor.longitude) > 180
    || !terms(location.nearbyCities) || !terms(location.stronglyPreferredCities)
    || (location.anchor.aliases !== undefined && !terms(location.anchor.aliases))
    || (location.distanceBandKm !== undefined && (!Number.isFinite(location.distanceBandKm) || location.distanceBandKm <= 0))))
    invalidProfile("Enter a commute city, valid coordinates, and a positive scoring distance.");
  const access=profile.locationPreferences?.accessibility;
  if(access){
    if(!Number.isFinite(access.easyMaxMinutes)||!Number.isFinite(access.mediumMaxMinutes)||access.easyMaxMinutes<0||access.easyMaxMinutes>=access.mediumMaxMinutes)invalidProfile("Location access thresholds must be non-negative and easy must be lower than medium.");
    if(!Number.isFinite(access.closeOverrideKm)||access.closeOverrideKm<0)invalidProfile("Location close override must be a non-negative distance.");
    const modes=new Set(['direct-train','train-transfer','bus','car-only']),aliases=new Set<string>();
    if(!access.modePenalties || ['direct-train','train-transfer','bus'].some(mode => {
      const penalty = access.modePenalties[mode as keyof typeof access.modePenalties];
      return !Number.isFinite(penalty) || penalty < 0;
    })) invalidProfile("Location mode penalties must be non-negative.");
    if(!Array.isArray(access.cityProfiles)) invalidProfile("Invalid commute city list.");
    for(const city of access.cityProfiles){
      if(!city||typeof city.city!=="string"||!city.city.trim()||!modes.has(city.mode)||!Number.isFinite(city.distanceKm)||city.distanceKm<0||(city.aliases!==undefined&&!terms(city.aliases))||city.publicTransportMinutes!==undefined&&(!Number.isFinite(city.publicTransportMinutes)||city.publicTransportMinutes<0))invalidProfile(`Invalid location access profile for ${city?.city||'unnamed city'}.`);
      for(const alias of [city.city,...(city.aliases??[])]){const key=alias.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();if(!key)invalidProfile(`Invalid empty alias for ${city.city}.`);if(aliases.has(key))invalidProfile(`Duplicate location alias: ${alias}.`);aliases.add(key);}
    }
  }
}
export const loadSources = async () => (await readJson<SourceConfig[]>(resolve(projectRoot, "config/sources.json"))).filter(source => source.enabled !== false);
