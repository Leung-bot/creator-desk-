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
   result={notes:['脚本资料整理：'+(input.sources[1]?.text.split('\n')[0]||'')],missing:['受众与口语未知']};
  }else{
   const index=Number(input.sources[0].id.split('_').at(-1)),source=input.sources[1],evidence=source?[{source_id:source.id,quote:source.text.split('\n')[0]}]:[];
   if(system.includes('Independently examine')){
    const expand=index===0&&input.facts.sample.length===10;
    result={action:expand?'request_evidence':'ready_for_human',reason:expand?'脚本审查：户外音箱样本仅10条，请扩展后复核。':['脚本审查：已扩展至20条，受众与商业条件交给人工核实。','脚本审查：样本是烹饪教程，与户外音箱目标不匹配，交给人工确认。','脚本审查：主题与指标不足，保留未知交给人工。'][index],requests:expand?['读取20条近期视频']:[],evidence};
   }else result={verdict:['consider','not_fit','insufficient'][index],reason:['脚本示例：标题包含户外便携音箱测试，内容方向相关；受众与商业条件未知。','脚本示例：近期标题为烹饪教程，与要求的户外音箱测试内容不匹配。','脚本示例：标题未注明具体主题，播放指标也未知，无法判断内容适配。'][index],evidence,missing:['合成资料不代表真实模型表现；受众与商业条件未知']};
  }
  return {model:DEMO_MODEL,usage:null,message:{role:'assistant',content:JSON.stringify(result)}};
 }};
 return {youtube,model};
}
