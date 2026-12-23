import assert from 'node:assert/strict';
import test from 'node:test';
import type { Db, Document } from 'mongodb';
import { reportPeriod, periodInput } from '../lib/agent-report-period';
import { askLiveOperations } from '../lib/openai-live-operations';

const now = new Date('2026-12-22T21:34:57.139Z');
test('report dates use Lagos calendar days through the generation instant', () => {
  for (const [question, start, end] of [
    ['Today', '2026-12-22', '2026-12-22'],
    ["Yesterday's orders", '2026-12-21', '2026-12-21'],
    ['last seven days','2026-12-16','2026-12-22'],
    ['past 7 days','2026-12-16','2026-12-22'],
    ['seven-day report','2026-12-16','2026-12-22'],
    ['last thirty days','2026-11-23','2026-12-22'],
    ['last 30 days','2026-11-23','2026-12-22'],
    ['summary','2026-11-23','2026-12-22']
  ]) {
    const {metadata,createdAt} = reportPeriod(question,undefined,now);
    assert.equal(metadata.from,start);
    assert.equal(metadata.to,end);
    assert.equal(metadata.timeZone,'Africa/Lagos');
    assert.equal(createdAt.$gte.toISOString(),new Date(start+'T00:00:00+01:00').toISOString());
    assert.equal(createdAt.$lte.toISOString(),end==='2026-12-22' ? now.toISOString() : '2026-12-21T22:59:59.999Z');
  }
  const midnight = new Date('2026-12-31T23:00:00Z');
  assert.equal(reportPeriod('today',undefined,midnight).metadata.from,'2027-01-01');
  assert.equal(reportPeriod('yesterday',undefined,midnight).metadata.to,'2026-12-31');
});

test('custom reporting dates are inclusive and validated before querying', () => {
  const selected = {kind:'custom',from:'2024-02-29',to:'2024-03-01'} as const;
  const range = reportPeriod('last seven days',selected,now);
  assert.equal(range.metadata.start,'2024-02-28T23:00:00.000Z');
  assert.equal(range.metadata.through,'2024-03-01T22:59:59.999Z');
  assert.deepEqual(reportPeriod('from 2024-02-29 to 2024-03-01',undefined,now),range);
  assert.equal(periodInput.safeParse({...selected, customerType:'all'}).success,false);
  for (const to of ['2024-02-28','2026-12-23','2025-02-29','invalid']) {
    assert.throws(()=>reportPeriod('',{...selected,to},now));
  }
  assert.throws(()=>reportPeriod('today and yesterday',undefined,now));
  assert.throws(()=>reportPeriod('last 90 days',undefined,now));
});

const config = { NODE_ENV:'production',APP_URL:'https://example.invalid',OPENAI_AGENT_ENABLED:'true',
  OPENAI_MASTER_AGENT_ID:'agent_fixture',OPENAI_API_KEY:'hidden-key' };
function reportDb(filters: Document[]) {
  return { collection(name:string) {
    function capture(filter:Document) {filters.push({ name,filter });}
    return {
      aggregate(stages: Document[]) {
        capture(stages[0].$match);
        return { toArray: async () => stages.length===4 ? [{count:3},{count:4}] : [] };
      },
      find(filter: Document) {
        capture(filter);
        return { sort:()=>({limit:()=>({toArray:async()=>[]})}) };
      },
      countDocuments(filter: Document) { capture(filter); return 0; }
    };
  }} as unknown as Db;
}

test('all report queries share backend bounds and retain live retail filters; audit excludes sensitive data', async t=>{
  Object.assign(process.env,config);
  const logs:Document[]=[];
  t.mock.method(console,'info',(name:string,line:string)=>{assert.equal(name,'agent_live_execution');logs.push(JSON.parse(line));});
  const filters: Document[]=[];
  let trace;
  const provider:typeof fetch=async(_,init)=>{
    const body=JSON.parse(String(init?.body));
    trace=new Headers(init?.headers).get('X-Client-Request-Id');
    assert.equal(body.agent_id,config.OPENAI_MASTER_AGENT_ID);
    const {retail,choices}=JSON.parse(body.input.slice(body.input.indexOf('{"question":')));
    assert.deepEqual(choices,[]);
    assert.equal(retail.from,'2024-02-29');
    assert.equal(retail.to,'2024-03-01');
    assert.equal(retail.totalOrders,7);
    const events=[
      {type:'agent.session.turn.output_text.done',text:JSON.stringify({answer:'hidden-answer',operation:0})},
      {type:'agent.session.turn.completed',turn:{}}
    ];
    return new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
  };
  const result=await askLiveOperations('hidden-question','retail','hidden-staff',reportDb(filters),provider,
    {kind:'custom',from:'2024-02-29',to:'2024-03-01'});
  assert.equal(filters.length,5);
  for(const {name,filter} of filters){
    assert.equal(filter.createdAt.$gte.toISOString(),'2024-02-28T23:00:00.000Z');
    assert.equal(filter.createdAt.$lte.toISOString(),'2024-03-01T22:59:59.999Z');
    if(name==='orders'){
      assert.deepEqual(filter.customerType,{$in:[null,'b2c']});
      assert.deepEqual(filter.reference,{$type:'string'});
      assert.deepEqual(filter.$or,[{paymentMode:'live'},{paymentMode:{$exists:false},testCheckout:{$ne:true}}]);
    }
  }
  assert.equal(result.proposal,null);
  assert.equal(result.operation,0);
  assert.equal(result.traceId,trace);
  assert.equal(logs.length,1);
  const [entry]=logs;
  assert.equal(entry.traceId,trace);
  assert.equal(entry.status,200);
  assert.equal(entry.operation,0);
  assert.equal(entry.errorStage,null);
  assert.equal(entry.agentId,'agent_fixture');
  assert.ok(result.report);
  assert.deepEqual(entry.report,result.report);
  assert.ok(entry.durationMs>=0 && Number.isFinite(Date.parse(entry.report.generatedAt)));
  assert.doesNotMatch(JSON.stringify(entry),/hidden-/);
});

test('failed provider calls log a safe category and invalid periods never read the database', async t=>{
  Object.assign(process.env,config);
  const logs:Document[]=[];
  t.mock.method(console,'info',(_:string,line:string)=>logs.push(JSON.parse(line)));
  const filters:Document[]=[];
  const storage=reportDb(filters);
  const fail=async()=>{throw Error('private-provider-message');};
  await assert.rejects(askLiveOperations('summary','retail','private-staff',storage,fail,
    {kind:'custom',from:'2024-04-02',to:'2024-04-01'}));
  assert.equal(filters.length,0);
  assert.equal(logs[0].status,400);
  await assert.rejects(askLiveOperations('private-question today','retail','private-staff',storage,fail));
  assert.equal(logs[1].status,502);
  assert.equal(logs[1].errorStage,'hosted_agent');
  assert.equal(logs[1].operation,null);
  assert.doesNotMatch(JSON.stringify(logs),/private-|hidden-key/);
});
