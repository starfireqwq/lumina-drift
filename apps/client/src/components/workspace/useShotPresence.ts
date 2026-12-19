import { useEffect, useState } from 'react';
import { useSocket } from '../../context/SocketContext';

export interface ShotPresenceUser { userId: string; name: string; color: string }

/**
 * 多鏡頭 in a shared room: which shot each other painter is on, from the shot id their cursor
 * carries. Re-renders only when someone moves to another shot (not on every cursor packet).
 */
export function useShotPresence(selfId: string | null | undefined): Record<string, ShotPresenceUser[]> {
  const { getRemoteCursors, subscribeRemoteCursors, members } = useSocket();
  const [byShot, setByShot] = useState<Record<string, ShotPresenceUser[]>>({});
  useEffect(() => {
    let sig = '';
    const update = () => {
      const online = new Set(members.map((m) => m.userId));
      const next: Record<string, ShotPresenceUser[]> = {};
      for (const c of getRemoteCursors().values()) {
        if (!c.shotId || c.userId === selfId || (online.size && !online.has(c.userId))) continue;
        (next[c.shotId] ??= []).push({ userId: c.userId, name: c.displayName || '?', color: c.color || '#22D3EE' });
      }
      const nextSig = Object.entries(next).map(([k, v]) => `${k}:${v.map((u) => u.userId).sort().join(',')}`).sort().join('|');
      if (nextSig === sig) return;
      sig = nextSig;
      setByShot(next);
    };
    update();
    return subscribeRemoteCursors(update);
  }, [getRemoteCursors, subscribeRemoteCursors, members, selfId]);
  return byShot;
}
