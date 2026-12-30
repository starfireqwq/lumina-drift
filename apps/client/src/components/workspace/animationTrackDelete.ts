import type { LayerModel } from '@atelier/shared';
import { isAnimationFolder } from '../../engine/AnimationEngine';
import { canP2PDeleteLayer } from '../../engine/p2p/p2pLayerAcl';
import type { Translations } from '../../locales/types';
import { subtreeIds } from '../../utils/layerChatCapture';
import { atelierConfirm } from '../atelierDialogStore';

interface TrackDeleteAccess {
  readOnly: boolean;
  canDelete: (layer: LayerModel) => boolean;
  roomActor?: { myUserId: string; isHost: boolean };
}

export function animationTrackDeleteBlock(folder: LayerModel, layers: LayerModel[], access: TrackDeleteAccess) {
  if (access.readOnly) return 'readOnly';
  const inside = subtreeIds(layers, [folder.id]);
  if (layers.some((layer) => inside.has(layer.id) && layer.isLocked)) return 'locked';
  if (!access.canDelete(folder)) return 'denied';

  if (access.roomActor) {
    const { myUserId, isHost } = access.roomActor;
    if (!canP2PDeleteLayer(layers, folder.id, myUserId, isHost).ok) return 'denied';
    if (!layers.some((layer) => !inside.has(layer.id) && layer.layerType !== 'mask')) return 'lastLayer';
  } else if (layers.some((layer) => inside.has(layer.id) && layer.layerType !== 'mask' && !access.canDelete(layer))) {
    return 'denied';
  }
  return null;
}

type TrackDeleteText = Pick<Translations['animation'], 'deleteTrack' | 'deleteTrackConfirm'>;

export async function confirmAnimationTrackDeletion(
  folderId: string,
  getDeletableFolder: () => LayerModel | undefined,
  deleteLayerWithUndo: (id: string, stillAllowed: () => boolean) => Promise<boolean>,
  text: TrackDeleteText,
): Promise<boolean> {
  const folder = getDeletableFolder();
  if (!folder || folder.id !== folderId || !isAnimationFolder(folder)) return false;
  const confirmed = await atelierConfirm(text.deleteTrackConfirm.replace('{name}', () => folder.name), {
    tone: 'danger', confirmLabel: text.deleteTrack,
  });
  const stillAllowed = () => {
    const live = getDeletableFolder();
    return Boolean(live && live.id === folderId && isAnimationFolder(live));
  };
  return confirmed && stillAllowed() && await deleteLayerWithUndo(folderId, stillAllowed);
}

export function animationTrackAfterDeletion(tracks: readonly Pick<LayerModel, 'id'>[], activeFolderId: string | null) {
  return tracks.find(({ id }) => id === activeFolderId)?.id ?? tracks[0]?.id ?? null;
}
