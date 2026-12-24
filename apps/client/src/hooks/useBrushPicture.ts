import { useEffect, useState } from 'react';
import { brushPictureNow, loadBrushPicture } from '../services/brushLibrary';

/** A brush picture that can be shown: the library keeps a reference where the picture is large */
export function useBrushPicture(url: string | null | undefined): string | undefined {
  const [loaded, setLoaded] = useState<{ url: string; picture: string } | null>(null);
  const now = url ? brushPictureNow(url) : undefined;
  useEffect(() => {
    if (!url || brushPictureNow(url) !== undefined) return;
    let live = true;
    void loadBrushPicture(url).then((picture) => { if (live) setLoaded({ url, picture }); });
    return () => { live = false; };
  }, [url]);
  return (now ?? (loaded && loaded.url === url ? loaded.picture : undefined)) || undefined;
}
