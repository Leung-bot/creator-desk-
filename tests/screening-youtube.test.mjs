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
