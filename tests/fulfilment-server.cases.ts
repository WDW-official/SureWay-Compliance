import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import type { Db, Document } from 'mongodb';
import { POST as webhook } from '../app/api/whatsapp/webhook/route';
import { GET as communications } from '../app/api/admin/communications/route';
import { assignedVendor, deliveryFor, stageFulfilment, vendorFiles, type DeliveryTask } from '../lib/fulfilment';
import { verificationReport } from '../lib/order-verification';
import { deliverJob } from '../lib/notifications';
import { nextVersion, receiveReturn, replyFilter, processStatuses } from '../lib/vendor-returns';
import { mediaBytes, parseEvents } from '../lib/whatsapp-events';
import { allServicesReleased, releasedDocuments, type OrderDocument } from '../lib/document-release';
import { customerProgress, trackingDocuments } from '../lib/customer-progress';
import { DriveClient } from '../lib/drive-client';

const vendor = { id: 'vendor', active: true, name: 'Fixture', contact: 'Test', whatsapp: '+2348000000000', email: 'fixture@example.invalid',
  revision: 2, services: ['speed-limiter'], turnaroundDays: 1 };
const input = {
  reference: 'SW-FIXTURE', status: 'paid', paidAt: new Date(), paystackTransactionId: '42', paymentMode: 'live', total: 50000,
  services: ['speed-limiter'], insurance: { kind: 'third-party' }, requests: { 'speed-limiter': 'renewal', insurance: 'renewal' },
  permitEvidenceVersion: 4, documentsBelongToVehicle: true, make: 'Toyota', colour: 'Black', plate: 'ABC123',
  phone: '08011111111', email: 'user@example.invalid', channel: 'both',
  uploads: ['vehicle-licence','previous-speed-limiter','previous-third-party','other'].map(documentType => ({ documentType, publicId: documentType })),
  documents: [], dispatch: { id: 'dispatch', automatic: true, state: 'ready', paymentMode: 'live' }
};
const order = { ...input, verification: { state: 'approved', fingerprint: verificationReport(input).fingerprint,
  assignments: [{ service: 'speed-limiter', vendorId: vendor.id, revision: 2 }, { service: 'third-party', vendorId: 'other', revision: 1 }] } };
const task: DeliveryTask = { kind: 'vendor', service: 'speed-limiter', reference: input.reference, dispatchId: 'dispatch' };
const code = 'SW-R-' + 'A'.repeat(20);
const bytes = Buffer.from('%PDF-example');
const digest = createHash('sha256').update(bytes).digest('base64');
const body = { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: {
  metadata: { phone_number_id: '123' }, messages: [{ id: 'msg', from: '2348000000000', type: 'document', context: { id: 'out' },
    document: { id: '42', mime_type: 'application/pdf', sha256: digest, caption: code } }],
  statuses: [{id: 'out', recipient_id: '2348000000000', status: 'delivered'}]
} }] }] };
const [event, status] = parseEvents(body, '123');
const now = new Date();
const file: OrderDocument = { id: 'file', publicId: 'approved.pdf', name: 'document.pdf', bytes: 12, resourceType: 'raw',
  vendor: { vendorId: vendor.id, vendorName: vendor.name, service: 'speed-limiter', version: 1, dispatchId: 'dispatch', messageKey: 'key', driveId: 'private', digest },
  review: { id: 'decision', state: 'approved', at: now, by: 'qa', note: 'Checked' },
  release: { email: input.email, phone: input.phone, channel: 'both', by: 'manager', at: now } };

test('dispatch is restricted to the approved live assignment and matching evidence', () => {
  assert.ok(assignedVendor(order, task, vendor));
  for (const change of [{ status: 'cancelled' }, { paymentMode: 'test' }, { plate: 'CHANGED' }, { paidAt: null }, { dispatch: null },
    { verification: { ...order.verification, state: 'held' } }, { correction: { state: 'requested' } }, { refund: { status: 'pending' } }]) {
    assert.equal(assignedVendor({ ...order, ...change }, task, vendor), false);
  }
  assert.equal(assignedVendor(order, task, { ...vendor, active: false }), false);
  assert.equal(assignedVendor(order, task, { ...vendor, revision: 3 }), false);
  assert.deepEqual(vendorFiles(order, 'speed-limiter').map(f => f.publicId), ['vehicle-licence','previous-speed-limiter']);
  assert.deepEqual(vendorFiles(order, 'third-party').map(f => f.publicId), ['vehicle-licence','previous-third-party']);
});

