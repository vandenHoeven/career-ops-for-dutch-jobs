import { normalize, phrase } from "./text.js";
import type { ProfileConfig } from "./types.js";

export function roleSearches(profile: ProfileConfig): Array<{ roleFamily: string; query: string }> {
  const families = new Set([...(profile.preferredRoleFamilies ?? []), ...(profile.acceptableRoleFamilies ?? []), ...Object.keys(profile.roleFamilies)]);
  return [...families].flatMap(roleFamily => {
    const terms = new Map<string, string>();
    for (const term of profile.roleFamilies[roleFamily] ?? []) {
      const key = normalize(term);
      if (key && !terms.has(key)) terms.set(key, term.trim());
    }
    const titles = [...terms.values()];
    const searches = [];
    for (let offset = 0; offset < titles.length; offset += 3) {
      const query = titles.slice(offset, offset + 3).map(term => `"${term.replaceAll('"', '')}"`).join(" OR ");
      searches.push({ roleFamily, query });
    }
    return searches;
  });
}

export function searchRoleFamily(query: string, profile: ProfileConfig): string | undefined {
  const matching = Object.entries(profile.roleFamilies).filter(([, terms]) => terms.some(term => phrase(query, term)));
  return matching.length === 1 ? matching[0][0] : undefined;
}
