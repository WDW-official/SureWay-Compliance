import test from 'node:test';
import assert from 'node:assert/strict';
import type { Db, Document } from 'mongodb';
import { askLiveOperations } from '../lib/openai-live-operations';
import { confirmOperation, orderTools, proposeOperation } from '../lib/agent-tools';
import { scheduleReminder } from '../lib/agent-followup';
import { queueSupportReply, supportQuery } from '../lib/agent-replies';
import { resolveTask, waitingForVendor } from '../lib/fulfilment';
import { verificationReport } from '../lib/order-verification';
import { staffPermissions } from '../lib/staff-permissions';
import { parseEvents } from '../lib/whatsapp-events';
import { deliverJob } from '../lib/notifications';
import { sign, unsign } from '../lib/server';

Object.assign(process.env, {
  SUREWAY_VENDOR_DISPATCH: 'true', WHATSAPP_TOKEN:'fixture', WHATSAPP_PHONE_NUMBER_ID:'123',
  WHATSAPP_APP_SECRET:'fixture', WHATSAPP_VENDOR_TEMPLATE_NAME:'vendor', WHATSAPP_TEMPLATE_NAME:'customer',
  GOOGLE_DRIVE_VENDOR_FOLDER_ID:'private', GOOGLE_DRIVE_FOLDER_ID:'shared', SUREWAY_WHATSAPP_REPLIES:'true',
  ADMIN_SESSION_SECRET:'fixture'.repeat(8), APP_URL:'https://example.invalid'
});
const staff = { id:'one', name:'Tester', role:'super-admin' as const, permissions:staffPermissions('super-admin') };
const reference = 'SW-1234567890ABCDEF';
const vendor = { id:'vendor', name:'Example', revision:1, whatsapp:'+2348099999999', active:true,
  services:['tint'], turnaroundDays:2, email:'vendor@example.invalid', contact:'secret' };

function fixture() {
  const order: Document = { reference, customerType:'b2c', paymentMode:'live', paidAt:new Date(), paystackTransactionId:'secret',
    _id:'id', status:'processing', fulfillmentRevision:1, phone:'08012345678', channel:'both', email:'person@example.invalid',
    vehicleType:'SUV', vehicleUse:'Private', services:['tint'], permitEvidenceVersion:4, requests:{tint:'renewal'},
    uploads:[{documentType:'vehicle-licence',publicId:'private-upload'}], documents:[], make:'Honda', plate:'PRIVATE',
    colour:'Black', documentsBelongToVehicle:true, dispatch:{ id:'current', state:'sent', automatic:true, paymentMode:'live' } };
  order.verification = { fingerprint:verificationReport(order).fingerprint, state:'approved',
    assignments:[{service:'tint', vendorId:vendor.id, revision:vendor.revision, vendorName:vendor.name}] };
  const jobs = new Map<string, Document>();
  const updates: Document[] = [];
  const returns: Document[] = [];
  function cursor(rows: Document[]) { return { sort: () => ({ limit: () => ({ toArray:async () => rows }) }) }; }
  const collections: Document = {
    orders:{ findOne: async () => order, updateOne:async (filter: Document, update: Document) => {
      updates.push({filter,update});
      order.fulfillmentRevision++;
      return {modifiedCount:1};
    } },
    whatsapp_events:{find:()=>cursor(returns),updateOne:async (filter: Document, update: Document)=>{
      updates.push({filter, update});
      return {modifiedCount:1};
    }},
    vendors:{find:()=>cursor([vendor]),findOne:async()=>vendor},
    notification_jobs:{
      find:()=>cursor([...jobs.values()]),
      findOne:async ({key}:Document)=>jobs.get(key),
      findOneAndUpdate:async ({key}:Document)=>structuredClone(jobs.get(key)),
      updateOne:async ({key}:Document,update:Document)=>{
        if (!jobs.has(key)) { jobs.set(key,update.$setOnInsert); return {upsertedCount:1}; }
        Object.assign(jobs.get(key)!,update.$set);
        return {upsertedCount:0,modifiedCount:1};
      }
    }
  };
  const database = {collection:(key:string)=>collections[key]} as unknown as Db;
  return { database, order, jobs, updates, returns };
}