test('job staging reuses deterministic keys and keeps test orders out of the queue', async () => {
  const jobs = new Map<string,Document>();
  const db = { collection: (name: string) => ({ updateOne: async (filter: Document, update: Document) => {
    if (name === 'notification_jobs') {
      assert.equal(filter.key, update.$setOnInsert.key);
      jobs.set(filter.key,update.$setOnInsert);
    }
  } }) } as unknown as Db;
  await stageFulfilment(db, { ...order, paymentMode: 'test' });
  assert.equal(jobs.size, 0);
  for (let i=0;i<2;i++) await stageFulfilment(db, { ...order, documents: [file] });
  assert.equal(jobs.size,3);
  for (const job of jobs.values()) {
    assert.deepEqual(job.files, []);
    assert.equal(job.phone, undefined);
  }
});

test('an exact approval and verified recipient are required on every customer attempt', () => {
  const release: DeliveryTask = { reference: order.reference, kind: 'release', documentId: 'file', reviewId: 'decision' };
  const valid = { ...order, documents: [file] };
  assert.deepEqual(deliveryFor(valid, release), { to: order.email, phone: order.phone, files: [file] });
  assert.equal(deliveryFor(valid, { ...release, reviewId: 'old' }), null);
  for (const change of [{ email: 'other' }, { phone: 'other' }, { status: 'cancelled' }, { paymentMode: 'test' }]) {
    assert.equal(deliveryFor({ ...valid, ...change }, release), null);
  }
  for (const channel of ['email','whatsapp']) {
    const recipient = deliveryFor({ ...order, documents: [{ ...file, release: { ...file.release, channel } }] }, release);
    assert.equal(recipient?.to, channel === 'email' ? order.email : '');
    assert.equal(recipient?.phone, channel === 'whatsapp' ? order.phone : undefined);
  }
  assert.equal(deliveryFor({ ...order, documents: [{...file, review: undefined}] },release), null);
});

test('signed webhook rejects bad signatures, ignores unrelated numbers, and stores stable keys and reply context', async () => {
  process.env.WHATSAPP_APP_SECRET = 'fixture';
  process.env.WHATSAPP_PHONE_NUMBER_ID = '999';
  const payload = JSON.stringify(body);
  const send = (signature: string) => webhook(new Request('http://localhost', {method:'POST',body:payload,headers:{'x-hub-signature-256':signature}}));
  assert.equal((await send('wrong')).status,401);
  assert.equal((await send('sha256='+createHmac('sha256','fixture').update(payload).digest('hex'))).status,200);
  assert.deepEqual(parseEvents(body,'999'),[]);
  assert.equal(event._id, parseEvents(body,'123')[0]._id);
  assert.deepEqual(replyFilter(event), { 'task.kind': { $in:['vendor','correction','reminder'] }, recipient:'2348000000000', whatsappSent:true, messageId:'out', code });
  assert.equal(replyFilter({...event,replyTo:undefined,code:undefined}),null);
  assert.equal((await communications()).status,401);
});

test('Meta downloads enforce the media host, size, file signature and digest', async () => {
  process.env.WHATSAPP_TOKEN = 'fixture';
  process.env.WHATSAPP_PHONE_NUMBER_ID = '123';
  const fetchMedia = (overrides = {}) => async (url: RequestInfo | URL, options?: RequestInit) => {
    assert.equal(options?.redirect,'error');
    if (String(url).startsWith('https://graph.facebook.com/')) return Response.json({
      file_size: bytes.length, sha256:digest, mime_type:'application/pdf',url:'https://lookaside.fbsbx.com/fixture', ...overrides });
    assert.equal(String(url),'https://lookaside.fbsbx.com/fixture');
    return new Response(bytes);
  };
  assert.deepEqual((await mediaBytes(event,fetchMedia())).bytes,bytes);
  for (const overrides of [{url:'https://example.invalid'}, {file_size:2}, {file_size:11000000}, {sha256:'bad'}, {mime_type:'text/html'}]) {
    await assert.rejects(mediaBytes(event,fetchMedia(overrides)));
  }
});

