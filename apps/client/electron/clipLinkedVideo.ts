import path from 'node:path';

const VIDEO_MIME: Record<string, string> = {
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime', '.webm': 'video/webm', '.avi': 'video/x-msvideo',
};
export const MAX_CLIP_VIDEO_BYTES = 1024 * 1024 * 1024;

export const clipVideoMime = (filePath: string): string | undefined => VIDEO_MIME[path.extname(filePath).toLowerCase()];

/**
 * Where the video a .clip links to may be: the recorded path first (`.:name` is relative to the .clip), then the
 * .clip's own folder. A network path is never followed: a file from someone else could point anywhere.
 */
export function clipVideoCandidates(clipPath: string, recorded: string, paths: path.PlatformPath = path): string[] {
  if (!recorded || recorded.length > 1024 || recorded.includes('\0')) return [];
  const folder = paths.dirname(paths.resolve(clipPath));
  const out: string[] = [];
  const add = (p: string) => { if (VIDEO_MIME[paths.extname(p).toLowerCase()] && !out.includes(p)) out.push(p); };
  if (recorded.startsWith('.:')) {
    const rest = recorded.slice(2).replace(/^[\\/]+/, '');
    if (!paths.isAbsolute(rest) && !/^[a-z]:/i.test(rest)) add(paths.resolve(folder, rest));
  } else if (!/^[\\/]{2}/.test(recorded) && paths.isAbsolute(recorded)) add(paths.resolve(recorded));
  const name = recorded.replace(/^\.:/, '').split(/[\\/]/).pop();
  if (name && !name.includes(':')) add(paths.join(folder, name));
  return out;
}
