import { NextRequest, NextResponse } from 'next/server';
import { authenticateAuthor } from '@/lib/chatStore';
import { savePushSubscription, VAPID_PUBLIC_KEY } from '@/lib/webPush';

export async function GET() {
  return NextResponse.json({ publicKey: VAPID_PUBLIC_KEY });
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { roomId = 'default-room', authorId, password, subscription } = body;

    if (!subscription || !subscription.endpoint) {
      return NextResponse.json({ error: 'Missing subscription endpoint' }, { status: 400 });
    }

    let resolvedAuthorId: 'author-1' | 'author-2' | null =
      authorId === 'author-2' ? 'author-2' : authorId === 'author-1' ? 'author-1' : null;

    // If password is supplied, strictly resolve authorId from server authentication
    if (password && typeof password === 'string') {
      const auth = authenticateAuthor(password);
      if (!auth.valid || !auth.authorId) {
        return NextResponse.json({ error: 'Unauthorized: Invalid author password' }, { status: 401 });
      }
      resolvedAuthorId = auth.authorId;
    }

    if (!resolvedAuthorId) {
      return NextResponse.json({ error: 'Valid authorId (author-1 or author-2) is required' }, { status: 400 });
    }

    await savePushSubscription(roomId, resolvedAuthorId, subscription);
    return NextResponse.json({ success: true, authorId: resolvedAuthorId });
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : 'Unknown error';
    return NextResponse.json({ error: errorMsg }, { status: 500 });
  }
}
