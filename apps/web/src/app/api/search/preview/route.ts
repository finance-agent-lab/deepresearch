import { searchSearxng } from '@/lib/searxng';

export async function POST(req: Request) {
  const body = await req.json().catch(() => null);
  const query = typeof body?.query === 'string' ? body.query.trim() : '';
  if (!query || query.length > 200)
    return Response.json(
      { message: '请输入 1 至 200 字的关键词。' },
      { status: 400 },
    );
  try {
    const { results } = await searchSearxng(query);
    const seen = new Set<string>();
    const sources = results
      .flatMap(({ title, url }) => {
        if (
          !title ||
          !URL.canParse(url) ||
          !/^https?:\/\//i.test(url) ||
          seen.has(url)
        )
          return [];
        seen.add(url);
        return [
          { title, url, domain: new URL(url).hostname.replace(/^www\./, '') },
        ];
      })
      .slice(0, 30);
    return Response.json({ sources });
  } catch {
    return Response.json(
      { message: '未能连接 SearXNG，请检查服务地址及 JSON 搜索设置。' },
      { status: 502 },
    );
  }
}
