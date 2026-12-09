import assert from 'node:assert/strict';
import test from 'node:test';
import { GET } from '../app/api/admin/orders/document-file/route';
import { staffPermissions, staffRoles } from '../lib/staff-permissions';

test('only super admins receive the staff document download permission', () => {
  assert.deepEqual(staffRoles.filter(role => staffPermissions(role).includes('documents:download')), ['super-admin']);
  assert.ok(staffPermissions('qa').includes('orders:read'));
});

test('staff preview and original download require a signed-in session', async () => {
  for (const action of ['preview', 'download']) {
    const request = new Request(`http://localhost/api/admin/orders/document-file?reference=fixture&kind=upload&id=fixture&action=${action}`);
    const response = await GET(request);
    assert.equal(response.status, 401);
    assert.match(response.headers.get('cache-control') ?? '', /no-store/);
    assert.equal(response.headers.get('location'), null);
  }
});
