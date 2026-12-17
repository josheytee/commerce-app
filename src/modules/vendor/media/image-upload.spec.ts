import { detectImage } from './image-upload';

describe('detectImage', () => {
  const pad = (b: number[]) => Buffer.concat([Buffer.from(b), Buffer.alloc(16)]);
  it('recognises the accepted formats by their bytes', () => {
    expect(detectImage(pad([0xff, 0xd8, 0xff, 0xe0]))?.mime).toBe('image/jpeg');
    expect(detectImage(pad([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.mime).toBe('image/png');
    expect(detectImage(Buffer.concat([Buffer.from('GIF89a'), Buffer.alloc(16)]))?.mime).toBe('image/gif');
    expect(detectImage(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]))?.mime).toBe('image/webp');
  });
  it('rejects everything else', () => {
    expect(detectImage(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>'))).toBeNull();
    expect(detectImage(Buffer.from('<html><body>hi</body></html>'))).toBeNull();
    expect(detectImage(undefined)).toBeNull();
  });
});
