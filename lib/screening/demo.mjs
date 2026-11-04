// Fixed, fictitious workflow sample. No model or network is called.
export const DEMO_MODEL='synthetic-scripted-demo (no model called)';
export const DEMO_BRIEF='虚构演示：便携音箱，希望获得户外测试内容。所有频道及结论均为脚本示例。';
export const DEMO_INPUT='@fictionaltrailaudio\n@fictionalcooking\n@fictionalunknown';
export function createDemo(){
 const videos=(index,count)=>Array.from({length:count},(_,i)=>({synthetic:true,id:`demo${index}${String(i).padStart(6,'0')}`,title:index===0?'Outdoor portable speaker test '+i:index===1?'Cooking tutorial '+i:'Unspecified topic '+i,description:'Synthetic scripted metadata; no real creator or performance evidence.',views:index===2?null:1000+i*100,duration:'PT8M',publishedAt:null}));
 const youtube={async read(ref,count){const index=['fictionaltrailaudio','fictionalcooking','fictionalunknown'].indexOf(ref.value.replace(/^@/,''));const n=Math.max(0,index);return {channel:{synthetic:true,id:'DEMO_CHANNEL_'+n,title:'Fictitious demo channel '+n,description:'Synthetic scripted sample; no real creator.',subscribers:null,declaredCountry:null},videos:videos(n,count),fetchedAt:new Date().toISOString()};},async uploads(channel,count){return videos(Number(channel.id.split('_').at(-1)),count);}};
 const model={async call(messages){const input=JSON.parse(messages[1].content),system=messages[0].content;let result;
  if(!input.sources)result={product:'虚构便携音箱',content_goal:'户外音箱测试',target_markets:[],target_languages:[],explicit_requirements:[],unknowns:['真实受众数据未知']};
  else if(system.includes('Return JSON with notes')){
   if(input.review_feedback?.action==='request_evidence'&&!messages.some(m=>m.role==='tool'))return {model:DEMO_MODEL,usage:null,message:{role:'assistant',content:null,tool_calls:[{id:'demo-tool',type:'function',function:{name:'recent_uploads',arguments:'{"count":20}'}}]}};
   result={notes:['脚本演示资料整理'],missing:['受众与口语未知']};
  }else if(system.includes('Independently examine')) result={action:input.sources[0].id.endsWith('_0')&&input.facts.sample.length===10?'request_evidence':'ready_for_human',reason:'脚本审查演示：保留未知项交给人工',requests:['读取20条近期视频'],evidence:[]};
  else result={verdict:input.sources[0].id.endsWith('_0')?'consider':input.sources[0].id.endsWith('_1')?'not_fit':'insufficient',reason:'合成脚本示例，不能代表真实模型效果',evidence:[],missing:['受众与商业条件未知']};
  return {model:DEMO_MODEL,usage:null,message:{role:'assistant',content:JSON.stringify(result)}};
 }};
 return {youtube,model};
}
