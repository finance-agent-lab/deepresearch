import { Video } from 'lucide-react';
import type { GenericSlide } from 'yet-another-react-lightbox';
import MediaSearch, { type MediaSearchProps } from './MediaSearch';

declare module 'yet-another-react-lightbox' {
  export interface VideoSlide extends GenericSlide {
    type: 'video-slide';
    src: string;
    title: string;
  }

  interface SlideTypes {
    'video-slide': VideoSlide;
  }
}

export default function SearchVideos(props: MediaSearchProps) {
  return (
    <MediaSearch
      {...props}
      kind="videos"
      label="视频"
      icon={Video}
      toSlide={({ iframe_src, title }) => {
        // SearXNG uses the YouTube engine. Only embed its video ID, never an
        // arbitrary URL or extra parameters returned by a search result.
        const id =
          typeof iframe_src === 'string' &&
          iframe_src.match(
            /^(?:https:)?\/\/(?:www\.)?youtube(?:-nocookie)?\.com\/embed\/([a-z0-9_-]+)(?:[?#/]|$)/i,
          )?.[1];
        if (!id) return;
        return {
          type: 'video-slide',
          src: `https://www.youtube-nocookie.com/embed/${id}`,
          title,
        };
      }}
      render={{
        slide: ({ slide, offset }) =>
          slide.type === 'video-slide' && offset === 0 ? (
            <iframe
              title={slide.title}
              src={slide.src}
              referrerPolicy="strict-origin"
              className="aspect-video max-h-[85dvh] w-full rounded-xl md:w-[80vw]"
              allowFullScreen
              allow="encrypted-media; picture-in-picture"
            />
          ) : null,
      }}
    />
  );
}
