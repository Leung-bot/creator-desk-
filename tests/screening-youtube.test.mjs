import test from 'node:test';
import assert from 'node:assert/strict';
import { createYouTube } from '../lib/screening/youtube.mjs';

const secret = 'fake-secret-never-return';
const channel = { id:'UCdemo', snippet:{title:'Demo',customUrl:'@demo',description:'a'.repeat(5001),country:'US'}, statistics:{subscriberCount:'0'}, contentDetails:{relatedPlaylists:{uploads:'UUdemo'}} };
const video = (id, extra={}) => ({id,snippet:{title:id,channelId:'UCdemo',description:'b'.repeat(3001),publishedAt:'2026-01-02T00:00:00Z'},statistics:{viewCount:'0',likeCount:'4'},contentDetails:{duration:'PT3M'},...extra});
function setup(responses) {
 const calls=[];
 const api=createYouTube({apiKey:secret,clock:()=>new Date('2026-11-04T00:00:00Z'),fetcher:async(url,init)=>{calls.push({url:new URL(url),init});const next=responses.shift();if(next instanceof Error)throw next;return next instanceof Response?next:Response.json(next);}});
 return {api,calls};
}
const items=(...rows)=>({items:rows});
const code=c=>e=>{assert.equal(e.code,c);assert.ok(!String(e).includes(secret));assert.ok(!String(e).includes('evil'));return true;};