test('duplicate returns cannot displace versions and replacements follow rejection', () => {
  assert.equal(nextVersion([file],'speed-limiter','key',digest),'duplicate');
  assert.equal(nextVersion([file],'speed-limiter','new','new-content'),'conflict');
  const rejected = {...file,release:undefined,review:{...file.review!,state:'rejected' as const}};
  assert.equal(nextVersion([rejected],'speed-limiter','new',digest),'conflict');
  assert.equal(nextVersion([rejected],'speed-limiter','new','new-content'),2);
  assert.deepEqual(releasedDocuments([rejected],order.email),[]);
  assert.equal(allServicesReleased([file],order.email,['speed-limiter','third-party']),false);
  assert.equal(customerProgress({...order,documents:[file]}).find(step=>step.label==='Documents ready')?.done,false);
  assert.equal(allServicesReleased([file,{...file, vendor:undefined, service:'third-party'}],order.email,['speed-limiter','third-party']),true);
});

test('private Drive validation rejects broad sharing and customer access', async () => {
  const drive = (permission: Document) => new DriveClient('fixture',async url => String(url).includes('permissions?') ?
    Response.json({permissions:[permission]}) : Response.json({mimeType:'application/vnd.google-apps.folder'}));
  await drive({type:'user',emailAddress:'staff@example.invalid'}).checkPrivateFolder('id',order.email);
  for (const p of [{type:'anyone'},{type:'domain'},{type:'group'},{type:'user',emailAddress:order.email}]) {
    await assert.rejects(drive(p).checkPrivateFolder('id',order.email));
  }
});

test('delivery receipts are matched to recipient and message and cannot regress a read receipt', async () => {
  let done = false;
  const db = {collection: (name:string) => name === 'whatsapp_events' ? {
    find:()=>({sort:()=>({limit:()=>({toArray:async()=>[status]})})}),updateOne:async()=>{done=true;}
  } : { updateOne:async (filter:Document) => {
    assert.equal(filter.messageId,'out'); assert.equal(filter.recipient,event.sender);
    if (filter.whatsappStatus) assert.ok(!filter.whatsappStatus.$in.includes('read'));
    return { matchedCount:1 };
  } }} as unknown as Db;
  await processStatuses(db);
  assert.equal(done,true);
});

