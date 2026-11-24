const esc=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

export function discoveryHash(projectId='',sourceType='discover'){
 return 'discovery'+(projectId?'/'+encodeURIComponent(projectId):'')+(sourceType==='manual'?'?source=manual':'');
}
export function parseDiscoveryRoute(hash){
 try{
  const [path,query='',extra]=String(hash).replace(/^#/,'').split('?');if(extra!==undefined)return null;
  const parts=path.split('/');if(parts[0]!=='discovery'||parts.length>2||parts.length===2&&!parts[1])return null;
  const projectId=parts[1]?decodeURIComponent(parts[1]):'';
  if(projectId.includes('/')||/[\u0000-\u001f\u007f]/u.test(projectId))return null;
  const params=new URLSearchParams(query);
  if([...params.keys()].some(key=>key!=='source')||params.getAll('source').length>1)return null;
  const sourceType=params.get('source')??'discover';if(!['manual','discover'].includes(sourceType))return null;
  return {projectId,sourceType};
 }catch{return null;}
}

// Owns project navigation only. All task requests and scheduling remain in the
// existing screening controller; there is no second executor here.
export function createDiscoveryWorkspace({getProjects,getRole,screeningUI,onNavigate,onNewProject,getRoot=()=>document.querySelector('#discovery-root')}){
 let projectId='',sourceType='discover',lastProjectId='',active=false;
 function open(route={}){
  screeningUI.leave();active=true;sourceType=route.sourceType==='manual'?'manual':'discover';
  const projects=getProjects()??[];
  projectId=route.projectId||((projects.some(p=>p.id===lastProjectId)&&lastProjectId)||(projects.length===1?projects[0].id:''));
  if(projectId&&projects.some(p=>p.id===projectId)){
   lastProjectId=projectId;
   return screeningUI.open(projectId,{sourceType,embedded:true,onSourceChange:value=>{
    if(active){sourceType=value;onNavigate({projectId,sourceType});}
   }});
  }
 }
 function render(){
  const projects=getProjects()??[],me=getRole(),canCreate=['admin','member'].includes(me?.role),selected=projects.find(p=>p.id===projectId);
  return `<section id="discovery-root" class="discovery-workspace"><div class="heading"><div><p class="discovery-kicker">YouTube 找人 · DeepSeek 筛选</p><h1>AI 达人发现与筛选</h1><p class="sub">写下产品和合作目标，先确认找人方案，再筛选值得联系的达人。</p></div></div><section class="panel discovery-project-picker"><label for="discovery-project">本次合作项目<select id="discovery-project" data-discovery-project><option value="">选择一个项目</option>${projects.map(p=>`<option value="${esc(p.id)}" ${p.id===projectId?'selected':''}>${esc(p.name)}${me?.role!=='admin'&&p.owner_id!==me?.id?'（仅查看）':''}</option>`).join('')}</select></label>${canCreate?'<button type="button" data-discovery-create>新建项目</button>':''}<p class="field-help">任务与筛选标准归入所选项目，达人仍需人工确认后才加入项目名单。</p></section>${selected?screeningUI.render():`<section class="panel discovery-empty"><h2>${projectId?'这个项目已不可用':projects.length?'先选择本次合作项目':'先建一个合作项目'}</h2><p>${projectId?'可以重新选择项目，已有任务不会被删除。':projects.length?'选好项目后填写 Brief，或切换到手动导入已有达人。':canCreate?'填写项目名称和 Brief，就可以开始找人。':'当前没有可查看的项目，请联系项目负责人。'}</p></section>`}</section>`;
 }
 function afterRender(){
  const el=getRoot();if(!el||!active)return;
  el.onchange=e=>{if(e.target.hasAttribute?.('data-discovery-project'))onNavigate({projectId:e.target.value,sourceType});};
  el.onclick=e=>{if(e.target.closest?.('[data-discovery-create]')&&['admin','member'].includes(getRole()?.role)){e.preventDefault();onNewProject(sourceType);}};
  if(projectId)screeningUI.afterRender();
 }
 function leave(){active=false;screeningUI.leave();}
 return {open,render,afterRender,leave};
}