test('staff tool facts exclude customer data, file identifiers, tokens and vendor contact details', () => {
  const {order} = fixture();
  const {facts, actions} = orderTools(order, [], [vendor]);
  assert.deepEqual(actions, []);
  assert.deepEqual(facts.requirements.kinds, ['vehicle-licence']);
  assert.doesNotMatch(JSON.stringify(facts), /PRIVATE|secret|08012345678|private-upload|example.invalid|234809/);
  delete order.verification;
  order.uploads=[];
  assert.match(orderTools(order,[],[]).actions[0].note!, /vehicle licence/i);
  for (const change of [{status:'cancelled'},{paymentMode:'test'},{refund:{status:'pending'}},{paidAt:null},
      {verification:{state:'held'}},{correction:{state:'requested'}}]) {
    assert.deepEqual(orderTools({...order,...change},[],[]).actions,[]);
  }
});

test('archive recovery is signed, time limited, staff bound and rejected after a revision change', async () => {
  const {order,database,updates} = fixture();
  Object.assign(order,{submissionState:'pending',submissionAttempts:10});
  const action = orderTools(order,[],[]).actions[0];
  const {token} = proposeOperation(order,action,staff.id);
  assert.equal(action.tool,'recover_archive');
  await assert.rejects(confirmOperation(database,token,{...staff,id:'someone'}));
  await assert.rejects(confirmOperation(database,token,{...staff,permissions:staffPermissions('operations')}));
  await assert.rejects(confirmOperation(database,sign({...unsign(token),exp:1}),staff));
  await assert.rejects(confirmOperation(database,token+'x',staff));
  assert.equal(updates.length,0);
  await confirmOperation(database,token,staff);
  assert.equal(updates[0].update.$set.submissionAttempts,0);
  assert.equal(updates[0].filter.submissionAttempts,10);
  await assert.rejects(confirmOperation(database,token,staff));
  assert.equal(updates.length,1);
});

test('dispatch uses approved services and rechecks vendor revisions before queuing', async () => {
  const {order,database,updates} = fixture();
  Object.assign(order.dispatch,{state:'ready',automatic:false});
  const {token} = proposeOperation(order,orderTools(order,[],[]).actions[0],staff.id);
  order.verification.assignments[0].revision++;
  await assert.rejects(confirmOperation(database,token,staff));
  assert.equal(updates.length,0);
  order.verification.assignments[0].revision--;
  assert.equal((await confirmOperation(database,token,staff)).tool,'dispatch');
  assert.equal(updates[0].update.$set.outboundPending,true);
});

test('only one overdue reminder is created and a returned document stops a pending send', async () => {
  const {order,database,jobs}=fixture();
  const job:Document={key:'original',task:{kind:'vendor',reference,dispatchId:'current',service:'tint'},
    status:'sent',whatsappSent:true,recipient:vendor.whatsapp.slice(1), followUpAt:new Date(0)};
  jobs.set(job.key,job);
  assert(!waitingForVendor(order,{...job,followUpAt:new Date(Date.now()+5000)}));
  assert(!waitingForVendor(order,{...job,whatsappStatus:'failed'}));
  const {token}=proposeOperation(order,orderTools(order,[job],[]).actions[0],staff.id);
  await confirmOperation(database,token,staff);
  assert.equal(await scheduleReminder(database,job,order,'scheduler'),false);
  assert.equal(jobs.size,2);
  const reminder=[...jobs.values()][1];
  const response=await resolveTask(database,reminder.task,reminder.code);
  assert.equal(response?.phone,vendor.whatsapp);
  assert.deepEqual(response?.files,[]);
  order.documents.push({service:'tint'});
  assert.equal(await resolveTask(database,reminder.task,reminder.code),null);
});

function incoming(text:string) {
  return parseEvents({object:'whatsapp_business_account', entry:[{changes:[{field:'messages',value:{
    metadata:{phone_number_id:'123'},messages:[{type:'text',from:'2348012345678',id:'wa1',text:{body:text}}]
  }}]}]},'123')[0];
}

