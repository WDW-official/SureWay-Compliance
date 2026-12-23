import { createRequire } from 'node:module';
import test from 'node:test';
import assert from 'node:assert/strict';
import { MongoClient, type Document } from 'mongodb';
import { POST as apply } from '../app/api/orders/route';
import { POST as track } from '../app/api/orders/track/route';
import { reviewScreenScope } from '../lib/refund-authority';
import { sign, db } from '../lib/server';
import { uploadToken } from '../lib/files';
import { calculatePricing } from '../lib/catalog';
import { verificationReport } from '../lib/order-verification';
import { correctionScope } from '../lib/vendor-correction';
import { stageFulfilment, resolveTask, type DeliveryTask } from '../lib/fulfilment';
import { staffPermissions } from '../lib/staff-permissions';
import { whatsappChannels } from '../lib/whatsapp-channels';

const origin = 'https://example.invalid';
const post = (data: object) => new Request(origin, {method:'POST', headers:{origin}, body: JSON.stringify(data)});

test('isolated B2C application, tracking, management approval, vendor correction, replacement QA and simulated release', async t => {
  Object.assign(process.env, {
    APP_URL:origin, MONGODB_URI:'mongodb://127.0.0.1:1/fixture', ADMIN_SESSION_SECRET:'fixture'.repeat(6),
    PAYSTACK_SECRET_KEY:'sk_test_fixture', SUREWAY_VICTORIA_STAFF_ID:'approver', SUREWAY_VENDOR_DISPATCH:'true',
    WHATSAPP_TOKEN:'fixture', WHATSAPP_PHONE_NUMBER_ID:'123', WHATSAPP_APP_SECRET:'fixture',
    WHATSAPP_VENDOR_TEMPLATE_NAME:'vendor', GOOGLE_DRIVE_VENDOR_FOLDER_ID:'private', GOOGLE_DRIVE_FOLDER_ID:'other',
    CLOUDINARY_CLOUD_NAME:'fixture', CLOUDINARY_API_KEY:'fixture', CLOUDINARY_API_SECRET:'fixture'
  });
  const errors: Document[] = [];
  t.mock.method(console, 'warn', (event: string, data: Document) => {
    assert.equal(event, 'staff_operation_error');
    errors.push(data);
  });
  t.mock.method(globalThis,'fetch',async()=>{throw Error('No external requests allowed');});
  let role = 'qa', id = 'reviewer';
  t.mock.method(createRequire(import.meta.url)('next/headers'),'cookies',async()=>({get:()=>({value:sign({
    sub:id, role:'staff', sessionVersion:1, exp:Date.now()+60000
  })})}));
  const {POST:verify} = await import('../app/api/admin/orders/verification/route');
  const {POST:review} = await import('../app/api/admin/orders/documents/route');
  const {POST:refund} = await import('../app/api/admin/orders/refund/route');
  const service = 'vehicle-licence';
  const vendor = {id:'a'.repeat(48), name:'Fixture', services:[service], active:true, revision:1, whatsapp:'+2348000000000'};
  const order: Document = {};
  const tasks: DeliveryTask[] = [];
  const storage = {collection:(name:string)=>({
    createIndex:async()=>'', findOneAndUpdate:async()=>({count:1}),
    insertOne:async(data:Document)=>Object.assign(order, structuredClone(data), {_id:'fixture'}),
    findOne:async(q:Document)=> {
      if(name==='staff') return {_id:id, name:'Victoria', role};
      if(name==='vendors') return vendor;
      return q.reference===order.reference && (!q.email || q.email===order.email) ? structuredClone(order) : null;
    },
    find:()=>({toArray:async()=>[vendor]}),
    updateOne:async(q:Document, change:Document)=>{
      if(name==='notification_jobs') tasks.push(change.$setOnInsert.task);
      else {
        assert.equal(q.fulfillmentRevision,order.fulfillmentRevision ?? null);
        if (change.$set?.['exceptionReview.approval']) order.exceptionReview.approval=change.$set['exceptionReview.approval'];
        else Object.assign(order, change.$set);
        for(const key in change.$unset) delete order[key];
        for(const key in change.$inc) order[key]=(order[key]??0)+change.$inc[key];
        for(const key in change.$push) (order[key]??=[]).push(change.$push[key]);
      }
      return {matchedCount:1,modifiedCount:1};
    }
  })};
  t.mock.method(MongoClient.prototype,'connect',async()=>({db:()=>storage}));
  const token = uploadToken({publicId:'fixture', name:'licence.jpg', bytes:100, resourceType:'raw'});
  const application = {colour:'Blue', documentsBelongToVehicle:true, uploads:[{token,documentType:service}],
    name:'Test Customer', email:'test@example.invalid', phone:'+2348012345678', services:[service],
    vehicleType:'Car', make:'Toyota Corolla', plate:'AAA 123 AB', delivery:'collection', channel:'email',
    consent:true, quotedTotalKobo:Math.round(calculatePricing([service],'collection').total*100)};
  const created = await apply(post(application));
  assert.equal(created.status,201);
  const {reference} = await created.json();
  const lookup = {reference, email:application.email};
  assert.equal((await track(post({...lookup,email:'other@example.invalid'}))).status,404);
  assert.equal((await (await track(post(lookup))).json()).status,'payment_pending');
  // Synthetic live-shaped record exercises outbound eligibility in memory only.
  Object.assign(order,{status:'paid',paidAt:new Date(),paystackTransactionId:'fixture',paymentMode:'live'});
  const report = verificationReport(order);
  assert.equal(report.outcome,'Manual review required');
  const approval = {reference,action:'approve',revision:0,fingerprint:report.fingerprint,confirmed:true,
    checked:report.checks,note:'Manual inspection completed',assignments:[{service,vendorId:vendor.id,revision:1}]};
  assert.equal((await verify(post(approval))).status,403);
  role='management'; id='manager';
  assert.equal((await verify(post(approval))).status,200);
  const database = await db();
  await stageFulfilment(database,order);
  assert.equal(tasks[0].kind,'vendor');
  const returned = (version:number)=>({id:'file'+version, name:'return.pdf', publicId:'test'+version, resourceType:'raw',
    vendor:{version, service, vendorId:vendor.id, dispatchId:order.dispatch.id,digest:'bytes'+version}});
  order.documents=[returned(1)];
  role='qa'; id='reviewer';
  const target={reference,documentId:'file1'};
  assert.equal((await review(post({...target,action:'reject',note:'Replace illegible page'}))).status,200);
  await stageFulfilment(database,order);
  assert.equal(tasks.some(t=>t.kind==='correction'),false);
  const scope = correctionScope(order,order.documents[0]);
  const send = {...target,action:'approve-correction',confirmed:true,scope};
  role='management'; id='manager';
  assert.equal((await review(post(send))).status,403);
  id='approver';
  assert.equal((await review(post({...send,scope:'0'.repeat(64)}))).status,409);
  delete process.env.SUREWAY_VICTORIA_STAFF_ID;
  assert.equal((await review(post(send))).status,403);
  process.env.SUREWAY_VICTORIA_STAFF_ID='approver';
  assert.equal((await review(post(send))).status,200);
  await stageFulfilment(database,order);
  const task = tasks.find(t=>t.kind==='correction')!;
  assert.ok(await resolveTask(database,task,'fixture'));
  order.documents[0].review.note='Changed';
  assert.equal(await resolveTask(database,task,'fixture'),null);
  order.documents[0].review.note='Replace illegible page';
  order.documents.push(returned(2));
  assert.equal(await resolveTask(database,task,'fixture'),null);
  const release={...lookup,documentId:'file2', action:'release',recipientConfirmed:true,reviewId:'stale'};
  assert.equal((await review(post(release))).status,409);
  role='qa'; id='reviewer';
  assert.equal((await review(post({reference,documentId:'file2',action:'approve',note:'Checked',vehicleConfirmed:true}))).status,200);
  assert.equal((await review(post(release))).status,403);
  assert.deepEqual((await (await track(post(lookup))).json()).documents,[]);
  role='management'; id='manager';
  assert.equal((await review(post(release))).status,409);
  release.reviewId=order.documents[1].review.id;
  assert.equal((await review(post(release))).status,200);
  assert.equal((await (await track(post(lookup))).json()).documents.length,1);
  assert.deepEqual(order.documentAudit.map((e:Document)=>e.action),['reject','approve-correction','approve','release']);
  assert.doesNotMatch(JSON.stringify(order.documentAudit),/example.invalid|illegible/);
  assert.ok(!staffPermissions('qa').includes('refunds'));
  assert.ok(!staffPermissions('finance').includes('documents:release'));

  // No payment provider or refund execution. Only exercise review, approval and refusal paths.
  order.paymentMode='test';
  const record = {reference, action:'review', scope:reviewScreenScope(order), confirmed:true};
  assert.equal((await refund(post(record))).status,403);
  id='approver';
  assert.equal((await refund(post(record))).status,200);
  const approve = {reference, action:'approve', reviewId:order.exceptionReview.id, amountKobo:100, reason:'Synthetic exception'};
  assert.equal((await refund(post(approve))).status,409);
  id='manager';
  assert.equal((await refund(post(approve))).status,200);
  id='approver';
  assert.equal((await refund(post(record))).status,409);
  id='manager';
  const submit = {reference, action:'refund', approvalId:order.exceptionReview.approval.id, confirmed:true};
  role='super-admin';
  assert.equal((await refund(post(submit))).status,409);
  role='finance'; id='finance';
  assert.equal((await refund(post({...submit,amountKobo:200}))).status,400);
  order.fulfillmentRevision++;
  assert.equal((await refund(post(submit))).status,409);
  assert.equal(order.refund,undefined);
  assert.ok(errors.some(e=>e.status===403 && e.area==='refund'));
  for (const e of errors) assert.deepEqual(Object.keys(e).sort(),['area','at','status']);
  assert.deepEqual(order.financeAudit.map((e:Document)=>e.action),['review','approve']);
});

test('voice and messaging require separate IDs and never expose credentials in channel status',()=>{
  Object.assign(process.env,{WHATSAPP_PHONE_NUMBER_ID:'123',WHATSAPP_VOICE_PHONE_NUMBER_ID:'123',ELEVENLABS_AGENT_ID:'private'});
  assert.equal(whatsappChannels().messagingId,undefined);
  assert.equal(whatsappChannels().status.conflict,true);
  process.env.WHATSAPP_VOICE_PHONE_NUMBER_ID='456';
  assert.equal(whatsappChannels().messagingId,'123');
  assert.equal(whatsappChannels().status.voicePrepared,true);
  assert.doesNotMatch(JSON.stringify(whatsappChannels().status),/123|456|private/);
});
