import { createHash } from 'node:crypto';
import { loadProfile } from './config.js';
import { roleSearches } from './role-search.js';
import type { DiscoveryBatch, DiscoveryCandidate, DiscoverySource, DiscoverySourceArm, DiscoveryWindow, FetchContext, ProfileConfig, RawJob } from './types.js';

const SEARCH_URL='https://www.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search';
const DETAIL_URL='https://www.linkedin.com/jobs-guest/jobs/api/jobPosting';
const SOURCE_ID='linkedin-guest';

const decode=(value='')=>value.replace(/<br\s*\/?\s*>/gi,'\n').replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;/gi,' ').replace(/&amp;/gi,'&').replace(/&quot;|&#34;/gi,'"').replace(/&#39;|&apos;/gi,"'").replace(/&lt;/gi,'<').replace(/&gt;/gi,'>').replace(/&#(\d+);/g,(_,number)=>String.fromCodePoint(Number(number))).replace(/\s+/g,' ').trim();
const content=(html:string,classPart:string)=>decode(html.match(new RegExp(`<[^>]+class=["'][^"']*${classPart}[^"']*["'][^>]*>([\\s\\S]*?)<\\/[^>]+>`,'i'))?.[1]);
const attribute=(html:string,name:string)=>decode(html.match(new RegExp(`${name}=["']([^"']*)`,'i'))?.[1]);
const idFrom=(html:string)=>html.match(/urn:li:jobPosting:(\d+)/i)?.[1]??html.match(/\/jobs\/view\/(?:[^?"']*?-)?(\d+)(?:[/?"']|$)/i)?.[1];

export function parseLinkedInGuestSearch(html:string):RawJob[]{
 const rows:RawJob[]=[];
 for(const match of html.matchAll(/<li(?:\s[^>]*)?>([\s\S]*?)<\/li>/gi)){
  const block=match[1],externalId=idFrom(block);
  const href=decode(block.match(/<a[^>]+class=["'][^"']*(?:base-card__full-link|full-link)[^"']*["'][^>]+href=["']([^"']+)/i)?.[1]??block.match(/<a[^>]+href=["']([^"']+)["'][^>]+class=["'][^"']*(?:base-card__full-link|full-link)/i)?.[1]);
  const title=content(block,'(?:base-search-card__title|_title)'),company=content(block,'(?:base-search-card__subtitle|_subtitle)'),location=content(block,'(?:job-search-card__location|_location)');
  const time=block.match(/<time[^>]*>([\s\S]*?)<\/time>/i)?.[0]??'';
  if(!externalId||!href||!title||!company)continue;
  const postedAt = attribute(time, 'datetime');
  rows.push({externalId,company,title,location,postedAt:Number.isFinite(Date.parse(postedAt))?postedAt:undefined,url:href.split('?')[0],raw:{source:SOURCE_ID,externalId}});
 }
 return rows;
}

export function parseLinkedInGuestDetail(html:string):{description?:string;criteria:Record<string,string>}{
 const descriptionHtml=html.match(/<div[^>]+class=["'][^"']*show-more-less-html__markup[^"']*["'][^>]*>([\s\S]*?)<\/div>\s*<\/div>/i)?.[1]??html.match(/<div[^>]+class=["'][^"']*description[^"']*["'][^>]*>([\s\S]*?)<\/div>/i)?.[1];
 const criteria:Record<string,string>={};
 for(const match of html.matchAll(/<li[^>]+class=["'][^"']*description__job-criteria-item[^"']*["'][^>]*>([\s\S]*?)<\/li>/gi)){
  const label=content(match[1],'description__job-criteria-subheader'),value=content(match[1],'description__job-criteria-text');if(label)criteria[label]=value;
 }
 return {description:decode(descriptionHtml)||undefined,criteria};
}

function candidate(job:RawJob):DiscoveryCandidate{return {sourceId:SOURCE_ID,company:job.company,headquarters:'unknown',jobs:[job]};}

export function parseLinkedInPocReport(payload:unknown):RawJob[]{
 const report=payload as any,details=new Map<string,any>((Array.isArray(report?.detailRuns)?report.detailRuns:[]).map((row:any)=>[String(row.id??''),row]));
 const jobs=new Map<string,RawJob>();
 for(const run of Array.isArray(report?.searchRuns)?report.searchRuns:[]){
  if(!String(run?.name??'').startsWith('page-')||!Array.isArray(run.jobs))continue;
  for(const row of run.jobs){
   const externalId=String(row?.id??'').trim(),url=String(row?.url??'').trim(),title=String(row?.title??'').trim(),company=String(row?.company??'').trim();if(!externalId||!url||!title||!company)continue;
   const detail=details.get(externalId),description=typeof detail?.description==='string'?detail.description:undefined;
   jobs.set(externalId,{externalId,company,title,location:String(row.location??'').trim(),postedAt:String(row.postedAt??'').trim()||undefined,url:url.split('?')[0],description,raw:{source:SOURCE_ID,criteria:detail?.criteria??{},capturedDescriptionLength:Number(detail?.descriptionLength)||undefined,capturedPoc:true}});
  }
 }
 return [...jobs.values()];
}

export function linkedInGuestSourceFromPocReport(payload:unknown):DiscoverySource{
 const jobs=parseLinkedInPocReport(payload);
 return {id:SOURCE_ID,label:'LinkedIn Guest (EXPERIMENTAL fixture)',license:'Saved local POC response',kind:'job-feed',experimental:true,async discover(_context,cursor,limit){const page=jobs.slice(cursor,cursor+limit);return {candidates:page.map(candidate),nextCursor:cursor+page.length,total:jobs.length};}};
}

export interface LinkedInGuestOptions {allowLiveCollection:boolean;keywords?:string;location?:string;maxPerCall?:number;profile?:ProfileConfig}
export function linkedInKeywordsFromProfile(profile:ProfileConfig):string{
 const families=[...(profile.preferredRoleFamilies??[]),...(profile.acceptableRoleFamilies??[]),...Object.keys(profile.roleFamilies)],seen=new Set<string>(),terms:string[]=[];
 for(const family of families){
  if(seen.has(family))continue;seen.add(family);
  const term=profile.roleFamilies[family]?.[0]?.trim();if(term)terms.push(term);
 }
 return terms.map(term=>term.includes(' ')?`"${term}"`:term).join(' OR ');
}
export function fetchLinkedInGuestDetail(context: FetchContext, externalId: string) {
  if (!/^\d+$/.test(externalId)) throw new Error("Invalid LinkedIn posting ID");
  return context.fetchText(`${DETAIL_URL}/${externalId}`).then(parseLinkedInGuestDetail);
}

export function createLinkedInGuestSource(options: LinkedInGuestOptions): DiscoverySource {
  const location = options.location ?? "Netherlands";
  const maxPerCall = Math.max(1, Math.min(options.maxPerCall ?? 50, 50));
  let firstPull = true;
  let profile = options.profile;
  let searchArms: DiscoverySourceArm[] | undefined;
  const listArms = async () => {
    if (searchArms) return searchArms;
    const searches = options.keywords === undefined
      ? roleSearches(profile ??= await loadProfile())
      : [{ query: options.keywords, roleFamily: undefined }];
    searchArms = searches.filter(search => search.query.trim()).map(search => {
      const key = createHash("sha256").update(JSON.stringify([search.query, location])).digest("hex").slice(0, 16);
      return { id: `linkedin-guest:${key}`, label: `LinkedIn · ${search.query}`, metadata: { ...search, location } };
    });
    if (!searchArms.length) throw new Error("CareerOps profile has no role-family search terms");
    return searchArms;
  };

  async function collect(context: FetchContext, query: string, cursor: number, limit: number, arm?: DiscoverySourceArm, window?:DiscoveryWindow): Promise<DiscoveryBatch> {
    if (!options.allowLiveCollection) throw new Error("LinkedIn Guest live collection is disabled; confirm permission before enabling it");
    const wanted = Math.max(1, Math.min(limit, maxPerCall));
    const pageBudget = Math.ceil(wanted / 10);
    const jobs = new Map<string, RawJob>();
    let nextCursor = Math.max(0, cursor);
    let exhausted = false;
    for (let page = 0; page < pageBudget && jobs.size < wanted && nextCursor < 1000; page++) {
      const url = new URL(SEARCH_URL);
      url.searchParams.set("keywords", query);
      url.searchParams.set("location", location);
      url.searchParams.set("start", String(nextCursor));
      const html = await context.fetchText(url.toString());
      const cards = parseLinkedInGuestSearch(html);
      if (window && !cards.length && html.trim() && !/^\s*<!--[^]*-->\s*$/.test(html)) {
        throw new Error("LinkedIn Guest returned an unrecognized job listing response");
      }
      const selected = cards.slice(0, wanted - jobs.size);
      for (const job of selected) jobs.set(job.externalId ?? job.url, job);
      nextCursor += selected.length;
      if (!selected.length || (cards.length < 10 && selected.length === cards.length)) {
        exhausted = true;
        break;
      }
    }
    const candidates = [...jobs.values()].map(job => ({ ...candidate(job), searchArmId: arm?.id, searchArmLabel: arm?.label }));
    return {
      candidates, nextCursor, arm,
      exhaustedReason: window && nextCursor >= 1000 ? "provider-cap"
        : exhausted || nextCursor >= 1000 ? (candidates.length ? "end-of-results" : "no-results") : undefined,
    };
  }

  return {
    id: SOURCE_ID, label: "LinkedIn Guest (EXPERIMENTAL)", license: "Unofficial guest HTML; live collection requires LinkedIn permission",
    kind: "job-feed", experimental: true, listArms,
    discoverArm(context, arm, limit, cursor = 0, window) {
      return collect(context, String(arm.metadata?.query ?? ""), cursor, limit, arm, window);
    },
    async discover(context, cursor, limit) {
      const query = options.keywords ?? linkedInKeywordsFromProfile(profile ??= await loadProfile());
      if (!query.trim()) throw new Error("CareerOps profile has no role-family search terms");
      const start = firstPull ? 0 : cursor;
      firstPull = false;
      return collect(context, query, start, limit);
    },
  };
}

export function linkedInGuestEnabled():boolean{return process.env.DIEGO_ENABLE_LINKEDIN_GUEST==='true'&&process.env.DIEGO_LINKEDIN_GUEST_PERMISSION_CONFIRMED==='true';}
export function configuredLinkedInGuestSource(profile?:ProfileConfig):DiscoverySource{return createLinkedInGuestSource({allowLiveCollection:linkedInGuestEnabled(),keywords:process.env.DIEGO_LINKEDIN_GUEST_KEYWORDS,location:process.env.DIEGO_LINKEDIN_GUEST_LOCATION,profile});}