test('simulated dispatch, private intake, QA hold and dual-channel release', async () => {
  Object.assign(process.env, {
    SUREWAY_VENDOR_DISPATCH: 'true', WHATSAPP_TOKEN:'fixture', WHATSAPP_PHONE_NUMBER_ID:'123',
    WHATSAPP_APP_SECRET:'fixture', WHATSAPP_VENDOR_TEMPLATE_NAME:'vendor', WHATSAPP_TEMPLATE_NAME:'customer',
    WHATSAPP_TEMPLATE_LANGUAGE:'en', GOOGLE_DRIVE_VENDOR_FOLDER_ID:'private', GOOGLE_DRIVE_FOLDER_ID:'shared',
    CLOUDINARY_CLOUD_NAME:'fixture', CLOUDINARY_API_KEY:'fixture', CLOUDINARY_API_SECRET:'fixture',
    RESEND_API_KEY:'fixture', EMAIL_FROM:'staff@example.invalid', APP_URL:'https://example.invalid'
  });
  const current: Document = structuredClone(order);
  const jobs = new Map<string,Document>();
  const collections = {
    notification_jobs: {
      async updateOne(filter: Document, update: Document) {
        if (!jobs.has(filter.key)) jobs.set(filter.key,update.$setOnInsert);
        Object.assign(jobs.get(filter.key)!, update.$set);
      },
      async findOneAndUpdate(filter: Document) {
        const job = jobs.get(filter.key)!;
        if (job.status !== 'pending') return null;
        job.status = 'sending';
        return structuredClone(job);
      },
      find: (filter: Document) => ({ limit: () => ({ toArray: async () => Array.from(jobs.values()).filter(job =>
        job.messageId === filter.messageId && job.recipient === filter.recipient && job.whatsappSent) }) })
    },
    orders: {
      findOne: async () => current,
      updateOne: async (_filter:Document, update:Document) => {
        Object.assign(current,update.$set);
        if (update.$push?.documents) current.documents.push(update.$push.documents);
        return { modifiedCount: 1 };
      }
    },
    vendors: { findOne: async () => vendor },
    whatsapp_events: { updateOne: async () => ({ matchedCount:1 }) }
  } as unknown as Db;
  const storage = { collection: (name: string) => (collections as unknown as Document)[name] } as unknown as Db;
  const sent: Document[] = [];
  const provider: typeof fetch = async (_url, init) => {
    sent.push(JSON.parse(String(init?.body)));
    return Response.json({ messages:[{id:'out'}] });
  };
  await stageFulfilment(storage,current);
  const job = Array.from(jobs.values()).find(job => job.task.service === 'speed-limiter')!;
  await deliverJob(storage,job.key,provider);
  assert.equal(sent[0].to,'2348000000000');
  assert.equal(sent[0].template.name,'vendor');
  assert.match(JSON.stringify(sent[0]),/previous-speed-limiter/);
  assert.doesNotMatch(JSON.stringify(sent[0]),/previous-third-party|user@example/);
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIW2NkYGD4DwABBAEAHnOcQAAAAABJRU5ErkJggg==','base64');
  const folders: string[] = [];
  const providers = {
    media: async () => ({ bytes: png, mime:'image/png', ext:'png', digest:'fixture' }),
    drive: async () => ({
      checkPrivateFolder: async (folder: string) => { folders.push(folder); },
      save: async (_parent: string, _key: string, name: string) => name
    }),
    store: async (file: File) => ({ publicId:'fixture.png', name:file.name, resourceType:'raw',bytes:file.size })
  };
  const incoming = { ...event, code:job.code };
  assert.match(String(await receiveReturn(storage,{ ...incoming, sender:'2348111111111' },providers)),/No unique/);
  assert.equal(await receiveReturn(storage,incoming,providers),undefined);
  await receiveReturn(storage,incoming,providers);
  assert.deepEqual(folders,['private',order.reference,'Vendor Returns']);
  assert.equal(current.documents.length,1);
  const document = current.documents[0];
  assert.equal(document.vendor.version,1);
  assert.equal(releasedDocuments(current.documents,input.email).length,0);
  document.review=file.review;
  assert.equal(releasedDocuments(current.documents,input.email).length,0);
  document.release=file.release;
  await stageFulfilment(storage,current);
  const delivery = Array.from(jobs.values()).find(job => job.task.kind === 'release')!;
  await deliverJob(storage,delivery.key,provider);
  await deliverJob(storage,delivery.key,provider);
  assert.equal(sent.length,3);
  assert.deepEqual(sent[1].to,[input.email]);
  assert.equal(sent[2].to,'2348011111111');
  assert.equal(sent[2].template.name,'customer');
  assert.match(sent[1].text,/fixture.png/);
  assert.equal(delivery.status,'sent');
});

test('tracking withholds superseded versions and orders on hold', () => {
  const released = { ...order, documents: [file] };
  assert.deepEqual(trackingDocuments(released), [file]);
  for (const change of [{status:'cancelled'}, {verification:{state:'held'}}, {correction:{state:'requested'}},
    {refund:{status:'pending'}}, {paidAt:null}, {documents:[{...file,renewal:{state:'superseded'}}]}]) {
    assert.deepEqual(trackingDocuments({...released,...change}), []);
  }
});
