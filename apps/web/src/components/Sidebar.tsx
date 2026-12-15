'use client';

import {
  Dialog,
  DialogBackdrop,
  DialogPanel,
  DialogTitle,
} from '@headlessui/react';
import {
  Compass,
  LibraryBig,
  Menu,
  PanelLeft,
  Search,
  Settings,
  SquarePen,
  X,
} from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useChat } from '@/lib/hooks/useChat';
import { cn } from '@/lib/utils';
import Navbar, { NewConversation } from './Navbar';
import SettingsDialogue from './Settings/SettingsDialogue';
import ThemeToggle from './theme/ThemeToggle';

import { ChatListContext, useChatList, type Chat } from '@/lib/hooks/chatList';

const navItem =
  'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm transition-colors hover:bg-black/5 dark:hover:bg-white/[.07]';
const active = 'bg-black/[.065] font-medium dark:bg-white/10';
const links = [
  { icon: Compass, href: '/discover', label: '发现' },
  { icon: LibraryBig, href: '/library', label: '对话库' },
];

function ConversationSearch({ close }: { close: () => void }) {
  const { chats, failed, loading } = useChatList();
  const [query, setQuery] = useState('');
  const router = useRouter();
  const filtered = chats.filter((chat) =>
    chat.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <Dialog open onClose={close} className="relative z-50">
      <DialogBackdrop className="fixed inset-0 bg-black/25 backdrop-blur-sm" />
      <div className="fixed inset-0 flex items-start justify-center px-4 pt-[12dvh]">
        <DialogPanel className="w-full max-w-xl overflow-hidden rounded-2xl border border-light-200 bg-light-primary shadow-2xl dark:border-dark-200 dark:bg-dark-secondary">
          <DialogTitle className="sr-only">搜索对话</DialogTitle>
          <div className="flex items-center gap-3 border-b border-light-200 px-4 py-3 dark:border-dark-200">
            <Search className="shrink-0 text-neutral-500" size={18} />
            <input
              data-autofocus
              aria-label="搜索对话标题"
              placeholder="搜索对话标题…"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (
                  filtered[0] &&
                  event.key === 'Enter' &&
                  !event.nativeEvent.isComposing &&
                  event.nativeEvent.keyCode !== 229
                ) {
                  router.push('/c/' + filtered[0].id);
                  close();
                }
              }}
              className="min-w-0 grow bg-transparent outline-none"
            />
            <button
              onClick={close}
              aria-label="关闭搜索"
              className="icon-button"
            >
              <X size={17} />
            </button>
          </div>
          <div className="max-h-[55dvh] overflow-y-auto p-2">
            {filtered.map((chat) => (
              <Link
                key={chat.id}
                className={cn(
                  navItem,
                  query.trim() && chat === filtered[0] && active,
                )}
                href={`/c/${chat.id}`}
                prefetch={false}
                onClick={close}
              >
                <span className="min-w-0 grow truncate">{chat.title}</span>
                <span className="shrink-0 text-xs text-neutral-500 dark:text-neutral-400">
                  {new Date(chat.createdAt).toLocaleDateString('zh-CN')}
                </span>
              </Link>
            ))}
            {!filtered.length && (
              <p className="p-6 text-center text-sm text-neutral-500 dark:text-neutral-400">
                {failed
                  ? '无法加载对话'
                  : loading
                    ? '加载中…'
                    : query.trim()
                      ? '没有匹配的对话'
                      : '还没有对话'}
              </p>
            )}
          </div>
        </DialogPanel>
      </div>
    </Dialog>
  );
}

function subscribeToSidebar(update: () => void) {
  window.addEventListener('storage', update);
  window.addEventListener('vane:sidebar', update);
  return () => {
    window.removeEventListener('storage', update);
    window.removeEventListener('vane:sidebar', update);
  };
}