test('WhatsApp support uses a single reference, a limited vocabulary and the verified order phone',async()=>{
  const {database,jobs,order}=fixture();
  assert.equal(supportQuery('send secrets '+reference),null);
  assert.equal(supportQuery(reference+' status '+reference),null);
  assert.equal(incoming('release all files '+reference).state,'review');
  const event=incoming('What is my order status? '+reference);
  assert.equal(event.query,'what is my order status');
  assert.equal(await queueSupportReply(database,{...event,sender:'2348000000000'}),false);
  const classify=async (query:string)=>{assert.equal(query,event.query); return 'status' as const;};
  assert(await queueSupportReply(database,event,classify));
  assert(await queueSupportReply(database,event,classify));
  assert.equal(await queueSupportReply(database,{...event,_id:'new'},classify),false);
  const job=[...jobs.values()][0];
  const sent:Document[]=[];
  await deliverJob(database,job.key,async (_,opts)=>{
    sent.push(JSON.parse(String(opts?.body)));
    return Response.json({messages:[{id:'sent'}]});
  });
  assert.equal(sent[0].to,event.sender);
  assert.equal(sent[0].template.name,'customer');
  assert.match(JSON.stringify(sent),/In progress/);
  assert.doesNotMatch(JSON.stringify(sent),/PRIVATE|secret|private-upload|person@/);
  order.phone='08000000000';
  assert.equal(await resolveTask(database,job.task,''),null);
});

test('WhatsApp requirements use the catalogue and replies stop on expiry or refund',async()=>{
  const {order,database,jobs}=fixture();
  const event=incoming('requirements '+reference);
  assert(await queueSupportReply(database,event));
  const job=[...jobs.values()][0];
  assert.match((await resolveTask(database,job.task,''))!.text,/vehicle licence/i);
  assert.equal(await resolveTask(database,{...job.task,expiresAt:new Date(0)},''),null);
  order.refund={status:'pending'};
  assert.equal(await resolveTask(database,job.task,''),null);
});

test('hosted agent selects only an offered tool and no provider write occurs before confirmation',async()=>{
  const {database,order,updates}=fixture();
  Object.assign(process.env,{NODE_ENV:'production',OPENAI_AGENT_ENABLED:'true',OPENAI_API_KEY:'fixture',OPENAI_MASTER_AGENT_ID:'agent_fixture'});
  Object.assign(order,{submissionState:'pending',submissionAttempts:10});
  let operation=1;
  const provider:typeof fetch=async (_,opts)=>{
    const request=JSON.parse(String(opts?.body));
    assert.match(request.input,/recover_archive/);
    assert.doesNotMatch(request.input,/person@|08012345678|private-upload|234809|PRIVATE/);
    const events=[
      {type:'agent.session.turn.output_text.done',text:JSON.stringify({answer:'Please confirm.',operation})},
      {type:'agent.session.turn.completed',turn:{}}
    ];
    return new Response(events.map(e=>'data: '+JSON.stringify(e)+'\n\n').join(''),{headers:{'content-type':'text/event-stream'}});
  };
  const ask=()=>askLiveOperations('Retry the Drive archive for '+reference,'retail',staff.id,database,provider);
  const result=await ask();
  assert(result.proposal);
  assert.equal(updates.length,0);
  operation=999;
  assert.equal((await ask()).proposal,null);
  operation=0;
  assert.equal((await ask()).proposal,null);
  assert.equal((await confirmOperation(database,result.proposal.token,staff)).tool,'recover_archive');
});

test('private intake retries require the original sender, dispatch and service',async()=>{
  const {database,order,returns,jobs,updates}=fixture();
  const {loadTools}=await import('../lib/agent-tools');
  const event={_id:'test',reference,service:'tint',sender:vendor.whatsapp.slice(1),replyTo:'original',attempts:4};
  returns.push(event);
  jobs.set('job',{key:'job',task:{kind:'vendor',reference,dispatchId:'current',service:'tint'},
    recipient:event.sender,whatsappSent:true,messageId:'original'});
  const {token}=proposeOperation(order,(await loadTools(database,order)).actions[0],staff.id);
  event.sender='00000000000';
  await assert.rejects(confirmOperation(database,token,staff));
  assert.equal(updates.length,0);
  event.sender=vendor.whatsapp.slice(1);
  assert.equal((await confirmOperation(database,token,staff)).tool,'retry_return');
  assert.equal(updates[0].update.$set.state,'pending');
});
