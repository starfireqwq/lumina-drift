import React, { useState, useEffect } from 'react';
import {
  X,
  Server,
  Copy,
  Check,
  Wifi,
  Globe,
  Play,
  Square,
  Radio,
  Laptop,
  Tablet,
  Smartphone,
  Sparkles,
  QrCode,
  Info,
  LogIn,
} from 'lucide-react';
import { ApiService } from '../services/api';
import { useI18n } from '../context/I18nContext';
import { useCloudflareTunnel } from '../context/useCloudflareTunnel';
import { detectConstrainedDevice } from '../engine/gpuProfile';
import { buildRoomShareUrl, isLoopbackServer, publicServerOrigin } from '../utils/serverLinks';
import { P2PRoomPanel } from './P2PRoomPanel';

interface ServerModalProps {
  isOpen: boolean;
  onClose: () => void;
  /** Returns to the launch gateway so the artist can switch between solo, P2P and server rooms */
  onOpenGateway?: () => void;
  /** Opens Settings -> Server & P2P/TURN tab */
  onOpenTurnSettings?: () => void;
  /** Currently open room, included in the share link so friends land straight in it */
  canvasId?: string;
}

export interface NetworkAddressInfo {
  name: string;
  address: string;
  type: 'lan' | 'tailscale' | 'local';
}

type ServerModalMode = 'p2p' | 'desktop_host' | 'join_server';

