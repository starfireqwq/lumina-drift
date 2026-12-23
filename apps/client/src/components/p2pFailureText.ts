import type { NatDiagnosisCode } from '../engine/p2p/p2pSettings';
import type { Translations } from '../locales/types';

/** What to tell a painter whose room code did not work; null when the room code service is not the problem */
export function signalingFailureText(code: NatDiagnosisCode | undefined, t: Translations): { title: string; advice: string } | null {
  if (code === 'signaling_room_missing') return { title: t.p2p.natRoomMissingTitle, advice: t.p2p.natRoomMissingAdvice };
  if (code === 'signaling_unreachable') return { title: t.p2p.natSignalingFailTitle, advice: t.p2p.natSignalingFailAdvice };
  return null;
}