test('redirects are blocked at Google origin without following',async()=>{
 const {api,calls}=setup([new Response(null,{status:302,headers:{Location:'https://evil.test/'}})]);
 await assert.rejects(api.read({kind:'handle',value:'demo'},10),code('YOUTUBE_REDIRECT'));
 assert.equal(calls.length,1);assert.equal(calls[0].url.origin,'https://www.googleapis.com');assert.equal(calls[0].init.redirect,'manual');assert.ok(calls[0].init.signal instanceof AbortSignal);assert.equal(api.requests,1);
});
test('missing config prevents requests',async()=>{let calls=0;const api=createYouTube({fetcher:()=>{calls++;}});await assert.rejects(api.resolve({kind:'handle',value:'demo'}),code('YOUTUBE_NOT_CONFIGURED'));assert.equal(calls,0);assert.equal(api.requests,0);});
test('handle read normalizes evidence, omits removed and foreign videos, deduplicates IDs and sorts',async()=>{
 const {api,calls}=setup([items(channel),items({contentDetails:{videoId:'a'}},{contentDetails:{videoId:'a'}},{contentDetails:{videoId:'b'}},{contentDetails:{videoId:'removed'}},{contentDetails:{videoId:'foreign'}}),items(video('a',{snippet:{channelId:'UCdemo',publishedAt:'2026-01-01T00:00:00Z'}}),video('b'),video('foreign',{snippet:{channelId:'other'}}))]);
 const result=await api.read({kind:'handle',value:'demo'});assert.equal(result.channel.subscribers,0);assert.equal(result.channel.description.length,5000);assert.equal(result.channel.descriptionTruncated,true);assert.equal(result.channel.declaredCountry,'US');assert.deepEqual(result.videos.map(v=>v.id),['b','a']);assert.equal(result.videos[0].description.length,3000);assert.equal(result.videos[0].descriptionTruncated,true);assert.equal(result.videos[0].views,0);assert.equal(result.videos[0].comments,null);assert.equal(result.fetchedAt,'2026-11-04T00:00:00.000Z');assert.equal(calls[0].url.searchParams.get('forHandle'),'demo');assert.equal(calls[1].url.searchParams.get('maxResults'),'10');assert.equal(calls[2].url.searchParams.get('id'),'a,b,removed,foreign');assert.equal(api.requests,3);
 for(const c of calls){assert.equal(c.init.method,'GET');assert.equal(c.url.searchParams.get('key'),secret);}
});
test('channel and video references resolve the same channel identity',async()=>{const {api,calls}=setup([items(channel),items(video('CaseSensitive')),items(channel)]);const direct=await api.resolve({kind:'channel',value:'UCdemo'});const viaVideo=await api.resolve({kind:'video',value:'CaseSensitive'});assert.deepEqual(direct,viaVideo);assert.equal(calls[0].url.searchParams.get('id'),'UCdemo');assert.equal(calls[1].url.searchParams.get('id'),'CaseSensitive');assert.equal(calls[2].url.searchParams.get('id'),'UCdemo');});
test('hidden, malformed and missing counts stay unknown',async()=>{for(const value of [undefined,'-1','1.5',1,'9007199254740992','abc']){const {api}=setup([items({...channel,statistics:{subscriberCount:value}})]);assert.equal((await api.resolve({kind:'channel',value:'UCdemo'})).subscribers,null);}const {api}=setup([items({...channel,statistics:{subscriberCount:'12',hiddenSubscriberCount:true}})]);assert.equal((await api.resolve({kind:'handle',value:'demo'})).subscribers,null);});
test('counts validate before fetch, expanded count is 20, absent uploads and empty playlists skip video request',async()=>{const {api,calls}=setup([items()]);for(const count of [0,21,1.5,'10',null]){await assert.rejects(api.read({kind:'handle',value:'demo'},count));await assert.rejects(api.uploads(channel,count));}assert.equal(calls.length,0);assert.deepEqual(await api.uploads({id:'UCdemo',uploadsId:null}),[]);assert.deepEqual(await api.uploads({id:'UCdemo',uploadsId:'UUdemo'},20),[]);assert.equal(calls[0].url.searchParams.get('maxResults'),'20');});
test('missing channels and video channel IDs are not found',async()=>{for(const response of [items(),items({id:'x',snippet:{}})]){const {api}=setup([response]);await assert.rejects(api.resolve({kind:'video',value:'x'}),code('CHANNEL_NOT_FOUND'));}const {api}=setup([items()]);await assert.rejects(api.resolve({kind:'channel',value:'x'}),code('CHANNEL_NOT_FOUND'));});
test('quota, malformed, non JSON, and network failures are sanitized',async()=>{for(const [response,expected] of [[new Response(secret,{status:429}),'YOUTUBE_QUOTA'],[Response.json({error:{errors:[{reason:'quotaExceeded'}],message:secret}},{status:403}),'YOUTUBE_QUOTA'],[Response.json({error:{message:secret}},{status:500}),'YOUTUBE_RESPONSE'],[Response.json({oops:secret}),'YOUTUBE_RESPONSE'],[new Response(secret,{status:500}),'YOUTUBE_RESPONSE'],[new Error(secret),'YOUTUBE_UNAVAILABLE'],[new DOMException(secret,'TimeoutError'),'YOUTUBE_TIMEOUT']]){const {api}=setup([response]);await assert.rejects(api.resolve({kind:'handle',value:'demo'}),code(expected));assert.equal(api.requests,1);}});
test('unknown dates remain absent and follow dated videos; missing metrics are not zero',async()=>{
 const {api}=setup([items({contentDetails:{videoId:'undated'}},{contentDetails:{videoId:'dated'}}),items(video('undated',{snippet:{channelId:'UCdemo'},statistics:{viewCount:'bad',likeCount:'0',commentCount:'-2'},contentDetails:{}}),video('dated'))]);
 const rows=await api.uploads({id:'UCdemo',uploadsId:'UUdemo'});
 assert.deepEqual(rows.map(row=>row.id),['dated','undated']);assert.equal(rows[1].publishedAt,null);assert.equal(rows[1].views,null);assert.equal(rows[1].likes,0);assert.equal(rows[1].comments,null);assert.equal(rows[1].duration,null);
});
test('all documented quota reasons and malformed items are classified safely',async()=>{
 for(const reason of ['dailyLimitExceeded','rateLimitExceeded']){const {api}=setup([Response.json({error:{errors:[{reason}]}},{status:403})]);await assert.rejects(api.resolve({kind:'handle',value:'demo'}),code('YOUTUBE_QUOTA'));}
 for(const body of [{items:null},{items:[null]},{items:[[]]},{items:[{}]}]){const {api}=setup([body]);await assert.rejects(api.resolve({kind:'handle',value:'demo'}),code('YOUTUBE_RESPONSE'));}
});

