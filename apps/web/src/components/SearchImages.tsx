import { Images } from 'lucide-react';
import MediaSearch, { type MediaSearchProps } from './MediaSearch';

export default function SearchImages(props: MediaSearchProps) {
  return (
    <MediaSearch
      {...props}
      kind="images"
      label="图片"
      icon={Images}
      toSlide={({ img_src, title }) => ({ src: img_src, alt: title })}
    />
  );
}
