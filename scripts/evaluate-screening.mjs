import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const verdicts=new Set(['priority','consider','not_fit','insufficient']);
// Unknown observations remain null; labels never come from coercion or defaults.
export function evaluate(rows){
 if(!Array.isArray(rows))throw new Error('Invalid input: expected an array.');
 const result={total:rows.length,labelled:0,unlabelled:0,agreements:0,agreementDenominator:0,agreement:null,reviewed:0,unreviewed:0,unsupportedCount:0,unsupportedRate:null,missingPredictions:0,labelledMissingPredictions:0,disagreements:[]};
 const ids=new Set();
 rows.forEach((row,index)=>{
  const invalid=field=>{throw new Error(`Invalid row ${index+1}: ${field}.`);};
  if(!row||typeof row!=='object'||Array.isArray(row))invalid('object required');
  if(typeof row.id!=='string'||!row.id.trim()||ids.has(row.id))invalid('unique nonempty id required');ids.add(row.id);
  for(const key of ['human','predicted'])if(row[key]!==null&&!verdicts.has(row[key]))invalid(key+' must be a verdict or null');
  if(row.unsupported!==null&&typeof row.unsupported!=='boolean')invalid('unsupported must be boolean or null');
  if(row.predicted===null)result.missingPredictions++;
  if(row.human===null)result.unlabelled++;else{
   result.labelled++;if(row.predicted===null)result.labelledMissingPredictions++;
   if(row.human===row.predicted)result.agreements++;else result.disagreements.push(row.id);
  }
  if(row.unsupported===null)result.unreviewed++;else{result.reviewed++;if(row.unsupported)result.unsupportedCount++;}
 });
 result.agreementDenominator=result.labelled;
 result.agreement=result.labelled?result.agreements/result.labelled:null;
 result.unsupportedRate=result.reviewed?result.unsupportedCount/result.reviewed:null;
 return result;
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 const args=process.argv.slice(2);
 if(args.length===1&&['--help','-h'].includes(args[0]))console.log('Usage: node scripts/evaluate-screening.mjs <json-path>');
 else if(args.length!==1){console.error('Expected one JSON file. Use --help.');process.exitCode=2;}
 else{
  let rows;
  try{rows=JSON.parse(readFileSync(args[0],'utf8'));}catch{console.error('Cannot read a valid JSON input file.');process.exitCode=2;}
  if(process.exitCode!==2)try{console.log(JSON.stringify(evaluate(rows),null,2));}catch(error){console.error(error.message);process.exitCode=2;}
 }
}