test('malformed playlist references and video IDs reject rather than fabricate evidence',async()=>{
 for(const row of [{},{contentDetails:{}},{contentDetails:{videoId:''}},{contentDetails:{videoId:12}}]){const {api}=setup([items(row)]);await assert.rejects(api.uploads({id:'UCdemo',uploadsId:'UUdemo'}),code('YOUTUBE_RESPONSE'));}
 for(const id of [undefined,'',12]){const {api}=setup([items({contentDetails:{videoId:'valid'}}),items({...video('valid'),id})]);await assert.rejects(api.uploads({id:'UCdemo',uploadsId:'UUdemo'}),code('YOUTUBE_RESPONSE'));}
});
test('quota reasons in any upstream error entry are recognized',async()=>{const {api}=setup([Response.json({error:{errors:[{reason:'other'},{reason:'quotaExceeded'}],message:secret}},{status:403})]);await assert.rejects(api.resolve({kind:'handle',value:'demo'}),code('YOUTUBE_QUOTA'));});

test('invalid references fail before requests and trimming preserves video ID case',async()=>{
 const invalid=setup([]);
 for(const ref of [null,undefined,{}, {kind:'other',value:'x'},{kind:'handle',value:' '},{kind:'video',value:3}])await assert.rejects(invalid.api.resolve(ref),code('YOUTUBE_INVALID_REFERENCE'));
 assert.equal(invalid.calls.length,0);
 const ref={kind:'video',value:' CaseSensitive '};const h=setup([items(video('CaseSensitive')),items(channel)]);
 await h.api.resolve(ref);assert.equal(h.calls[0].url.searchParams.get('id'),'CaseSensitive');assert.equal(ref.value,' CaseSensitive ');
});

test('timeouts are distinct from network failures and missing playlists are not empty results',async()=>{
 for(const name of ['TimeoutError','AbortError']){
  const h=setup([new DOMException(secret,name)]);await assert.rejects(h.api.resolve({kind:'handle',value:'demo'}),e=>e.code==='YOUTUBE_TIMEOUT'&&e.status===504&&!e.message.includes(secret));assert.equal(h.calls.length,1);
 }
 const missing=setup([Response.json({error:{errors:[{reason:'playlistNotFound'}]}},{status:404})]);
 await assert.rejects(missing.api.uploads({id:'UCdemo',uploadsId:'missing'}),code('YOUTUBE_RESPONSE'));assert.equal(missing.calls.length,1);
 const empty=setup([items()]);assert.deepEqual(await empty.api.uploads({id:'UCdemo',uploadsId:'empty'}),[]);
 const malformed=setup([{}]);await assert.rejects(malformed.api.resolve({kind:'handle',value:'demo'}),code('YOUTUBE_RESPONSE'));
});

const discoveryChannel = n => 'UC'+String(n).padStart(22,'A');
const searchVideo = (n,channelId=discoveryChannel(1),extra={}) => ({id:{kind:'youtube#video',videoId:'Video'+String(n).padStart(6,'0')},snippet:{channelId,title:'Synthetic review '+n,publishedAt:'2026-11-01T09:30:00Z'},...extra});

test('search is one fixed video page with normalized parameters, precise provenance and no pagination',async()=>{
 const query={q:' speaker &key=evil&type=channel ',relevanceLanguage:' EN ',regionCode:' us ',publishedDays:30};
 const before=structuredClone(query);
 const h=setup([{...items(searchVideo(1),searchVideo(2),searchVideo(3,discoveryChannel(2))),nextPageToken:'do-not-follow',private:secret}]);
 const result=await h.api.searchChannels(query);
 assert.deepEqual(query,before);assert.equal(h.calls.length,1);assert.equal(h.api.requests,1);
 const {url,init}=h.calls[0];
 assert.equal(url.origin,'https://www.googleapis.com');assert.equal(url.pathname,'/youtube/v3/search');
 assert.deepEqual(Object.fromEntries(url.searchParams),{part:'snippet',type:'video',maxResults:'50',order:'relevance',q:query.q.trim(),relevanceLanguage:'en',regionCode:'US',publishedAfter:'2026-10-05T00:00:00.000Z',key:secret});
 assert.equal(url.searchParams.getAll('key').length,1);assert.equal(init.redirect,'manual');assert.equal(init.method,'GET');assert.ok(init.signal instanceof AbortSignal);
 const normalized={q:query.q.trim(),relevanceLanguage:'en',regionCode:'US',publishedDays:30};
 assert.deepEqual(result,{items:[{channelId:discoveryChannel(1),matchedVideoId:'Video000001',matchedTitle:'Synthetic review 1',publishedAt:'2026-11-01T09:30:00Z',query:normalized},{channelId:discoveryChannel(2),matchedVideoId:'Video000003',matchedTitle:'Synthetic review 3',publishedAt:'2026-11-01T09:30:00Z',query:normalized}],returnedVideos:3});
 assert.ok(!JSON.stringify(result).includes(secret));assert.ok(!JSON.stringify(result).includes('do-not-follow'));
});