export const ServerModal: React.FC<ServerModalProps> = ({
  isOpen,
  onClose,
  onOpenGateway,
  onOpenTurnSettings,
  canvasId,
}) => {
  const { t } = useI18n();
  const desktop = typeof window !== 'undefined' ? (window as any).atelierDesktop : undefined;
  const isAndroid = typeof window !== 'undefined' && Boolean((window as any).atelierMobile?.isAndroid);
  const isDesktopHostCapable = Boolean(desktop?.server);
  const isMobileNoLocalHost =
    isAndroid || (!isDesktopHostCapable && detectConstrainedDevice().isMobileOrTablet);

  const [mode, setMode] = useState<ServerModalMode>(() =>
    isMobileNoLocalHost ? 'p2p' : 'p2p'
  );
  const [isRunning, setIsRunning] = useState<boolean>(isDesktopHostCapable);
  const [copiedIndex, setCopiedIndex] = useState<number | null>(null);
  const [qrUrlTarget, setQrUrlTarget] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState<string>('');
  const [addresses, setAddresses] = useState<NetworkAddressInfo[]>([
    { name: '本機 (Localhost)', address: '127.0.0.1', type: 'local' },
  ]);

  const port = 3000;
  const { url: tunnelUrl } = useCloudflareTunnel(isOpen && !isMobileNoLocalHost);
  const activeServer = ApiService.getServerUrl() || (ApiService.isDesktopEnv() ? `http://127.0.0.1:${port}` : window.location.origin);
  const isLocal = isLoopbackServer(activeServer);
  const publicUrl = publicServerOrigin(activeServer) ?? (isLocal ? tunnelUrl : null);
  const links = publicUrl
    ? [{ name: t.gateway.publicShareUrl, type: 'public', url: buildRoomShareUrl(publicUrl, canvasId) }]
    : isLocal
      ? addresses.map(({ name, type, address }) => ({ name, type, url: buildRoomShareUrl(`http://${address}:${port}`, canvasId) }))
      : [{ name: t.gateway.localShareUrl, type: 'lan', url: buildRoomShareUrl(activeServer, canvasId) }];

  useEffect(() => {
    setQrDataUrl('');
    if (!isOpen || !qrUrlTarget) return;
    let active = true;
    void import('qrcode')
      .then(({ default: QRCode }) => QRCode.toDataURL(qrUrlTarget, { margin: 1, width: 180 }))
      .then((data) => {
        if (active) setQrDataUrl(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [isOpen, qrUrlTarget]);

  useEffect(() => {
    if (!isOpen) return;

    if (desktop?.server) {
      desktop.server.getStatus().then((status: any) => {
        setIsRunning(Boolean(status?.isRunning));
        if (status?.addresses && status.addresses.length > 0) {
          setAddresses(status.addresses);
        }
      });
    } else if (!isMobileNoLocalHost && isLocal) {
      ApiService.getServerNetwork()
        .then((res) => {
          if (res?.addresses && res.addresses.length > 0) {
            setAddresses(res.addresses);
          }
        })
        .catch(() => {
          const host = window.location.hostname || '127.0.0.1';
          const localHost = host === 'localhost' || host === '127.0.0.1';
          setAddresses([
            { name: localHost ? t.server.hostLocalhost : t.server.currentServer, address: host, type: localHost ? 'local' : 'lan' },
          ]);
        });
      setIsRunning(true);
    }
  }, [isOpen, isLocal, isMobileNoLocalHost, desktop, t.server.hostLocalhost, t.server.currentServer]);

  const handleToggleServer = async () => {
    if (!desktop?.server) return;
    if (isRunning) {
      await desktop.server.stop();
      setIsRunning(false);
    } else {
      const started = await desktop.server.start();
      setIsRunning(Boolean(started));
    }
  };

  const copyToClipboard = async (text: string, index: number) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedIndex(index);
      setTimeout(() => setCopiedIndex(null), 2500);
    } catch {
      setCopiedIndex(null);
    }
  };

  if (!isOpen) return null;

  return (
    <div role="dialog" aria-modal="true" className="atelier-modal-backdrop fixed inset-0 z-[70] flex items-center justify-center p-2 sm:p-4 animate-in fade-in duration-200">
      <div className="atelier-modal max-h-[calc(100dvh-1rem)] w-full max-w-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-neutral-800 bg-neutral-900">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-emerald-600/20 text-emerald-400 border border-emerald-500/30">
              <Server className="w-5 h-5" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-white tracking-wide">
                {t.server.title}
              </h3>
              <p className="text-xs text-neutral-400">{t.server.subtitle}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-neutral-400 hover:text-white hover:bg-neutral-800 rounded-lg transition"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Content */}
        <div className="p-5 flex flex-col gap-4 overflow-y-auto max-h-[75vh]">
          {/* Phase 2.5.1: 三情境最上方清晰分流 */}
          <div className="space-y-2">
            <div className="text-[11px] font-bold uppercase tracking-wider text-neutral-400">
              {t.server.modeSplitTitle}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={mode === 'p2p'}
                onClick={() => setMode('p2p')}
                className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition ${
                  mode === 'p2p'
                    ? 'border-cyan-400 bg-cyan-500/15 text-white ring-1 ring-cyan-400/40'
                    : 'border-neutral-800 bg-neutral-900/70 text-neutral-300 hover:border-neutral-700'
                }`}
              >
                <span className="flex items-center gap-1.5 text-xs font-bold text-cyan-200">
                  <Smartphone className="h-3.5 w-3.5" />
                  <span>{t.server.modeP2PTitle}</span>
                </span>
                <span className="text-[11px] leading-snug text-neutral-400">{t.server.modeP2PDesc}</span>
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={mode === 'desktop_host'}
                onClick={() => setMode('desktop_host')}
                className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition ${
                  mode === 'desktop_host'
                    ? 'border-indigo-400 bg-indigo-500/15 text-white ring-1 ring-indigo-400/40'
                    : 'border-neutral-800 bg-neutral-900/70 text-neutral-300 hover:border-neutral-700'
                }`}
              >
                <span className="flex items-center gap-1.5 text-xs font-bold text-indigo-200">
                  <Laptop className="h-3.5 w-3.5" />
                  <span>{t.server.modeDesktopTitle}</span>
                </span>
                <span className="text-[11px] leading-snug text-neutral-400">{t.server.modeDesktopDesc}</span>
                {isMobileNoLocalHost && (
                  <span className="mt-0.5 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                    {t.server.desktopHostOnlyBadge}
                  </span>
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={mode === 'join_server'}
                onClick={() => setMode('join_server')}
                className={`flex flex-col items-start gap-1 rounded-xl border p-3 text-left transition ${
                  mode === 'join_server'
                    ? 'border-emerald-400 bg-emerald-500/15 text-white ring-1 ring-emerald-400/40'
                    : 'border-neutral-800 bg-neutral-900/70 text-neutral-300 hover:border-neutral-700'
                }`}
              >
                <span className="flex items-center gap-1.5 text-xs font-bold text-emerald-200">
                  <LogIn className="h-3.5 w-3.5" />
                  <span>{t.server.modeJoinTitle}</span>
                </span>
                <span className="text-[11px] leading-snug text-neutral-400">{t.server.modeJoinDesc}</span>
              </button>
            </div>
          </div>

          {/* 情境 1：純手機免伺服器 WebRTC P2P 一鍵開房 */}
          {mode === 'p2p' && (
            <P2PRoomPanel
              hasActiveCanvas={Boolean(canvasId)}
              onOpenTurnSettings={onOpenTurnSettings}
            />
          )}

          {/* 情境 2：自架／電腦當主機（完整常駐伺服器） */}
          {mode === 'desktop_host' && (
            <div className="flex flex-col gap-4">
              {/* 手機防呆警示：純手機無 Port 3000 伺服器，隱藏桌面主機啟停按鈕 */}
              {isMobileNoLocalHost ? (
                <div
                  data-testid="mobile-desktop-host-guard"
                  className="flex flex-col gap-2.5 rounded-xl border border-amber-500/40 bg-amber-950/35 p-4"
                >
                  <div className="flex items-center gap-2 text-xs font-bold text-amber-200">
                    <Info className="h-4 w-4 shrink-0 text-amber-300" />
                    <span>{t.server.mobileNoLocalHostTitle}</span>
                  </div>
                  <p className="text-xs leading-relaxed text-neutral-200">
                    {t.server.mobileNoLocalHostDesc}
                  </p>
                  <div className="pt-1">
                    <button
                      type="button"
                      onClick={() => setMode('p2p')}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-cyan-600 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-cyan-500"
                    >
                      <Smartphone className="h-3.5 w-3.5" />
                      <span>{t.server.modeP2PAction}</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {/* Status Bar（僅桌面主機顯示伺服器啟停按鈕） */}
                  <div className="flex items-center justify-between p-3.5 bg-neutral-900/80 border border-neutral-800 rounded-xl">
                    <div className="flex items-center gap-3">
                      <div className="relative flex items-center justify-center">
                        <span
                          className={`w-3.5 h-3.5 rounded-full ${
                            isRunning ? 'bg-emerald-500 animate-pulse' : 'bg-rose-500'
                          }`}
                        />
                      </div>
                      <div>
                        <span className="text-xs font-bold text-white block">
                          {isRunning ? t.server.running : t.server.stopped}
                        </span>
                        <span className="text-[11px] text-neutral-400 font-mono">
                          Port: {port} • Fastify + WebSocket (WAL SQLite)
                        </span>
                      </div>
                    </div>

                    {isDesktopHostCapable ? (
                      <button
                        type="button"
                        onClick={handleToggleServer}
                        className={`flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-bold transition shadow ${
                          isRunning
                            ? 'bg-rose-600/20 text-rose-300 hover:bg-rose-600/30 border border-rose-500/30'
                            : 'bg-emerald-600 text-white hover:bg-emerald-500'
                        }`}
                      >
                        {isRunning ? (
                          <>
                            <Square className="w-3.5 h-3.5 fill-current" />
                            <span>{t.server.stop}</span>
                          </>
                        ) : (
                          <>
                            <Play className="w-3.5 h-3.5 fill-current" />
                            <span>{t.server.start}</span>
                          </>
                        )}
                      </button>
                    ) : (
                      <span className="rounded-lg border border-neutral-700 bg-neutral-800 px-2.5 py-1 text-[10px] font-semibold text-neutral-300">
                        {t.server.desktopHostOnlyBadge}
                      </span>
                    )}
                  </div>

                  {/* Connection Links */}
                  <div className="flex flex-col gap-2">
                    <span className="text-xs font-bold text-neutral-300 uppercase tracking-wider flex items-center gap-1.5">
                      <Radio className="w-3.5 h-3.5 text-indigo-400" />
                      {t.server.copyLink}
                    </span>

                    {links.map(({ name, type, url }, idx) => {
                      const isCopied = copiedIndex === idx;
                      const isQrShown = qrUrlTarget === url;

                      return (
                        <div
                          key={url}
                          className="flex flex-col gap-2 p-3 bg-neutral-900/60 border border-neutral-800 rounded-xl hover:border-neutral-700 transition"
                        >
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-3 min-w-0">
                              <div className="p-2 bg-neutral-800 rounded-lg text-neutral-400 shrink-0">
                                {type === 'tailscale' || type === 'public' ? (
                                  <Globe className="w-4 h-4 text-cyan-400" />
                                ) : type === 'lan' ? (
                                  <Wifi className="w-4 h-4 text-emerald-400" />
                                ) : (
                                  <Laptop className="w-4 h-4 text-indigo-400" />
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="text-xs font-bold text-white truncate">
                                    {name}
                                  </span>
                                  {type !== 'public' && <span className="text-[10px] px-1.5 rounded bg-neutral-800 text-neutral-400 border border-neutral-700 font-mono uppercase">{type}</span>}
                                </div>
                                <span className="text-xs text-indigo-400 font-mono block truncate select-all">
                                  {url}
                                </span>
                              </div>
                            </div>

                            <div className="flex items-center gap-1.5 shrink-0 ml-2">
                              <button
                                type="button"
                                onClick={() => copyToClipboard(url, idx)}
                                className={`flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-medium transition shrink-0 ${
                                  isCopied
                                    ? 'bg-emerald-600 text-white'
                                    : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-200'
                                }`}
                              >
                                {isCopied ? (
                                  <>
                                    <Check className="w-3.5 h-3.5" />
                                    <span>{t.server.copied}</span>
                                  </>
                                ) : (
                                  <>
                                    <Copy className="w-3.5 h-3.5" />
                                    <span>{t.server.copyLink}</span>
                                  </>
                                )}
                              </button>

                              <button
                                type="button"
                                onClick={() => setQrUrlTarget((prev) => (prev === url ? null : url))}
                                aria-pressed={isQrShown}
                                aria-label={t.gateway.showQrCode}
                                title={t.gateway.showQrCodeTooltip}
                                className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium transition shrink-0 ${
                                  isQrShown
                                    ? 'bg-indigo-600 text-white'
                                    : 'bg-neutral-800 hover:bg-neutral-700 text-neutral-200'
                                }`}
                              >
                                <QrCode className="w-3.5 h-3.5" />
                                <span>QR</span>
                              </button>
                            </div>
                          </div>

                          {isQrShown && qrDataUrl && (
                            <div className="flex justify-center pt-1">
                              <img
                                src={qrDataUrl}
                                alt={t.gateway.qrCodeAlt.replace('{url}', url)}
                                className="h-36 w-36 rounded bg-white p-1 shadow"
                              />
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}
            </div>
          )}

          {/* 情境 3：加入朋友的伺服器 */}
          {mode === 'join_server' && (
            <div className="flex flex-col gap-3 rounded-xl border border-emerald-500/30 bg-emerald-950/20 p-4">
              <div className="flex items-center gap-2 text-xs font-bold text-emerald-200">
                <Tablet className="w-4 h-4" />
                <span>{t.server.tipsTitle}</span>
              </div>
              <div className="text-xs text-neutral-200 whitespace-pre-line leading-relaxed">
                {t.server.tipsDesc}
              </div>
              {onOpenGateway && (
                <div className="pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      onOpenGateway();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-bold text-white transition hover:bg-emerald-500"
                  >
                    <LogIn className="w-3.5 h-3.5" />
                    <span>{t.server.modeJoinAction}</span>
                  </button>
                </div>
              )}
              <div className="flex flex-wrap items-center gap-3 pt-2 text-[10px] text-neutral-400 border-t border-emerald-900/40">
                <span className="flex items-center gap-1">
                  <Laptop className="w-3 h-3 text-neutral-400" /> Windows / Mac / Linux
                </span>
                <span className="flex items-center gap-1">
                  <Tablet className="w-3 h-3 text-neutral-400" /> iPad (Apple Pencil)
                </span>
                <span className="flex items-center gap-1">
                  <Smartphone className="w-3 h-3 text-neutral-400" /> Android (S-Pen) / Phone
                </span>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-neutral-800 bg-neutral-900 flex items-center justify-between">
          {onOpenGateway ? (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenGateway();
              }}
              className="px-3.5 py-1.5 bg-indigo-600/20 text-indigo-300 hover:bg-indigo-600/30 border border-indigo-500/30 font-medium text-xs rounded-xl transition flex items-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>{t.server.switchMode}</span>
            </button>
          ) : <div />}
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 bg-neutral-800 hover:bg-neutral-700 text-white font-medium text-xs rounded-xl transition"
          >
            {t.common.close}
          </button>
        </div>
      </div>
    </div>
  );
};
