import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import { authenticate, operate } from '../../lib/crm.mjs';
export async function withScreeningDb(fn) {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec('PRAGMA foreign_keys=ON');
  for (const f of readdirSync(new URL('../../drizzle/', import.meta.url)).filter(f=>f.endsWith('.sql')).sort()) sqlite.exec(readFileSync(new URL('../../drizzle/'+f, import.meta.url),'utf8').replaceAll('--> statement-breakpoint',''));
  let batchQueue=Promise.resolve();
  const db = {prepare(sql) { let values=[]; return {bind(...args){values=args;return this;},async first(){return sqlite.prepare(sql).get(...values)||null;},async all(){return {results:sqlite.prepare(sql).all(...values)};},async run(){return {meta:{changes:Number(sqlite.prepare(sql).run(...values).changes)}};}};}, batch(statements){
    const result=batchQueue.then(async()=>{
      sqlite.exec('BEGIN');
      try {const results=[];for(const s of statements)results.push(await s.run());sqlite.exec('COMMIT');return results;}
      catch(e){sqlite.exec('ROLLBACK');throw e;}
    });
    // Each caller observes its failure; a rollback does not poison later batches.
    batchQueue=result.catch(()=>{});
    return result;
  }};
  try {
    const admin=await authenticate(db,{userId:'admin',email:'boss@example.com'},'boss@example.com');
    for (const [email,role] of [['alice@example.com','member'],['viewer@example.com','viewer']]) await operate(db,admin,'member.save',{email,name:email,role});
    const actor=await authenticate(db,{userId:'alice',email:'alice@example.com'},'boss@example.com');
    const viewer=await authenticate(db,{userId:'viewer',email:'viewer@example.com'},'boss@example.com');
    const project=await operate(db,actor,'project.save',{name:'Speakers',brief:'Portable speaker for hiking'});
    return await fn({db,sqlite,admin,actor,viewer,project});
  } finally {sqlite.close();}
}