test('search leaves unspecified locales out and uses the reproducible default activity window',async()=>{
 const h=setup([items()]);assert.deepEqual(await h.api.searchChannels({q:'评测',relevanceLanguage:'',regionCode:' '}),{items:[],returnedVideos:0});
 const params=h.calls[0].url.searchParams;
 assert.equal(params.get('publishedAfter'),'2026-05-08T00:00:00.000Z');assert.equal(params.has('regionCode'),false);assert.equal(params.has('relevanceLanguage'),false);
 const cn=setup([items()]);await cn.api.searchChannels({q:'测评',relevanceLanguage:'ZH-HANT'});assert.equal(cn.calls[0].url.searchParams.get('relevanceLanguage'),'zh-Hant');
});

test('invalid search input and invalid clocks fail before HTTP without changing caller data',async()=>{
 const h=setup([]);
 for(const value of [undefined,null,{},[],{q:' '},{q:'x',regionCode:'ZZ'},{q:'x',relevanceLanguage:'zz'},{q:'x',publishedDays:29},{q:'x',pageToken:'forged'},{q:'x',key:'forged'},{q:'x',url:'https://evil.test'}])await assert.rejects(h.api.searchChannels(value),e=>e.code==='YOUTUBE_INVALID_SEARCH_QUERY'&&e.status===400);
 assert.equal(h.calls.length,0);assert.equal(h.api.requests,0);
 for(const now of [new Date('bad'),new Date(-8640000000000000),new Date('10000-01-01T00:00:00Z'),'2026-11-04']){
  const api=createYouTube({apiKey:secret,clock:()=>now,fetcher:()=>assert.fail('invalid clock made a request')});
  await assert.rejects(api.searchChannels({q:'x'}),code('YOUTUBE_INVALID_SEARCH_QUERY'));
 }
});

test('search rejects malformed video envelopes and never returns partially trusted results',async()=>{
 const valid=searchVideo(1);
 const wrongRows=[{...valid,id:'Video000001'},{...valid,id:{kind:'youtube#channel',videoId:'Video000001'}},{...valid,id:{kind:'youtube#video',videoId:'short'}},{...valid,snippet:{...valid.snippet,channelId:'UCbad'}},{...valid,snippet:{...valid.snippet,title:7}},{...valid,snippet:{...valid.snippet,publishedAt:'not-a-date'}},{...valid,snippet:{...valid.snippet,publishedAt:'2026'}}];
 for(const row of wrongRows){const h=setup([items(valid,row)]);await assert.rejects(h.api.searchChannels({q:'x'}),code('YOUTUBE_RESPONSE'));assert.equal(h.calls.length,1);}
 for(const body of [{},{items:null},items(null),items(...Array.from({length:51},(_,i)=>searchVideo(i)))]){const h=setup([body]);await assert.rejects(h.api.searchChannels({q:'x'}),code('YOUTUBE_RESPONSE'));}
});

