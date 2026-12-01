import React, { useEffect, useId, useState } from 'react';
import { BookOpen, Check, Cloud, Copy, Info, Laptop, LifeBuoy, Network, Smartphone, Wifi } from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import { ApiService } from '../services/api';
import { detectConstrainedDevice } from '../engine/gpuProfile';
import { AtelierModal, modalButton } from './AtelierModal';

type Way = 'p2p' | 'lan' | 'vpn' | 'tunnel';

const WAYS: Way[] = ['p2p', 'lan', 'vpn', 'tunnel'];
const ICONS: Record<Way, React.FC<{ className?: string }>> = {
  p2p: Smartphone,
  lan: Wifi,
  vpn: Network,
  tunnel: Cloud,
};

interface NetAddress { name: string; address: string; type: 'lan' | 'tailscale' | 'local' }

/** Tailscale, ZeroTier One, Radmin VPN…: an address on a virtual LAN rather than the Wi-Fi */
const isVirtual = (a: NetAddress) => a.type === 'tailscale' || /tailscale|zerotier|radmin|vpn/i.test(a.name);

const isLocalHost = (host: string) =>
  host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';

/** Addresses friends can reach on this computer, ready to paste into their browser. */
function useThisComputersAddresses(enabled: boolean) {
  const [list, setList] = useState<Array<NetAddress & { url: string }>>([]);
  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const desktop = (window as any).atelierDesktop;
    const server = (ApiService.getServerUrl() || (ApiService.isDesktopEnv() ? 'http://127.0.0.1:3000' : window.location.origin)).replace(/\/+$/, '');
    const port = (() => {
      try { const p = new URL(server).port; return p ? `:${p}` : ''; } catch { return ':3000'; }
    })();
    (async () => {
      try {
        const raw: NetAddress[] = desktop?.server?.getNetworkAddresses
          ? await desktop.server.getNetworkAddresses()
          : (await ApiService.getServerNetwork()).addresses;
        if (!alive || !Array.isArray(raw)) return;
        setList(raw.filter((a) => a.type !== 'local' && !isLocalHost(a.address)).map((a) => ({ ...a, url: `http://${a.address}${port}` })));
      } catch {
        // No addresses to show: the steps still say where to find them
      }
    })();
    return () => { alive = false; };
  }, [enabled]);
  return list;
}

/**
 * 聯機教學（v1.5.7 Phase 2.5.1 防呆改寫）：
 * 最上方明確分流：
 * 1. 純手機免伺服器快速開房（WebRTC P2P 房間碼／離線邀請碼）
 * 2. 自架／電腦當主機（同 Wi-Fi、虛擬區網 Tailscale/ZeroTier、公開連結 — 明確標註僅限電腦桌面版或已部署伺服器當主機）
 * 3. 加入朋友的伺服器（網址／QR／常見排錯）
 */
