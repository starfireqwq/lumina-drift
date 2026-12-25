import React, { useEffect, useId, useRef, useState } from 'react';
import {
  BarChart3,
  MessageSquare,
  Send,
  X,
  Mic,
  MicOff,
  PhoneCall,
  PhoneOff,
  Smile,
  Sticker,
  UserX,
} from 'lucide-react';
import { useSocket } from '../context/SocketContext';
import { useAuth } from '../context/AuthContext';
import { getUserColor } from '../utils/userColors';
import { useI18n } from '../context/I18nContext';
import { OverlayPresence } from './OverlayPresence';
import { VoiceDevices, VoiceMemberStatus } from './VoiceChatBar';
import { ChatLayerAttachmentCard } from './ChatLayerAttachmentCard';
import {
  PRESET_REACTION_STICKERS,
  createReactionStickerInput,
} from '../utils/reactionStickers';

interface LiveChatDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenPoll?: () => void;
  canAddCanvasSticker?: boolean;
  /** Adds a shared layer picture to the open canvas (left out when the viewer cannot edit) */
  onImportAttachment?: (file: File) => void;
}

export const LiveChatDrawer: React.FC<LiveChatDrawerProps> = ({
  isOpen,
  onClose,
  onOpenPoll,
  canAddCanvasSticker = false,
  onImportAttachment,
}) => {
  const { t } = useI18n();
  const titleId = useId();
  const { user } = useAuth();
  const isAdmin = user?.serverRole === 'admin';
  const {
    chatMessages,
    sendChatMessage,
    addSticker,
    voiceState,
    joinVoice,
    leaveVoice,
    toggleVoiceMute,
    adminForceMuteVoice,
    adminKickVoice,
    p2pRoom,
    p2pStarSession,
  } = useSocket();

  const [inputVal, setInputVal] = useState('');
  const [showVoiceMembers, setShowVoiceMembers] = useState(false);
  const [showReactionStickers, setShowReactionStickers] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);

  const quickChips = [
    t.collab.quickChipAwesome,
    t.collab.quickChipBaseColor,
    t.collab.quickChipLineartDone,
    t.collab.quickChipSlacking,
    t.collab.quickChipKeepGoing,
    t.collab.quickChipCheckLight,
  ];

  const stickerLabels: Record<typeof PRESET_REACTION_STICKERS[number]['id'], { title: string; text: string }> = {
    slacking: { title: t.collab.stickerSlackingTitle, text: t.collab.stickerSlackingText },
    amazingCollab: { title: t.collab.stickerAmazingTitle, text: t.collab.stickerAmazingText },
    greatSketch: { title: t.collab.stickerSketchTitle, text: t.collab.stickerSketchText },
    helpMe: { title: t.collab.stickerHelpTitle, text: t.collab.stickerHelpText },
    speedRun: { title: t.collab.stickerSpeedTitle, text: t.collab.stickerSpeedText },
    hurryUp: { title: t.collab.stickerHurryTitle, text: t.collab.stickerHurryText },
  };

  // Auto scroll to latest message
  useEffect(() => {
    if (isOpen) {
      messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [chatMessages, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', dismiss);
    return () => window.removeEventListener('keydown', dismiss);
  }, [isOpen, onClose]);

  const handleSend = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!inputVal.trim()) return;
    sendChatMessage(inputVal.trim());
    setInputVal('');
  };

  const handleQuickChip = (chip: string) => {
    sendChatMessage(chip);
  };

  const handleSendReactionSticker = (preset: typeof PRESET_REACTION_STICKERS[number]) => {
    const label = stickerLabels[preset.id];
    const ownerId = user?.id || (p2pRoom.active ? p2pStarSession.getLocalUserId() : '') || 'me';
    const ownerName = user?.displayName || t.collab.selfShort;
    addSticker(
      createReactionStickerInput({
        title: label.title,
        text: label.text,
        bgColor: preset.bgColor,
        ownerId,
        ownerName,
      })
    );
    setShowReactionStickers(false);
  };

  return (
    <OverlayPresence open={isOpen} kind="drawer">
    <div role="dialog" aria-modal="true" aria-labelledby={titleId}
      className="atelier-chat-backdrop fixed inset-x-0 bottom-0 z-50 flex justify-end overflow-hidden bg-black/60 backdrop-blur-sm"
      style={{
        paddingTop: 'env(safe-area-inset-top, 0px)',
        paddingBottom: 'env(safe-area-inset-bottom, 0px)',
      }}>
      <div className="atelier-chat-panel w-full sm:w-96 max-w-full h-full bg-neutral-950 border-l border-neutral-800 flex flex-col shadow-2xl">
        {/* Header */}
        <div className="px-4 py-3 border-b border-neutral-800 bg-neutral-900 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <div className="p-1.5 rounded-lg bg-indigo-600/20 text-indigo-400 border border-indigo-500/30">
              <MessageSquare className="w-4 h-4" />
            </div>
            <div>
              <h3 id={titleId} className="text-xs font-bold text-white flex items-center gap-1.5">
                {t.collab.liveChat}
              </h3>
              <p className="text-[10px] text-neutral-400">
                {voiceState.isInVoice
                  ? `🎙️ ${t.collab.voiceChat} (${voiceState.activePeers.length + 1})`
                  : `💬 ${t.collab.title}`}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1">
            {onOpenPoll && (
              <button
                type="button"
                onClick={onOpenPoll}
                title={t.roomCollab.pollTitle}
                aria-label={t.roomCollab.pollTitle}
                className="atelier-no-drag atelier-icon-btn h-8 w-8 shrink-0"
              >
                <BarChart3 className="w-4 h-4 text-indigo-300" />
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={t.common.close}
              className="atelier-no-drag atelier-icon-btn h-8 w-8 shrink-0"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Voice Controls Bar */}
        <div className="px-4 py-2.5 bg-neutral-900/90 border-b border-neutral-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <span
              className={`w-2.5 h-2.5 rounded-full ${
                voiceState.isInVoice ? 'bg-emerald-500 animate-pulse' : 'bg-neutral-600'
              }`}
            />
            <button
              type="button"
              onClick={() => voiceState.isInVoice && setShowVoiceMembers(!showVoiceMembers)}
              className="text-xs font-semibold text-neutral-200 hover:text-white flex items-center gap-1 transition"
            >
              <span>{voiceState.isInVoice ? t.collab.voiceConnected : t.collab.voiceDisconnected}</span>
              {voiceState.isInVoice && (
                <span className="text-[10px] bg-neutral-800 px-1.5 py-0.2 rounded-full text-indigo-300 font-mono">
                  {t.collab.voiceCount.replace('{n}', String(voiceState.activePeers.length + 1))} ▾
                </span>
              )}
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <VoiceDevices voice={voiceState} />
            {voiceState.isInVoice ? (
              <>
                <button
                  type="button"
                  onClick={toggleVoiceMute}
                  className={`p-1.5 rounded-lg text-xs font-medium transition ${
                    voiceState.isMuted
                      ? 'bg-rose-600/20 text-rose-300 border border-rose-500/30'
                      : 'bg-emerald-600 text-white'
                  }`}
                  title={voiceState.isMuted ? t.collab.unmute : t.collab.mute}
                >
                  {voiceState.isMuted ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
                </button>
                <button
                  type="button"
                  onClick={leaveVoice}
                  className="px-2.5 py-1 rounded-lg bg-rose-600/20 text-rose-300 hover:bg-rose-600/30 border border-rose-500/30 text-[11px] font-semibold transition flex items-center gap-1"
                >
                  <PhoneOff className="w-3 h-3" />
                  <span>{t.collab.voiceLeaveShort}</span>
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={joinVoice}
                className="px-3 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold transition flex items-center gap-1.5 shadow"
              >
                <PhoneCall className="w-3 h-3" />
                <span>{t.collab.voiceJoinShort}</span>
              </button>
            )}
          </div>
        </div>

        {/* Voice Room Peers Drawer (Visible when expanded or always if in voice) */}
        {voiceState.isInVoice && (showVoiceMembers || isAdmin) && (
          <div className="bg-neutral-900 border-b border-neutral-800 p-2.5 space-y-1.5 animate-in slide-in-from-top-2 duration-150">
            <div className="text-[10px] font-bold text-neutral-400 uppercase tracking-wider flex items-center justify-between px-1">
              <span>{t.collab.voiceMembersTitle}</span>
              {isAdmin && <span className="text-amber-400 font-normal">{t.collab.voiceAdminHint}</span>}
            </div>

            {/* My state row */}
            <div data-voice-user={user?.id} className="flex items-center justify-between p-1.5 rounded-lg bg-neutral-900/60 border border-neutral-800 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <div
                  className="w-5 h-5 rounded-full overflow-hidden border flex items-center justify-center shrink-0"
                  style={{
                    borderColor: user?.id ? getUserColor(user.id).hex : '#6366F1',
                    backgroundColor: `${user?.id ? getUserColor(user.id).hex : '#6366F1'}25`,
                  }}
                >
                  {user?.avatarUrl ? (
                    <img src={user.avatarUrl} alt="avatar" className="w-full h-full object-cover" />
                  ) : (
                      <span className="text-[9px] font-bold text-indigo-300">
                      {(user?.displayName || t.collab.selfShort)[0]}
                    </span>
                  )}
                </div>
                <span className="font-medium text-white truncate text-xs">
                  {user?.displayName || t.collab.selfShort} ({t.collab.selfParen})
                </span>
              </div>
              <div className="flex items-center gap-1 text-[11px]">
                <VoiceMemberStatus isMuted={voiceState.isMuted} isSpeaking={voiceState.isSpeaking} />
              </div>
            </div>

            {/* Active remote peers list */}
            {voiceState.activePeers.map((peer) => (
              <div
                key={peer.userId}
                data-voice-user={peer.userId}
                className="flex items-center justify-between p-1.5 rounded-lg bg-neutral-900/60 border border-neutral-800 text-xs"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <div
                    className="w-5 h-5 rounded-full overflow-hidden border flex items-center justify-center shrink-0"
                    style={{
                      borderColor: getUserColor(peer.userId).hex,
                      backgroundColor: `${getUserColor(peer.userId).hex}25`,
                    }}
                  >
                    <span className="text-[9px] font-bold" style={{ color: getUserColor(peer.userId).hex }}>
                      {(peer.displayName || t.collab.painter)[0]}
                    </span>
                  </div>
                  <span className="font-medium text-neutral-200 truncate text-xs">
                    {peer.displayName || t.collab.painter}
                  </span>
                </div>

                <div className="flex items-center gap-1.5 shrink-0">
                  <div className="text-[11px]">
                    <VoiceMemberStatus isMuted={peer.isMuted} isSpeaking={peer.isSpeaking} />
                  </div>

                  {/* Admin Controls: Force Mute & Kick */}
                  {isAdmin && (
                    <div className="flex items-center gap-1 ml-1 pl-1 border-l border-neutral-700">
                      <button
                        type="button"
                        onClick={() => peer.socketIds.forEach(socketId => adminForceMuteVoice?.(socketId, peer.userId))}
                        className="px-1.5 py-0.5 rounded bg-amber-500/20 text-amber-300 hover:bg-amber-500/30 text-[10px] font-bold border border-amber-500/40 transition flex items-center gap-0.5"
                        title={t.collab.voiceForceMuteTitle}
                      >
                        <MicOff className="w-2.5 h-2.5" />
                        <span>{t.collab.voiceForceMuteShort}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => peer.socketIds.forEach(socketId => adminKickVoice?.(socketId, peer.userId))}
                        className="px-1.5 py-0.5 rounded bg-rose-500/20 text-rose-300 hover:bg-rose-500/30 text-[10px] font-bold border border-rose-500/40 transition flex items-center gap-0.5"
                        title={t.collab.voiceKickTitle}
                      >
                        <UserX className="w-2.5 h-2.5" />
                        <span>{t.collab.voiceKickShort}</span>
                      </button>
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Chat Messages List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {chatMessages.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center text-neutral-500 gap-2">
              <Smile className="w-8 h-8 opacity-40 text-indigo-400" />
              <p className="text-xs font-medium">{t.collab.chatEmptyTitle}</p>
              <p className="text-[11px] text-neutral-600">
                {t.collab.chatEmptyHint}
              </p>
            </div>
          ) : (
            chatMessages.map((msg) => {
              const isMine = msg.userId === user?.id || (p2pRoom.active && msg.userId === p2pStarSession.getLocalUserId());
              const dateObj = new Date(msg.timestamp || Date.now());
              const timeStr = dateObj.toLocaleTimeString('zh-TW', {
                hour: '2-digit',
                minute: '2-digit',
                hour12: false,
              });

              if (isMine) {
                // Sent by ME (Align Right)
                return (
                  <div key={msg.id} className="flex items-start justify-end gap-2.5 animate-in fade-in duration-150">
                    <div className="flex flex-col items-end max-w-[82%]">
                      <div className="flex items-center gap-1.5 mb-1 text-[10px]">
                        <span className="font-mono text-neutral-400 text-[9px]">{timeStr}</span>
                        <span className="font-bold text-indigo-300">
                          {user?.displayName || '我'}
                        </span>
                      </div>
                      {/* Chat Bubble (with stylish rounded tail) */}
                      {msg.text && (
                        <div className="relative bg-gradient-to-r from-indigo-600 to-indigo-500 text-white rounded-2xl rounded-tr-sm px-3.5 py-2 text-xs leading-relaxed break-words shadow-md shadow-indigo-600/20">
                          {msg.text}
                        </div>
                      )}
                      {msg.attachment && <ChatLayerAttachmentCard attachment={msg.attachment} onImportAsLayer={onImportAttachment} />}
                    </div>

                    {/* Avatar */}
                    <div
                      className="w-7 h-7 rounded-full overflow-hidden border shrink-0 flex items-center justify-center text-[10px] font-bold shadow-sm"
                      style={{
                        borderColor: user?.id ? getUserColor(user.id).hex : '#6366F1',
                        backgroundColor: `${user?.id ? getUserColor(user.id).hex : '#6366F1'}25`,
                      }}
                    >
                      {user?.avatarUrl ? (
                        <img src={user.avatarUrl} alt="avatar" className="w-full h-full object-cover" />
                      ) : (
                        <span className="text-indigo-300 font-bold">
                          {(user?.displayName || '我')[0]}
                        </span>
                      )}
                    </div>
                  </div>
                );
              }

              // Sent by OTHER PAINTERS (Align Left)
              const userColor = msg.color || getUserColor(msg.userId).hex;
              return (
                <div key={msg.id} className="flex items-start gap-2.5 animate-in fade-in duration-150">
                  {/* Avatar */}
                  <div
                    className="w-7 h-7 rounded-full overflow-hidden border shrink-0 flex items-center justify-center text-[10px] font-bold shadow-sm"
                    style={{
                      borderColor: userColor,
                      backgroundColor: `${userColor}25`,
                    }}
                  >
                    {msg.avatarUrl ? (
                      <img src={msg.avatarUrl} alt={msg.displayName} className="w-full h-full object-cover" />
                    ) : (
                      <span style={{ color: userColor }}>
                        {(msg.displayName || '畫')[0]}
                      </span>
                    )}
                  </div>

                  {/* Body */}
                  <div className="flex flex-col items-start max-w-[82%]">
                    <div className="flex items-center gap-1.5 mb-1 text-[10px]">
                      <span className="font-bold truncate max-w-[130px]" style={{ color: userColor }}>
                        {msg.displayName}
                      </span>
                      <span className="font-mono text-neutral-400 text-[9px]">{timeStr}</span>
                    </div>

                    {/* Chat Bubble (with stylish rounded left tail) */}
                    {msg.text && (
                      <div className="relative bg-neutral-900 text-neutral-100 border border-neutral-700/80 rounded-2xl rounded-tl-sm px-3.5 py-2 text-xs leading-relaxed break-words shadow-md">
                        {msg.text}
                      </div>
                    )}
                    {msg.attachment && <ChatLayerAttachmentCard attachment={msg.attachment} onImportAsLayer={onImportAttachment} />}
                  </div>
                </div>
              );
            })
          )}
          <div ref={messagesEndRef} />
        </div>

        {/* Reaction Stickers Drawer (shared canvas badges) */}
        {canAddCanvasSticker && showReactionStickers && (
          <div
            data-testid="chat-reaction-stickers-panel"
            className="px-3 py-2.5 border-t border-neutral-800 bg-neutral-900/95 space-y-2"
          >
            <div className="flex items-center justify-between text-[11px] text-neutral-300">
              <span className="font-semibold flex items-center gap-1.5">
                <Sticker className="w-3.5 h-3.5 text-indigo-400" />
                {t.collab.reactionStickersTitle}
              </span>
              <button
                type="button"
                onClick={() => setShowReactionStickers(false)}
                aria-label={t.common.close}
                className="text-neutral-400 hover:text-white"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-1.5">
              {PRESET_REACTION_STICKERS.map((pst) => {
                const label = stickerLabels[pst.id];
                return (
                  <button
                    key={pst.id}
                    type="button"
                    data-testid={`chat-reaction-sticker-${pst.id}`}
                    onClick={() => handleSendReactionSticker(pst)}
                    style={{ backgroundColor: pst.bgColor + '33', borderColor: pst.bgColor + '88' }}
                    className="p-1.5 rounded-lg border text-[11px] font-medium text-white hover:brightness-125 transition truncate"
                  >
                    {label.text}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Quick Chips Drawer */}
        <div className="px-3 py-2 border-t border-neutral-800/80 bg-neutral-950/40 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
          {quickChips.map((chip, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => handleQuickChip(chip)}
              className="px-2.5 py-1 bg-neutral-800/80 hover:bg-neutral-750 text-neutral-300 text-[11px] rounded-full shrink-0 border border-neutral-700/60 transition active:scale-95 whitespace-nowrap"
            >
              {chip}
            </button>
          ))}
        </div>

        {/* Message Input Box */}
        <form
          onSubmit={handleSend}
          className="p-3 border-t border-neutral-800 bg-neutral-950 flex items-center gap-2"
        >
          {canAddCanvasSticker && (
            <button
              type="button"
              data-testid="chat-reaction-stickers-toggle"
              aria-expanded={showReactionStickers}
              onClick={() => setShowReactionStickers((prev) => !prev)}
              title={t.collab.reactionStickersTitle}
              aria-label={t.collab.reactionStickersTitle}
              className={`p-2 rounded-xl border transition shrink-0 ${
                showReactionStickers
                  ? 'border-indigo-500/70 bg-indigo-500/20 text-indigo-200'
                  : 'border-neutral-700/80 bg-neutral-900 text-neutral-300 hover:bg-neutral-800 hover:text-white'
              }`}
            >
              <Sticker className="w-4 h-4" />
            </button>
          )}
          <input
            type="text"
            value={inputVal}
            onChange={(e) => setInputVal(e.target.value)}
            placeholder={`${t.collab.placeholder}...`}
            className="flex-1 bg-neutral-900 border border-neutral-700/80 rounded-xl px-3.5 py-2 text-xs text-white placeholder:text-neutral-500 focus:outline-none focus:border-indigo-500"
          />
          <button
            type="submit"
            disabled={!inputVal.trim()}
            title={t.collab.send}
            className="p-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white transition shrink-0 shadow"
          >
            <Send className="w-4 h-4" />
          </button>
        </form>
      </div>
    </div>
    </OverlayPresence>
  );
};