test('search reuses sanitized quota, redirect, timeout and network handling without replay',async()=>{
 for(const [response,expected] of [
  [Response.json({error:{message:secret,errors:[{reason:'quotaExceeded'}]}},{status:403}),'YOUTUBE_QUOTA'],
  [new Response(secret,{status:429}),'YOUTUBE_QUOTA'],
  [new Response(null,{status:302,headers:{location:'https://evil.test'}}),'YOUTUBE_REDIRECT'],
  [new DOMException(secret,'TimeoutError'),'YOUTUBE_TIMEOUT'],
  [new DOMException(secret,'AbortError'),'YOUTUBE_TIMEOUT'],
  [new Error(secret),'YOUTUBE_UNAVAILABLE'],
  [new Response(secret,{status:500}),'YOUTUBE_RESPONSE'],
  [new Response('not-json'),'YOUTUBE_RESPONSE'],
 ]){const h=setup([response]);await assert.rejects(h.api.searchChannels({q:'review'}),code(expected));assert.equal(h.calls.length,1);assert.equal(h.api.requests,1);}
});

test('channel summaries deduplicate requests, preserve input order and leave removed channels absent',async()=>{
 const id1='UC'+'Ab'.repeat(11),id2=discoveryChannel(2),missing=discoveryChannel(3);
 const input=[' '+id1+' ',id2,id1,missing],before=[...input];
 const h=setup([items({id:id2,snippet:{title:'Hidden',customUrl:'@hidden'},statistics:{hiddenSubscriberCount:true,subscriberCount:'123'},contentDetails:{relatedPlaylists:{uploads:'UUhidden'}},private:secret},{id:id1,snippet:{title:'Known',customUrl:'@known',country:'US'},statistics:{subscriberCount:'0'},contentDetails:{relatedPlaylists:{uploads:'UUknown'}}})]);
 assert.deepEqual(await h.api.getChannelsSummary(input),[{id:id1,title:'Known',handle:'@known',declaredCountry:'US',subscribers:0,uploadsId:'UUknown'},{id:id2,title:'Hidden',handle:'@hidden',declaredCountry:null,subscribers:null,uploadsId:'UUhidden'}]);
 assert.deepEqual(input,before);assert.equal(h.calls.length,1);
 assert.equal(h.calls[0].url.pathname,'/youtube/v3/channels');assert.deepEqual(Object.fromEntries(h.calls[0].url.searchParams),{part:'snippet,statistics,contentDetails',id:[id1,id2,missing].join(','),key:secret});
 const empty=setup([]);assert.deepEqual(await empty.api.getChannelsSummary([]),[]);assert.equal(empty.calls.length,0);
 const gone=setup([items()]);assert.deepEqual(await gone.api.getChannelsSummary([id1]),[]);assert.equal(gone.calls.length,1);
});

test('channel summary batches bound and validate every ID before making one request',async()=>{
 const h=setup([]);
 for(const ids of [null,undefined,'id',[null],[3],Array(1),['UCbad'],['https://youtube.com/@creator'],[discoveryChannel(1)+',evil'],Array(51).fill(discoveryChannel(1))])await assert.rejects(h.api.getChannelsSummary(ids),e=>e.code==='YOUTUBE_INVALID_CHANNEL_IDS'&&e.status===400);
 assert.equal(h.calls.length,0);
 const max=setup([items()]),ids=Array.from({length:50},(_,i)=>discoveryChannel(i));
 await max.api.getChannelsSummary(ids);assert.equal(max.calls.length,1);assert.equal(max.calls[0].url.searchParams.get('id').split(',').length,50);
});

test('channel summary foreign, duplicate or malformed rows fail and missing metrics stay unknown',async()=>{
 const id=discoveryChannel(1),row={id,snippet:{title:'Known',country:' '}};
 for(const rows of [[{...row,id:discoveryChannel(2)}],[row,row],[{...row,snippet:{}}],[{...row,snippet:{title:'Known',customUrl:2}}]]){const h=setup([items(...rows)]);await assert.rejects(h.api.getChannelsSummary([id]),code('YOUTUBE_RESPONSE'));assert.equal(h.calls.length,1);}
 const h=setup([items(row)]);assert.deepEqual(await h.api.getChannelsSummary([id]),[{id,title:'Known',handle:'',declaredCountry:null,subscribers:null,uploadsId:null}]);
 const denied=setup([Response.json({error:{message:secret,errors:[{reason:'quotaExceeded'}]}},{status:403})]);await assert.rejects(denied.api.getChannelsSummary([id]),code('YOUTUBE_QUOTA'));assert.equal(denied.calls.length,1);
});
