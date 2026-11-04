export function summarizeViews(values) {
  const a = values.filter(x => typeof x === 'number' && Number.isFinite(x) && x >= 0).sort((x,y) => x-y);
  if (!a.length) return {sampleSize:0,mean:null,median:null,maxShare:null};
  const sum = a.reduce((x,y) => x+y, 0), mid = Math.floor(a.length/2);
  return {sampleSize:a.length,mean:sum/a.length,median:a.length%2 ? a[mid] : (a[mid-1]+a[mid])/2,maxShare:sum ? a[a.length-1]/sum : null};
}

// A located quote establishes provenance; claims still need review.
export function assertCitations(citations, docs) {
  if (!Array.isArray(citations) || citations.length > 8) throw Error('引用格式无效。');
  const index = new Map(docs.map(d => [d.id,d.text]));
  for (const c of citations) {
    if (!c || typeof c.quote !== 'string' || c.quote.length < 8 || c.quote.length > 300 || !index.get(c.source_id)?.includes(c.quote)) {
      throw Error('引用无法在原始资料中定位。');
    }
  }
}

export function makeEvidence(channel, videos) {
  const docs = [
    {id:'c:'+channel.id,url:'https://www.youtube.com/channel/'+channel.id,text:channel.title+'\n'+(channel.description || '')},
    ...videos.map(v => ({id:'v:'+v.id,url:'https://www.youtube.com/watch?v='+v.id,text:v.title+'\n'+(v.description || '')})),
  ];
  return {docs,views:summarizeViews(videos.map(v => v.views)),audienceCountry:null,declaredCountry:channel.declaredCountry || null};
}
