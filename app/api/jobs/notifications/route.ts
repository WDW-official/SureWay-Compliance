import { processSupport } from '@/lib/agent-replies';
import { monitorVendors } from '@/lib/agent-followup';
import { NextResponse } from 'next/server';
import { processFulfilment } from '@/lib/fulfilment';
import { processReturns, processStatuses } from '@/lib/vendor-returns';
import { db, equal, failure } from '@/lib/server';
import { retryNotifications } from '@/lib/notifications';
import { processSubmissions } from '@/lib/submissions';
export const maxDuration = 300;
export async function POST(request: Request) {
  if (!process.env.CRON_SECRET || !equal(request.headers.get('authorization') || '', `Bearer ${process.env.CRON_SECRET}`)) return new NextResponse(null, {
    status: 401
  });
  try {
    const database = await db();
    const results = await Promise.allSettled([
      processSubmissions(), processReturns(database), processStatuses(database), processFulfilment(database), monitorVendors(database), processSupport(database)
    ]);
    // A storage or webhook failure must not stop unrelated outgoing deliveries.
    const notifications = await retryNotifications();
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    const [submissions, returns, statuses, fulfilment, reminders, support] = results.map(result => result.status === 'fulfilled' ? result.value : null);
    return NextResponse.json({ ...notifications, submissions, returns, statuses, fulfilment, reminders, support });
  } catch (e) {
    return failure(e);
  }
}
