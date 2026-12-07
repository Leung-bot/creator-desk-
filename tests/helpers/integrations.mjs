export const TEST_MASTER_KEY=Buffer.alloc(32,19).toString('base64url');
export function fakeProviders({beforeResponse,models=['deepseek-flash','deepseek-v4-pro']}={}){
  const calls=[];
  const fetcher=async(input,init={})=>{
    const url=new URL(input);const token=url.searchParams.get('key')||String(init.headers?.Authorization||'').replace(/^Bearer /,'');
    calls.push({origin:url.origin,path:url.pathname,method:init.method,key:token});
    await beforeResponse?.({url,init,token});
    if(token.includes('invalid'))return Response.json({success:false,error_code:'AUTH_INVALID',message:token},{status:401});
    if(url.origin==='https://www.googleapis.com'&&url.pathname.endsWith('/channels'))return Response.json({items:[{id:'UCfixedpublictestchannel'}]});
    if(url.origin==='https://api.deepseek.com'&&url.pathname==='/models')return Response.json({data:models.map(id=>({id,name:id}))});
    if(url.origin==='https://skill.noxinfluencer.com'&&url.pathname==='/api/v1/quota')return Response.json({success:true,data:{remaining:40,used:10,total:50}});
    if(url.origin==='https://skill.noxinfluencer.com'&&url.pathname==='/api/v1/pricing/tools')return Response.json({success:true,data:{items:[]}});
    throw new Error('Unrecognized fake provider request; real network is forbidden.');
  };
  return {fetcher,calls};
}
export function fakeClock(){let now=Date.parse('2026-12-07T08:00:00Z');return {clock:()=>now,tick:(ms=5001)=>{now+=ms;}};}
export function latch(){let release;let entered;const gate=new Promise(resolve=>{release=resolve;});const ready=new Promise(resolve=>{entered=resolve;});return {gate,ready,release,entered};}
