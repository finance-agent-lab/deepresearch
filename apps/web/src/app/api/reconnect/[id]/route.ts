import SessionManager from '@/lib/session';

export const POST = async (
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) => {
  const { id } = await params;
  const session = SessionManager.getSession(id);
  if (!session)
    return Response.json({ message: 'Session not found' }, { status: 404 });

  const encoder = new TextEncoder();
  let disconnect: (() => void) | undefined;
  let closed = false;
  const detach = () => {
    closed = true;
    disconnect?.();
    req.signal.removeEventListener('abort', abort);
  };
  let abort: () => void;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      abort = () => {
        if (closed) return;
        detach();
        controller.close();
      };
      if (req.signal.aborted) return abort();
      req.signal.addEventListener('abort', abort, { once: true });
      disconnect = session.subscribeStream((event, data) => {
        if (closed) return;
        const message =
          event === 'data'
            ? data
            : event === 'end'
              ? { type: 'messageEnd' }
              : { type: 'error', data: data.data };
        controller.enqueue(encoder.encode(JSON.stringify(message) + '\n'));
        if (event !== 'data') abort();
      });
      // A completed session can replay its terminal event synchronously.
      if (closed) disconnect();
    },
    cancel: detach,
  });
  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'X-Vane-Session-Id': session.id,
      Connection: 'keep-alive',
      'Cache-Control': 'no-cache, no-transform',
    },
  });
};
