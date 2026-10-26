export const headers=['达人名称','平台','平台账号','主页链接','邮箱','国家或地区','内容领域','粉丝量','联系方式来源','备注'];
const keys=['name','platform','handle','profile_url','email','country','niche','followers','source','note'];
export function parseCSV(input){
  const s=input.replace(/^\uFEFF/,'');const rows=[];let row=[],cell='',quoted=false,closed=false;
  for(let i=0;i<s.length;i++){const c=s[i];if(quoted){if(c==='"'&&s[i+1]==='"'){cell+='"';i++;}else if(c==='"'){quoted=false;closed=true;}else cell+=c;}else if(c==='"'){if(cell||closed)throw Error('CSV 引号格式不正确。');quoted=true;}else if(c===','||c==='\n'||c==='\r'){row.push(cell);cell='';closed=false;if(c!==','){if(c==='\r'&&s[i+1]==='\n')i++;if(row.some(x=>x.trim()))rows.push(row);row=[];}}else{if(closed&&!/\s/.test(c))throw Error('CSV 引号后的内容无效。');if(!closed)cell+=c;}}
  if(quoted)throw Error('CSV 存在未闭合的引号。');row.push(cell);if(row.some(x=>x.trim()))rows.push(row);
  if(rows.length<2)throw Error('请提供表头和至少一行数据。');if(rows.length>1001)throw Error('每次最多导入 1000 位达人，请拆分文件。');
  const titles=rows.shift().map(x=>x.trim());if(!titles.includes('达人名称')&&!titles.includes('name'))throw Error('缺少“达人名称”列，请使用导入模板。');
  return rows.map(r=>Object.fromEntries(keys.map((key,i)=>{const pos=titles.findIndex(t=>t===key||t===headers[i]);return [key,pos<0?'':r[pos]?.trim()||''];})));
}
export function csvText(rows){return '\uFEFF'+rows.map(r=>r.map(v=>{let s=String(v??'');if(/^[\s]*[=+\-@]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}).join(',')).join('\r\n');}
