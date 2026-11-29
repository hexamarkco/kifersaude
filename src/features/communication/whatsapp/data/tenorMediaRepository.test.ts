import { describe, expect, it } from 'vitest';
import { mapGiphyItem } from './tenorMediaRepository';

describe('GIPHY media library', () => {
  const gif = {
    id: 'example',
    title: 'Olá',
    images: {
      fixed_width: { url: 'https://media0.giphy.com/media/example/200w.gif?cid=test' },
      fixed_height: { mp4: 'https://media1.giphy.com/media/example/200.mp4?cid=test' },
      original: { webp: 'https://media2.giphy.com/media/example/giphy.webp?cid=test' },
    },
  };
  it('maps animated GIF preview and MP4 without changing provider URLs', () => {
    expect(mapGiphyItem(gif, 'gif')).toEqual({
      id: 'example', title: 'Olá', provider: 'giphy',
      previewUrl: gif.images.fixed_width.url,
      sendUrl: gif.images.fixed_height.mp4,
      mimeType: 'video/mp4', sendKind: 'video',
    });
  });
  it('maps transparent sticker rendition to the supported image flow', () => {
    expect(mapGiphyItem(gif, 'sticker')?.sendUrl).toBe(gif.images.original.webp);
    expect(mapGiphyItem(gif, 'sticker')?.mimeType).toBe('image/webp');
  });
  it('rejects missing and untrusted send renditions', () => {
    expect(mapGiphyItem({ id: 'bad' }, 'gif')).toBeNull();
    for (const url of ['http://media.giphy.com/a.mp4', 'https://media.giphy.com.attacker.example/a.mp4', 'https://media.giphy.com:444/a.mp4']) {
      expect(mapGiphyItem({ ...gif, images: { ...gif.images, fixed_height: { mp4: url } } }, 'gif')).toBeNull();
    }
  });
});