export default function ConnectGuideModal({ onClose, onOpenHelp }: { onClose: () => void; onOpenHelp?: (query: string) => void }) {
  const { t } = useI18n();
  const g = t.connectGuide;
  const baseId = useId();

  const isDesktopHost = typeof window !== 'undefined' && Boolean((window as any).atelierDesktop?.server);
  const isAndroid = typeof window !== 'undefined' && Boolean((window as any).atelierMobile?.isAndroid);
  const isMobileClient = isAndroid || (!isDesktopHost && detectConstrainedDevice().isMobileOrTablet);

  const [way, setWay] = useState<Way>(() => (isMobileClient ? 'p2p' : 'p2p'));
  const [copied, setCopied] = useState<string | null>(null);
  const addresses = useThisComputersAddresses(!isMobileClient);
  const shown = addresses.filter((a) => (way === 'vpn' ? isVirtual(a) : way === 'lan' ? !isVirtual(a) : false));

  const copy = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      const field = document.createElement('textarea');
      field.value = url;
      document.body.appendChild(field);
      field.select();
      try { document.execCommand('copy'); } catch { /* nothing more to try */ }
      field.remove();
    }
    setCopied(url);
    window.setTimeout(() => setCopied((c) => (c === url ? null : c)), 1600);
  };

  const steps: string[] =
    way === 'p2p'
      ? [g.p2p.s1, g.p2p.s2, g.p2p.s3]
      : way === 'lan'
        ? [g.lan.s1, g.lan.s2, g.lan.s3]
        : way === 'vpn'
          ? [g.vpn.s1, g.vpn.s2, g.vpn.s3]
          : [g.tunnel.s1, g.tunnel.s2, g.tunnel.s3];
  const intro =
    way === 'p2p'
      ? g.p2p.intro
      : way === 'vpn'
        ? g.vpn.intro
        : way === 'tunnel'
          ? g.tunnel.intro
          : g.lan.intro;

  const tabs = (
    <div role="tablist" aria-label={g.tabsAria} className="grid shrink-0 grid-cols-2 sm:grid-cols-4 gap-1 border-b border-neutral-800 px-3 py-2"
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
        e.preventDefault();
        const next = WAYS[(WAYS.indexOf(way) + (e.key === 'ArrowRight' ? 1 : WAYS.length - 1)) % WAYS.length];
        setWay(next);
        document.getElementById(`${baseId}-tab-${next}`)?.focus();
      }}>
      {WAYS.map((w) => {
        const Icon = ICONS[w];
        const selected = w === way;
        return (
          <button key={w} id={`${baseId}-tab-${w}`} type="button" role="tab" aria-selected={selected} aria-controls={`${baseId}-panel`}
            tabIndex={selected ? 0 : -1} onClick={() => setWay(w)}
            className={`atelier-guide-tab flex min-w-0 flex-col items-center gap-0.5 rounded-lg px-1.5 py-2 text-center transition ${
              selected ? 'bg-indigo-500/15 text-white ring-1 ring-indigo-400/50' : 'text-neutral-300 hover:bg-neutral-800'}`}>
            <Icon className={`h-4 w-4 ${selected ? 'text-cyan-300' : 'text-neutral-400'}`} />
            <span className="text-xs font-semibold leading-tight">{g.tabs[w]}</span>
            <span className="text-[10px] leading-tight text-neutral-400">{g.badges[w]}</span>
          </button>
        );
      })}
    </div>
  );

  return (
    <AtelierModal title={g.title} subtitle={g.subtitle} icon={<Network />} onClose={onClose} width="lg" toolbar={tabs}
      footer={(
        <>
          {onOpenHelp && (
            <button type="button" className={`${modalButton.secondary} mr-auto inline-flex items-center gap-1.5`} onClick={() => onOpenHelp(g.helpQuery)}>
              <BookOpen className="h-3.5 w-3.5" />{g.moreHelp}
            </button>
          )}
          <button type="button" className={modalButton.primary} onClick={onClose}>{g.done}</button>
        </>
      )}>
      <div key={way} id={`${baseId}-panel`} role="tabpanel" aria-labelledby={`${baseId}-tab-${way}`} className="space-y-3">
        {/* Phase 2.5.1: 頂部三情境防呆分流速覽 */}
        <div className="rounded-xl border border-cyan-500/30 bg-cyan-950/20 p-3 space-y-1.5">
          <div className="flex items-center gap-1.5 text-xs font-bold text-cyan-200">
            <Info className="h-3.5 w-3.5 shrink-0" />
            <span>{g.quickSplitTitle}</span>
          </div>
          <ul className="space-y-1 text-[11px] leading-relaxed text-neutral-200">
            <li>• <strong className="text-cyan-200">{g.quickSplitP2PLabel}</strong>：{g.quickSplitP2PDesc}</li>
            <li>• <strong className="text-indigo-200">{g.quickSplitHostLabel}</strong>：{g.quickSplitHostDesc}</li>
            <li>• <strong className="text-emerald-200">{g.quickSplitJoinLabel}</strong>：{g.quickSplitJoinDesc}</li>
          </ul>
        </div>

        {/* 非 P2P 分頁時明確標註「僅限電腦當主機」防呆提醒 */}
        {way !== 'p2p' && (
          <div className="flex items-start gap-2 rounded-lg border border-amber-400/35 bg-amber-500/10 px-3 py-2 text-[11px] leading-relaxed text-amber-100">
            <Laptop className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
            <span>{g.desktopHostWarning}</span>
          </div>
        )}

        {intro && <p className="atelier-guide-step leading-relaxed text-neutral-300">{intro}</p>}
        <ol className="space-y-2">
          {steps.map((step, i) => (
            <li key={i} className="atelier-guide-step flex gap-2.5 leading-relaxed text-neutral-200" style={{ '--i': i + 1 } as React.CSSProperties}>
              <span aria-hidden className="mt-px flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-indigo-500/25 text-[11px] font-bold text-indigo-200">{i + 1}</span>
              <span className="min-w-0">{step}</span>
            </li>
          ))}
        </ol>

        {way === 'p2p' && (
          <p className="atelier-guide-step rounded-lg border border-cyan-400/30 bg-cyan-500/10 px-3 py-2 text-[11px] leading-relaxed text-cyan-50" style={{ '--i': 4 } as React.CSSProperties}>
            {g.p2p.note}
          </p>
        )}

        {way === 'vpn' && (
          <div className="atelier-guide-step space-y-1.5" style={{ '--i': 4 } as React.CSSProperties}>
            <p className="flex gap-2 rounded-lg border border-cyan-400/30 bg-cyan-500/10 px-3 py-2 leading-relaxed text-cyan-50">
              <Smartphone className="mt-0.5 h-4 w-4 shrink-0 text-cyan-300" /><span className="min-w-0">{g.vpn.phone}</span>
            </p>
            <p className="px-1 text-[11px] text-neutral-400">{g.vpn.pcAlt}</p>
          </div>
        )}
        {way === 'tunnel' && (
          <p className="atelier-guide-step rounded-lg border border-neutral-800 bg-neutral-950/40 px-3 py-2 text-[11px] leading-relaxed text-neutral-400" style={{ '--i': 4 } as React.CSSProperties}>
            {g.tunnel.note}
          </p>
        )}

        {shown.length > 0 && (
          <div className="atelier-guide-step rounded-lg border border-neutral-800 bg-neutral-950/40 p-2" style={{ '--i': 5 } as React.CSSProperties}>
            <div className="mb-1 px-1 text-[11px] font-semibold text-neutral-300">{g.addressesTitle}</div>
            <ul className="space-y-1">
              {shown.map((a) => (
                <li key={a.url} className="flex items-center gap-2 rounded-md px-1 py-0.5">
                  <span className="min-w-0 flex-1">
                    <span className="block break-all font-mono text-[12px] text-neutral-100">{a.url}</span>
                    <span className="block truncate text-[10px] text-neutral-500" title={a.name}>{a.type === 'tailscale' ? 'Tailscale' : a.name}</span>
                  </span>
                  <button type="button" onClick={() => void copy(a.url)} aria-label={`${g.copy} ${a.url}`}
                    className="atelier-icon-btn h-7 shrink-0 gap-1 px-2 text-[11px]">
                    {copied === a.url ? <Check className="h-3.5 w-3.5 text-emerald-300" /> : <Copy className="h-3.5 w-3.5" />}
                    <span>{copied === a.url ? g.copied : g.copy}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <details className="atelier-guide-step group rounded-lg border border-neutral-800 bg-neutral-950/30" style={{ '--i': 6 } as React.CSSProperties}>
          <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-xs font-semibold text-amber-200">
            <LifeBuoy className="h-4 w-4 shrink-0" />{g.troubleTitle}
          </summary>
          <ul className="list-disc space-y-1 px-3 pb-3 pl-8 leading-relaxed text-neutral-300">
            <li>{g.trouble.p2pNat}</li>
            <li>{g.trouble.firewall}</li>
            <li>{g.trouble.same}</li>
            <li>{g.trouble.port}</li>
            <li>{g.trouble.blocked}</li>
          </ul>
        </details>
      </div>
    </AtelierModal>
  );
}