function Sidebar({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const { messages, loading: generating, chatId } = useChat();
  const [chats, setChats] = useState<Chat[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const mac = useSyncExternalStore(
    subscribeToSidebar,
    () => navigator.platform.startsWith('Mac'),
    () => false,
  );
  const collapsed = useSyncExternalStore(
    subscribeToSidebar,
    () => localStorage.getItem('vane:sidebar') === 'collapsed',
    () => false,
  );
  const [mobileOpen, setMobileOpen] = useState(false);
  const [modal, setModal] = useState<'settings' | 'search'>();
  const page = links.find((link) => link.href === pathname);
  const first = !page && messages[0];

  useEffect(() => {
    const abort = new AbortController();
    fetch('/api/chats', { signal: abort.signal })
      .then((res) => {
        if (!res.ok) throw new Error();
        return res.json();
      })
      .then((data) => {
        if (abort.signal.aborted) return;
        setChats(data.chats);
        setFailed(false);
      })
      .catch(() => {
        if (!abort.signal.aborted) setFailed(true);
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoading(false);
      });
    return () => abort.abort();
  }, [chatId, generating]);

  useEffect(() => {
    const shortcut = (e: KeyboardEvent) => {
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'k' &&
        !document.querySelector('[role="dialog"]')
      ) {
        e.preventDefault();
        setModal('search');
      }
    };
    const desktop = window.matchMedia('(min-width: 1024px)');
    const onChange = () => {
      if (desktop.matches) setMobileOpen(false);
    };
    desktop.addEventListener('change', onChange);
    window.addEventListener('keydown', shortcut);
    return () => {
      desktop.removeEventListener('change', onChange);
      window.removeEventListener('keydown', shortcut);
    };
  }, []);

  const toggle = () => {
    localStorage.setItem('vane:sidebar', collapsed ? 'open' : 'collapsed');
    window.dispatchEvent(new Event('vane:sidebar'));
  };
  const closeMobile = () => setMobileOpen(false);
  const show = (name: 'search' | 'settings') => {
    closeMobile();
    setModal(name);
  };

  const sidebar = (mobile = false) => (
    <div className="flex h-full min-h-0 flex-col bg-light-secondary px-3 pb-3 text-neutral-800 dark:bg-[#171719] dark:text-neutral-200">
      <div className="mb-3 flex h-16 shrink-0 items-center justify-between pl-2.5 pr-1">
        <Link
          href="/"
          onClick={closeMobile}
          className="flex items-center gap-2 font-[family-name:var(--font-montserrat)] text-[21px] font-semibold tracking-[-.05em]"
        >
          <Image
            alt=""
            width={26}
            height={26}
            src="/icon-100.png"
            className="mix-blend-multiply dark:invert dark:mix-blend-screen"
          />
          Vane
        </Link>
        <button
          className="icon-button"
          onClick={mobile ? closeMobile : toggle}
          title="收起侧栏"
          aria-label="收起侧栏"
        >
          {mobile ? <X size={18} /> : <PanelLeft size={18} />}
        </button>
      </div>

      <nav aria-label="工作区">
        <NewConversation className={cn(navItem, !page && !first && active)}>
          <SquarePen size={17} />
          新对话
        </NewConversation>
        <button onClick={() => show('search')} className={navItem}>
          <Search size={17} />
          搜索对话
          {!mobile && (
            <kbd className="ml-auto font-sans text-xs text-neutral-500 dark:text-neutral-400">
              {mac ? '⌘ K' : 'Ctrl K'}
            </kbd>
          )}
        </button>
        {links.map(({ icon: Icon, label, href }) => (
          <Link
            key={href}
            href={href}
            onClick={closeMobile}
            className={cn(navItem, pathname === href && active)}
            aria-current={pathname === href ? 'page' : undefined}
          >
            <Icon size={17} />
            {label}
          </Link>
        ))}
      </nav>

      <h2 className="mb-2 mt-8 px-3 text-xs font-medium text-neutral-500 dark:text-neutral-400">
        最近对话
      </h2>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {first && generating && !chats.some((c) => c.id === chatId) && (
          <div className={cn(navItem, active)}>
            <span className="truncate">{first.query}</span>
          </div>
        )}
        {chats.slice(0, 30).map((chat) => (
          <Link
            key={chat.id}
            href={`/c/${chat.id}`}
            title={chat.title}
            prefetch={false}
            onClick={closeMobile}
            aria-current={first && chat.id === chatId ? 'page' : undefined}
            className={cn(
              navItem,
              'py-2 text-[13px]',
              first && chat.id === chatId && active,
            )}
          >
            <span className="min-w-0 flex-1 truncate">{chat.title}</span>
            {chat.id === chatId && generating && (
              <span
                className="size-2 rounded-full bg-blue-500 motion-safe:animate-pulse"
                aria-label="生成中"
              />
            )}
          </Link>
        ))}
        {!chats.length && !first && !loading && (
          <p className="px-3 py-2 text-[13px] text-neutral-500 dark:text-neutral-400">
            {failed ? '对话加载失败' : '暂无对话记录'}
          </p>
        )}
      </div>

      <div className="mt-3 flex items-center gap-1">
        <button className={navItem} onClick={() => show('settings')}>
          <Settings size={17} />
          设置
        </button>
        <ThemeToggle />
      </div>
    </div>
  );

  return (
    <ChatListContext.Provider value={{ chats, setChats, loading, failed }}>
      <div className="flex h-dvh bg-light-primary dark:bg-dark-primary">
        {!collapsed && (
          <aside className="hidden w-[244px] shrink-0 border-r border-black/5 dark:border-white/5 lg:block">
            {sidebar()}
          </aside>
        )}
        <Dialog
          open={mobileOpen}
          onClose={closeMobile}
          className="relative z-50"
        >
          <DialogBackdrop
            transition
            className="fixed inset-0 bg-black/25 transition-opacity data-[closed]:opacity-0"
          />
          <DialogPanel
            transition
            className="fixed inset-y-0 left-0 w-72 max-w-[88vw] transition-transform data-[closed]:-translate-x-full motion-reduce:transition-none"
          >
            <DialogTitle className="sr-only">导航</DialogTitle>
            {sidebar(true)}
          </DialogPanel>
        </Dialog>
        <main className="flex min-w-0 flex-1 flex-col">
          <header className="flex h-14 shrink-0 items-center gap-2 px-3 sm:h-16 sm:px-6">
            <button
              onClick={() => setMobileOpen(true)}
              aria-label="打开导航"
              className="icon-button lg:hidden"
            >
              <Menu size={20} />
            </button>
            {collapsed && (
              <button
                onClick={toggle}
                aria-label="展开侧栏"
                title="展开侧栏"
                className="icon-button hidden lg:flex"
              >
                <PanelLeft size={18} />
              </button>
            )}
            {page ? (
              <h1 className="text-sm font-medium">{page.label}</h1>
            ) : (
              <Navbar />
            )}
          </header>
          {page ? (
            <div className="min-h-0 flex-1 overflow-auto" key={pathname}>
              <div className="mx-auto max-w-5xl px-4 sm:px-8">{children}</div>
            </div>
          ) : (
            children
          )}
        </main>
        {modal === 'search' && (
          <ConversationSearch close={() => setModal(undefined)} />
        )}
        {modal === 'settings' && (
          <SettingsDialogue isOpen setIsOpen={() => setModal(undefined)} />
        )}
      </div>
    </ChatListContext.Provider>
  );
}

export default Sidebar;
