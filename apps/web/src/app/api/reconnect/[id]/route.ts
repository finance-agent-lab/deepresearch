import SessionManager from '@/lib/session';

export const POST = async (
  req: Request,
  { params }: { params: Promise<{ id: string }> },
) => {
  const { id } = await params;
  const session = SessionManager.getSession(id);
  if (!session)
    return Response.json({ message: 'Session not found' }, { status: 404 });

  return session.chatResponse(req.signal, req.headers);
};
