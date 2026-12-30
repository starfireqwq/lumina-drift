interface AndroidFileBridge {
  isAndroid: boolean;
  saveLuminaFile: (payload: { data: Blob; defaultName: string }) =>
    Promise<{ saved: boolean; filePath?: string }>;
}

export function androidFileBridge(): AndroidFileBridge | undefined {
  const mobile = (globalThis as { atelierMobile?: AndroidFileBridge }).atelierMobile;
  return mobile?.isAndroid ? mobile : undefined;
}

// Both muxers seek backwards to patch sizes, duration and indexes. Keep immutable
// Blob pages and replace only the affected ranges, never a movie-sized buffer.
export function createVideoBlobTarget() {
  const chunkSize = 256 * 1024;
  const pages: Blob[] = [];
  let length = 0;
  return {
    options: {
      chunked: true,
      chunkSize,
      onData(data: Uint8Array, position: number) {
        let offset = 0;
        while (offset < data.byteLength) {
          const index = Math.floor(position / chunkSize);
          const start = position % chunkSize;
          const count = Math.min(chunkSize - start, data.byteLength - offset);
          const old = pages[index];
          const parts: BlobPart[] = [];
          if (old && start) parts.push(old.slice(0, start));
          if (start > (old?.size ?? 0)) parts.push(new Uint8Array(start - (old?.size ?? 0)));
          parts.push(data.slice(offset, offset + count));
          if (old && old.size > start + count) parts.push(old.slice(start + count));
          pages[index] = new Blob(parts);
          position += count;
          offset += count;
        }
        length = Math.max(length, position);
      },
    },
    finish(type: string): Blob {
      const blob = new Blob(pages, { type });
      pages.length = 0;
      if (blob.size !== length) throw new Error('影片封裝資料不完整。');
      return blob;
    },
  };
}
