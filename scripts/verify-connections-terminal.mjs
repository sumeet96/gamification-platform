#!/usr/bin/env node
// Execute the real finalizer in a disposable schema, never public fixture rows.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { Client } from 'pg'
assert.equal(process.env.NEON_BRANCH,'two-arm-release-verify')
assert.equal(new URL(process.env.DATABASE_URL).hostname,'ep-royal-rice-axfbm687.c-4.us-east-2.aws.neon.tech')
const schema=`verify_terminal_${randomUUID().replaceAll('-','')}`
assert.match(schema,/^verify_terminal_[a-f0-9]{32}$/)
const connectionUrl=new URL(process.env.DATABASE_URL)
if(process.argv.includes('--pooled')) connectionUrl.hostname='ep-royal-rice-axfbm687-pooler.c-4.us-east-2.aws.neon.tech'
const client=new Client({connectionString:connectionUrl.href,connectionTimeoutMillis:15000})
const report={checks:[]}
const record=check=>{report.checks.push(check);console.log('PASS: '+check)}
let created=false, baseline
try {
  await client.connect()
  baseline=(await client.query('select (select count(*) from public.events)::int events,(select count(*) from public.board_attempts)::int attempts')).rows[0]
  const source=await readFile(new URL('../app/api/connections/submit/route.ts',import.meta.url),'utf8')
  const start=source.indexOf('export async function finalizeConnectionsAttempt(')
  const end=source.indexOf('export async function POST(',start)
  assert.ok(start>=0&&end>start)
  const code=stripTypeScriptTypes("import {randomUUID} from 'node:crypto';\n"+source.slice(start,end))
  const {finalizeConnectionsAttempt}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'))
  const sql={query:async(text,values)=>(await client.query(text,values)).rows}
  await client.query(`create schema "${schema}"`);created=true
  await client.query(`set search_path to "${schema}",pg_catalog`)
  await client.query(`create table board_attempts(id text primary key,student_id text,course_id bigint,session_id text,game_type text,client_round int,board_id text,current_token_nonce text,state text,expires_at timestamptz,current_progress_version int,scoring_snapshot jsonb,finalization_id text,terminal_reason text,terminal_source text,terminal_at timestamptz,completion_event_id bigint,round_stop_event_id bigint);
    create table events(id bigserial primary key,session_id text,student_id text,course_id bigint,event_type text,game_type text,round int,question_id text,board_id text,board_attempt_id text,groups_solved int,mistakes_made int,terminal_reason text,points_delta int,occurred_at timestamptz,is_correct boolean,mode text,lever text,adapt_granularity text,boards_completed int,deselect_count int,shuffle_count int,time_taken_ms int,negative_applied boolean,net_after int);`)
  async function fixture(id,groups,mistakes,expired=false){
    await client.query(`insert into board_attempts(id,student_id,course_id,session_id,game_type,client_round,board_id,current_token_nonce,state,expires_at,current_progress_version,scoring_snapshot) values($1,'student',998004,'session','connections',7,'board',$1,'open',now()+($2::int*interval '1 minute'),0,$3::jsonb)`,[id,expired?-1:5,JSON.stringify({groups:[{},{},{},{}],points:{maxMistakes:4,perfectBonus:50,mistakePenalty:-10,floorAtOrBelow:1,floorPenalty:-20}})])
    for(let i=0;i<groups;i++) await client.query("insert into events(session_id,student_id,course_id,event_type,game_type,round,board_attempt_id,points_delta) values('session','student',998004,'group_solved','connections',7,$1,25)",[id])
    for(let i=0;i<mistakes;i++) await client.query("insert into events(event_type,game_type,board_attempt_id,is_correct) values('guess_submitted','connections',$1,false)",[id])
  }
  const input=id=>({attemptId:id,studentId:'student',courseId:'998004',nonce:id,progressVersion:0,
    behavior:{complete:true,deselectCount:3,shuffleCount:2,timeTakenMs:1250},boardsCompleted:999,roundNetBefore:999})
  await fixture('solved',4,0)
  assert.equal((await finalizeConnectionsAttempt(sql,input('solved'))).length,1,'capability: finalizer must actually write')
  record('Capability control: actual finalizer closes a solved attempt')
  let row=(await client.query("select * from events where event_type='board_complete' and board_attempt_id='solved'")).rows[0]
  assert.equal(row.deselect_count,3,'observed deselections must survive completion')
  assert.equal(row.shuffle_count,2)
  assert.equal(row.time_taken_ms,1250)
  assert.equal(row.boards_completed,1,'board count must come from database, not forged hint')
  assert.equal(row.net_after,150,'round net must sum server events, not forged hint')
  assert.equal(row.is_correct,true);assert.equal(row.negative_applied,false)
  assert.equal(row.adapt_granularity,'board');assert.equal(row.lever,'none')
  assert.equal(row.points_delta,50)
  const saved=JSON.stringify(row)
  assert.equal((await finalizeConnectionsAttempt(sql,{...input('solved'),behavior:{deselectCount:99}})).length,0)
  assert.equal(JSON.stringify((await client.query("select * from events where event_type='board_complete' and board_attempt_id='solved'")).rows[0]),saved)
  record('Observed behavioral measures, server facts and score preserved; replay cannot overwrite')
  await fixture('budget',1,4)
  await finalizeConnectionsAttempt(sql,input('budget'))
  row=(await client.query("select * from events where event_type='board_complete' and board_attempt_id='budget'")).rows[0]
  assert.equal(row.terminal_reason,'budget');assert.equal(row.is_correct,false)
  assert.equal(row.negative_applied,true);assert.equal(row.points_delta,-60)
  assert.equal(row.net_after,115);assert.equal(row.boards_completed,2)
  record('Budget penalty and cumulative round totals derive from database')
  await fixture('expired',0,0,true)
  await finalizeConnectionsAttempt(sql,{...input('expired'),terminalSource:'expiry'})
  row=(await client.query("select * from events where event_type='board_complete' and board_attempt_id='expired'")).rows[0]
  assert.equal(row.terminal_reason,'abandoned')
  assert.equal(row.deselect_count,null);assert.equal(row.shuffle_count,null);assert.equal(row.time_taken_ms,null)
  assert.equal((await client.query("select count(*)::int n from events where event_type='round_stop' and board_attempt_id='expired'")).rows[0].n,1)
  record('Server expiry preserves unknown behavior as null and writes one abandon stop')
  await fixture('abandon',0,0)
  await finalizeConnectionsAttempt(sql,{...input('abandon'),behavior:{deselectCount:-1,shuffleCount:Infinity,timeTakenMs:2147483648}})
  row=(await client.query("select * from events where event_type='board_complete' and board_attempt_id='abandon'")).rows[0]
  assert.equal(row.deselect_count,null);assert.equal(row.shuffle_count,null);assert.equal(row.time_taken_ms,null)
  record('Malformed measures do not block the terminal event or become fabricated observations')
  await fixture('resumed',4,0)
  await finalizeConnectionsAttempt(sql,{...input('resumed'),behavior:{complete:false,deselectCount:0,shuffleCount:0,timeTakenMs:100}})
  row=(await client.query("select * from events where event_type='board_complete' and board_attempt_id='resumed'")).rows[0]
  assert.equal(row.deselect_count,null);assert.equal(row.shuffle_count,null);assert.equal(row.time_taken_ms,null)
  assert.equal(row.terminal_reason,'solved');assert.equal(row.points_delta,50);assert.equal(row.is_correct,true)
  record('Resumed measurements stay unknown while authoritative solved completion and bonus survive')
  await fixture('wrong-owner',0,0)
  assert.equal((await finalizeConnectionsAttempt(sql,{...input('wrong-owner'),studentId:'forged'})).length,0)
  record('Wrong owner cannot write a terminal event')
} finally {
  await client.query('rollback').catch(()=>{})
  if(created) await client.query(`drop schema "${schema}" cascade`)
  // Do not return a pooled backend with a deleted synthetic schema search path.
  await client.query('set search_path to public,pg_catalog')
  if(baseline){assert.deepEqual((await client.query('select (select count(*) from public.events)::int events,(select count(*) from public.board_attempts)::int attempts')).rows[0],baseline);report.baseline=baseline;record('Synthetic schema removed; public baseline unchanged')}
  await client.end()
  await writeFile('spike-data/connections-terminal-report.json',JSON.stringify(report,null,2))
}
