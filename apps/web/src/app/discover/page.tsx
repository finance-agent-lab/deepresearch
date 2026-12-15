'use client';

import Loader from '@/components/ui/Loader';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import SmallNewsCard from '@/components/Discover/SmallNewsCard';
import MajorNewsCard from '@/components/Discover/MajorNewsCard';

export interface Discover {
  title: string;
  content: string;
  url: string;
  thumbnail: string;
}

const topics: { key: string; display: string }[] = [
  {
    display: '科技',
    key: 'tech',
  },
  {
    display: '财经',
    key: 'finance',
  },
  {
    display: '文化艺术',
    key: 'art',
  },
  {
    display: '体育',
    key: 'sports',
  },
  {
    display: '娱乐',
    key: 'entertainment',
  },
];

const fetchArticles = async (
  topic: string,
  signal: AbortSignal,
): Promise<Discover[]> => {
  const res = await fetch(`/api/discover?topic=${topic}`, {
    signal,
    headers: { 'Content-Type': 'application/json' },
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message);
  return data.blogs.filter((blog: Discover) => blog.thumbnail);
};

const Page = () => {
  const [discover, setDiscover] = useState<Discover[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [activeTopic, setActiveTopic] = useState<string>(topics[0].key);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    fetchArticles(activeTopic, signal)
      .then((articles) => {
        if (!signal.aborted) setDiscover(articles);
      })
      .catch((err) => {
        if (signal.aborted) return;
        console.error('Error fetching data:', err.message);
        toast.error('无法加载资讯，请稍后重试。');
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [activeTopic]);

  return (
    <>
      <div>
        <nav
          aria-label="资讯分类"
          className="flex gap-1 overflow-x-auto border-b border-light-200 pb-4 pt-6 dark:border-dark-200"
        >
          {topics.map((t) => (
            <button
              key={t.key}
              aria-pressed={activeTopic === t.key}
              className={cn(
                'shrink-0 rounded-full px-4 py-2 text-sm transition-colors',
                activeTopic === t.key
                  ? 'bg-neutral-900 text-white dark:bg-white dark:text-neutral-900'
                  : 'hover:bg-light-secondary dark:hover:bg-dark-secondary',
              )}
              onClick={() => {
                if (t.key === activeTopic) return;
                setLoading(true);
                setDiscover(null);
                setActiveTopic(t.key);
              }}
            >
              {t.display}
            </button>
          ))}
        </nav>
        {loading ? (
          <div className="flex min-h-[55dvh] items-center justify-center">
            <Loader />
          </div>
        ) : !discover?.length ? (
          <p className="py-20 text-center text-sm text-neutral-500 dark:text-neutral-400">
            暂时没有可用资讯
          </p>
        ) : (
          <div className="flex flex-col gap-4 pb-28 pt-5 lg:pb-8 w-full">
            <div className="block lg:hidden">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {discover?.map((item, i) => (
                  <SmallNewsCard key={`mobile-${i}`} item={item} />
                ))}
              </div>
            </div>

            <div className="hidden lg:block">
              {discover &&
                discover.length > 0 &&
                (() => {
                  const sections = [];
                  let index = 0;

                  while (index < discover.length) {
                    if (sections.length > 0) {
                      sections.push(
                        <hr
                          key={`sep-${index}`}
                          className="border-t border-light-200/20 dark:border-dark-200/20 my-3 w-full"
                        />,
                      );
                    }

                    if (index < discover.length) {
                      sections.push(
                        <MajorNewsCard
                          key={`major-${index}`}
                          item={discover[index]}
                          isLeft={false}
                        />,
                      );
                      index++;
                    }

                    if (index < discover.length) {
                      sections.push(
                        <hr
                          key={`sep-${index}-after`}
                          className="border-t border-light-200/20 dark:border-dark-200/20 my-3 w-full"
                        />,
                      );
                    }

                    if (index < discover.length) {
                      const smallCards = discover.slice(index, index + 3);
                      sections.push(
                        <div
                          key={`small-group-${index}`}
                          className="grid lg:grid-cols-3 sm:grid-cols-2 grid-cols-1 gap-4"
                        >
                          {smallCards.map((item, i) => (
                            <SmallNewsCard
                              key={`small-${index + i}`}
                              item={item}
                            />
                          ))}
                        </div>,
                      );
                      index += 3;
                    }

                    if (index < discover.length) {
                      sections.push(
                        <hr
                          key={`sep-${index}-after-small`}
                          className="border-t border-light-200/20 dark:border-dark-200/20 my-3 w-full"
                        />,
                      );
                    }

                    if (index < discover.length - 1) {
                      const twoMajorCards = discover.slice(index, index + 2);
                      twoMajorCards.forEach((item, i) => {
                        sections.push(
                          <MajorNewsCard
                            key={`double-${index + i}`}
                            item={item}
                            isLeft={i === 0}
                          />,
                        );
                        if (i === 0) {
                          sections.push(
                            <hr
                              key={`sep-double-${index + i}`}
                              className="border-t border-light-200/20 dark:border-dark-200/20 my-3 w-full"
                            />,
                          );
                        }
                      });
                      index += 2;
                    } else if (index < discover.length) {
                      sections.push(
                        <MajorNewsCard
                          key={`final-major-${index}`}
                          item={discover[index]}
                          isLeft={true}
                        />,
                      );
                      index++;
                    }

                    if (index < discover.length) {
                      sections.push(
                        <hr
                          key={`sep-${index}-after-major`}
                          className="border-t border-light-200/20 dark:border-dark-200/20 my-3 w-full"
                        />,
                      );
                    }

                    if (index < discover.length) {
                      const smallCards = discover.slice(index, index + 3);
                      sections.push(
                        <div
                          key={`small-group-2-${index}`}
                          className="grid lg:grid-cols-3 sm:grid-cols-2 grid-cols-1 gap-4"
                        >
                          {smallCards.map((item, i) => (
                            <SmallNewsCard
                              key={`small-2-${index + i}`}
                              item={item}
                            />
                          ))}
                        </div>,
                      );
                      index += 3;
                    }
                  }

                  return sections;
                })()}
            </div>
          </div>
        )}
      </div>
    </>
  );
};

export default Page;
