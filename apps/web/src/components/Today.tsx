import { useEffect, useState } from 'react';
import { CalendarDays, ChevronDown } from 'lucide-react';
import { Popover, PopoverButton, PopoverPanel } from '@headlessui/react';
import {
  getShowNewsWidget,
  getShowWeatherWidget,
} from '@/lib/config/clientRegistry';
import NewsArticleWidget from './NewsArticleWidget';
import WeatherWidget from './WeatherWidget';

export default function Today() {
  const [weather, setWeather] = useState(false);
  const [news, setNews] = useState(false);
  useEffect(() => {
    const sync = () => {
      setWeather(getShowWeatherWidget());
      setNews(getShowNewsWidget());
    };
    sync();
    window.addEventListener('client-config-changed', sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener('client-config-changed', sync);
      window.removeEventListener('storage', sync);
    };
  }, []);
  if (!weather && !news) return null;
  return (
    <Popover className="relative">
      <PopoverButton className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-[13px] text-neutral-600 hover:bg-light-secondary dark:text-neutral-300 dark:hover:bg-dark-secondary">
        <CalendarDays size={16} />
        今日速览
        <ChevronDown size={13} />
      </PopoverButton>
      <PopoverPanel className="absolute right-0 z-40 mt-2 w-[min(360px,90vw)] space-y-2 rounded-2xl border border-light-200 bg-light-primary p-2 shadow-xl dark:border-dark-200 dark:bg-dark-primary">
        {weather && <WeatherWidget />}
        {news && <NewsArticleWidget />}
      </PopoverPanel>
    </Popover>
  );
}
