import { Citation, CONTRACT_LIMITS, ERROR_CODES, ScreeningError } from './contracts.mjs';

const invalidEvidence = () => new ScreeningError(ERROR_CODES.EVIDENCE_INVALID, '公开资料结构无效，请重新获取资料。', 502);
const invalidCitation = message => new ScreeningError(ERROR_CODES.CITATION_INVALID, message, 502);
const normalizeBreaks = text => text.replace(/\r\n/g, '\n');

export function summarizeViews(values = []) {
  if (!Array.isArray(values)) throw invalidEvidence();
  const a = values.filter(x => typeof x === 'number' && Number.isFinite(x) && x >= 0).sort((x,y) => x-y);
  if (!a.length) return {sampleSize:0,mean:null,median:null,maxShare:null};
  const sum = a.reduce((x,y) => x+y, 0), mid = Math.floor(a.length/2);
  return {sampleSize:a.length,mean:sum/a.length,median:a.length%2 ? a[mid] : (a[mid-1]+a[mid])/2,maxShare:sum ? a[a.length-1]/sum : null};
}

// A located quote establishes provenance; claims still need review.
export function assertCitations(citations, docs) {
  if (!Array.isArray(citations) || citations.length > CONTRACT_LIMITS.citations) throw invalidCitation('引用格式无效。');
  if (!Array.isArray(docs) || docs.some(d => !d || typeof d.id !== 'string' || typeof d.text !== 'string')) throw invalidEvidence();
  const index = new Map(docs.map(d => [d.id,normalizeBreaks(d.text)]));
  for (const c of citations) {
    if (!Citation.safeParse(c).success || !index.get(c.source_id)?.includes(normalizeBreaks(c.quote))) {
      throw invalidCitation('引用无法在原始资料中定位。');
    }
  }
}

export function makeEvidence(channel, videos = [], initialVideos = videos) {
  if (!channel || typeof channel.id !== 'string' || !channel.id.trim() || !Array.isArray(videos)
    || !Array.isArray(initialVideos) || [...videos,...initialVideos].some(v => !v || typeof v.id !== 'string' || !v.id.trim())) throw invalidEvidence();
  const docs = [
    {id:'c:'+channel.id,url:'https://www.youtube.com/channel/'+channel.id,text:(channel.title || '')+'\n'+(channel.description || '')},
    ...videos.map(v => ({id:'v:'+v.id,url:'https://www.youtube.com/watch?v='+v.id,text:(v.title || '')+'\n'+(v.description || '')})),
    {id:'m:'+channel.id,url:'https://www.youtube.com/channel/'+channel.id,kind:'youtube_api',text:JSON.stringify({source:'YouTube Data API v3 snapshot; view statistics calculated by the application',channel_id:channel.id,declaredCountry:channel.declaredCountry || null,subscribers:channel.subscribers ?? null,views:summarizeViews(videos.map(v => v.views)),initial_views:summarizeViews(initialVideos.map(v => v.views))})},
  ];
  return {docs,views:summarizeViews(videos.map(v => v.views)),audienceCountry:null,declaredCountry:channel.declaredCountry || null};
}
