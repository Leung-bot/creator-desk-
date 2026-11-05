import { createRun, readRun } from '../../lib/screening/store.mjs';
import { makeEvidence } from '../../lib/screening/facts.mjs';
import { syntheticChannel, syntheticVideos } from '../fixtures/screening.mjs';
export async function seedReadyCandidate(db,actor,project) {
 const run=await createRun(db,actor,{project_id:project.id,request_id:crypto.randomUUID(),input_text:'@demo',mode:'live',settings:{rubric_confirmed:true}});
 const body={channel:syntheticChannel,videos:syntheticVideos,evidence:makeEvidence(syntheticChannel,syntheticVideos),fetchedAt:new Date().toISOString(),expiresAt:new Date(Date.now()+7*86400000).toISOString(),rubricVersion:1,inputAliases:['https://youtube.com/@demo'],assessment:{verdict:'consider',reason:'Outdoor speaker content.',evidence:[],missing:['Audience geography']},review:{action:'ready_for_human'}};
 await db.prepare("UPDATE screening_candidates SET stage='human',channel_id=?,body_json=? WHERE id=?").bind(syntheticChannel.id,JSON.stringify(body),run.candidates[0].id).run();
 await db.prepare("UPDATE screening_runs SET status='batch_complete',rubric_json=? WHERE id=?").bind(JSON.stringify({product:'Portable speaker',content_goal:'Hiking',target_markets:[],target_languages:[],explicit_requirements:[],unknowns:[]}),run.id).run();
 const ready=await readRun(db,run.id);return {run:ready,candidate:ready.candidates[0]};
}
