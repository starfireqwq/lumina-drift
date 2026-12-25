import { pickable } from '../utils/webApp';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Cpu,
  Download,
  Globe,
  LayoutPanelLeft,
  Package,
  Plus,
  Puzzle,
  RefreshCw,
  Search,
  Server,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Store,
  Terminal,
  Trash2,
  Upload,
  Wrench,
} from 'lucide-react';
import { useI18n } from '../context/I18nContext';
import {
  MAX_PLUGIN_BYTES,
  PLUGIN_LIMITS,
  hasV3Permissions,
  isModernPluginManifest,
  isV3HighRiskPermission,
  parsePlugin,
  resolvePluginDescription,
  resolvePluginName,
  resolvePluginText,
  type PluginManifest,
} from '../plugins/pluginApi';
import { getPluginLabels, getPluginPermissionLabel } from '../plugins/pluginLabels';
import {
  addCommunityIndexSource,
  compareSemver,
  fetchAndVerifyMarketplaceAssetPack,
  fetchAndVerifyMarketplacePlugin,
  getCommunityIndexSources,
  loadMarketplaceCatalog,
  removeCommunityIndexSource,
  toggleCommunityIndexSource,
  type CommunityIndexSource,
  type MarketplaceCategory,
  type MarketplaceEntry,
} from '../plugins/pluginMarketplace';
import {
  AssetPackError,
  getInstalledAssetPacks,
  installAssetPack,
  MAX_INSTALLED_ASSET_PACKS,
  subscribeAssetPacks,
  uninstallAssetPack,
  type CommunityAssetPackManifest,
  type InstalledAssetPackRecord,
} from '../plugins/assetPackStore';
import { installPlugin, removePlugin, setPluginEnabled, type InstalledPlugin } from '../plugins/pluginStore';
import { checkV3RuntimePolicy } from '../plugins/pluginV3Client';
import { AtelierModal, modalButton } from './AtelierModal';

export function PluginManager({
  plugins,
  isCollaborativeRoom = false,
  onOpenV3Console,
  onClose,
}: {
  plugins: InstalledPlugin[];
  isCollaborativeRoom?: boolean;
  onOpenV3Console?: () => void;
  onClose: () => void;
}) {
  const { language, t } = useI18n();
  const strings = getPluginLabels(language);
  const mp = t.pluginMarketplace;
  const v3Policy = checkV3RuntimePolicy(isCollaborativeRoom, true);
  const input = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<'installed' | 'marketplace'>('installed');
  const [pending, setPending] = useState<PluginManifest | null>(null);
  const [pendingSha256, setPendingSha256] = useState<string | null>(null);
  const [pendingAssetPack, setPendingAssetPack] = useState<{ pack: CommunityAssetPackManifest; sha256: string } | null>(null);
  const [installedPacks, setInstalledPacks] = useState<InstalledAssetPackRecord[]>(() => getInstalledAssetPacks());
  const [packBusyId, setPackBusyId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [catalog, setCatalog] = useState<MarketplaceEntry[]>([]);
  const [catalogFromCache, setCatalogFromCache] = useState(false);
  const [catalogErrors, setCatalogErrors] = useState<string[]>([]);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [marketSearch, setMarketSearch] = useState('');
  const [marketCategory, setMarketCategory] = useState<MarketplaceCategory>('all');
  const [sources, setSources] = useState<CommunityIndexSource[]>(() => getCommunityIndexSources());
  const [newSourceUrl, setNewSourceUrl] = useState('');
  const [newSourceLabel, setNewSourceLabel] = useState('');
  const [showSources, setShowSources] = useState(false);
  const replacing = Boolean(pending && plugins.some((plugin) => plugin.manifest.id === pending.id));

  const refreshMarketplace = async (srcList: readonly CommunityIndexSource[] = sources) => {
    setCatalogLoading(true);
    try {
      const res = await loadMarketplaceCatalog(srcList);
      setCatalog(res.items);
      setCatalogFromCache(res.fromCache);
      setCatalogErrors(res.errors);
    } finally {
      setCatalogLoading(false);
    }
  };

  useEffect(() => {
    const sync = () => setInstalledPacks(getInstalledAssetPacks());
    return subscribeAssetPacks(sync);
  }, []);

  useEffect(() => {
    if (tab === 'marketplace' && catalog.length === 0 && !catalogLoading) {
      void refreshMarketplace();
    }
  }, [tab]);

  const filteredCatalog = useMemo(() => {
    const q = marketSearch.trim().toLowerCase();
    return catalog.filter((item) => {
      if (marketCategory !== 'all' && item.category !== marketCategory) return false;
      if (!q) return true;
      const localName = item.i18nName?.[language] ?? item.name;
      const localDesc = item.i18nDescription?.[language] ?? item.description;
      return (
        localName.toLowerCase().includes(q) ||
        localDesc.toLowerCase().includes(q) ||
        item.author.toLowerCase().includes(q) ||
        item.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [catalog, marketCategory, marketSearch, language]);

  const handleStageMarketplaceEntry = async (entry: MarketplaceEntry) => {
    setError('');
    setPending(null);
    setPendingSha256(null);
    setPendingAssetPack(null);
    setVerifyingId(entry.id);
    try {
      if (entry.entryKind === 'asset-pack' || entry.category === 'asset-pack') {
        const { pack, verifiedSha256 } = await fetchAndVerifyMarketplaceAssetPack(entry);
        setPendingAssetPack({ pack, sha256: verifiedSha256 });
      } else {
        const { manifest, verifiedSha256 } = await fetchAndVerifyMarketplacePlugin(entry);
        setPending(manifest);
        setPendingSha256(verifiedSha256);
      }
    } catch (cause) {
      setError(`${mp.verifyFailed} ${cause instanceof Error ? cause.message : ''}`);
    } finally {
      setVerifyingId(null);
    }
  };

  const handleConfirmInstallAssetPack = async () => {
    if (!pendingAssetPack) return;
    setError('');
    setPackBusyId(pendingAssetPack.pack.id);
    try {
      await installAssetPack(pendingAssetPack.pack, pendingAssetPack.sha256);
      setInstalledPacks(getInstalledAssetPacks());
      setPendingAssetPack(null);
    } catch (cause) {
      setError(packFailure(cause));
    } finally {
      setPackBusyId(null);
    }
  };

  const packFailure = (cause: unknown) => {
    const code = cause instanceof AssetPackError ? cause.code : 'storage';
    const reason = code === 'gradientsFull' ? mp.packGradientsFull
      : code === 'tooManyPacks' ? mp.packTooMany.replace('{count}', String(MAX_INSTALLED_ASSET_PACKS))
      : mp.packStorage.replace('{detail}', cause instanceof Error ? cause.message : String(cause));
    return mp.packFailed.replace('{reason}', reason);
  };

  const handleUninstallAssetPack = async (packId: string) => {
    setError('');
    setPackBusyId(packId);
    try {
      await uninstallAssetPack(packId);
      setInstalledPacks(getInstalledAssetPacks());
    } catch (cause) {
      setError(packFailure(cause));
    } finally {
      setPackBusyId(null);
    }
  };

  const handleAddSource = () => {
    setError('');
    try {
      const next = addCommunityIndexSource(newSourceUrl, newSourceLabel);
      setSources(next);
      setNewSourceUrl('');
      setNewSourceLabel('');
      void refreshMarketplace(next);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const importFile = async (file: File) => {
    setError('');
    setPending(null);
    try {
      if (file.size > MAX_PLUGIN_BYTES) {
        throw new Error(`Maximum package size: ${Math.round(MAX_PLUGIN_BYTES / 1024)} KiB.`);
      }
      const header = new Uint8Array(await file.slice(0, 4).arrayBuffer());
      const isZipArchive = header.length >= 2 && header[0] === 0x50 && header[1] === 0x4b;
      if (isZipArchive) {
        setError(`${strings.invalid} ${strings.invalidArchiveHint}`);
        return;
      }
      const rawText = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        setError(`${strings.invalid} ${strings.invalidJsonHint}`);
        return;
      }
      setPending(parsePlugin(parsed));
    } catch (cause) {
      setError(`${strings.invalid} ${cause instanceof Error ? cause.message : ''}`);
    }
  };

  const change = (action: () => void) => {
    setError('');
    try {
      action();
    } catch (cause) {
      setError(`${strings.failed} ${cause instanceof Error ? cause.message : ''}`);
    }
  };

  const renderPermissions = (manifest: PluginManifest) => {
    if (!manifest.permissions.length) {
      return <p className="text-[11px] text-neutral-400">{strings.noPermissions}</p>;
    }
    return (
      <div className="space-y-1.5">
        <div className="flex items-center gap-1 text-[11px] font-medium text-neutral-300">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0 text-cyan-300/80" aria-hidden />
          <span>{strings.scope}</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {manifest.permissions.map((permission) => {
            const detail = getPluginPermissionLabel(language, permission);
            const highRisk = isV3HighRiskPermission(permission);
            return (
              <span
                key={permission}
                title={detail}
                data-plugin-perm={permission}
                data-plugin-high-risk={highRisk ? 'true' : undefined}
                className={`inline-flex max-w-full items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] ${
                  highRisk
                    ? 'border-amber-500/50 bg-amber-950/35 text-amber-100'
                    : 'border-neutral-700/80 bg-neutral-900/80 text-neutral-200'
                }`}
              >
                {highRisk && <ShieldAlert className="h-3 w-3 shrink-0 text-amber-300" aria-hidden />}
                <code className={`font-mono text-[10px] ${highRisk ? 'text-amber-300' : 'text-cyan-300'}`}>
                  {permission}
                </code>
                <span className={`truncate ${highRisk ? 'text-amber-200/80' : 'text-neutral-400'}`}>· {detail}</span>
              </span>
            );
          })}
        </div>
      </div>
    );
  };

  const renderContributions = (manifest: PluginManifest) => {
    const commandNames = manifest.commands.map((c) =>
      'i18nLabel' in c ? resolvePluginText(c.label, c.i18nLabel, language) : c.label,
    );
    const filterNames = isModernPluginManifest(manifest)
      ? manifest.filters.map((f) => resolvePluginText(f.label, f.i18nLabel, language))
      : [];
    const panelNames = isModernPluginManifest(manifest)
      ? manifest.panels.map((p) => resolvePluginText(p.title, p.i18nTitle, language))
      : [];
    const toolNames = isModernPluginManifest(manifest)
      ? (manifest.tools ?? []).map((t) => resolvePluginText(t.label, t.i18nLabel, language))
      : [];
    const bridgeNames = manifest.apiVersion === 3
      ? (manifest.bridgeTools ?? []).map((b) => resolvePluginText(b.label, b.i18nLabel, language))
      : [];
    const mcpNames = manifest.apiVersion === 3
      ? (manifest.mcpClients ?? []).map((m) => resolvePluginText(m.label, m.i18nLabel, language))
      : [];

    if (
      !commandNames.length &&
      !filterNames.length &&
      !panelNames.length &&
      !toolNames.length &&
      !bridgeNames.length &&
      !mcpNames.length
    ) return null;

    return (
      <div className="flex flex-wrap items-center gap-1.5 pt-0.5 text-[11px]">
        <span className="font-medium text-neutral-400">{strings.contributions}:</span>
        {commandNames.length > 0 && (
          <span
            title={commandNames.join(', ')}
            className="inline-flex items-center gap-1 rounded-md border border-indigo-500/30 bg-indigo-500/10 px-2 py-0.5 text-indigo-200"
          >
            <Terminal className="h-3 w-3 shrink-0" aria-hidden />
            <span>{strings.commandsBadge} {commandNames.length}</span>
          </span>
        )}
        {filterNames.length > 0 && (
          <span
            title={filterNames.join(', ')}
            className="inline-flex items-center gap-1 rounded-md border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 text-cyan-200"
          >
            <SlidersHorizontal className="h-3 w-3 shrink-0" aria-hidden />
            <span>{strings.filtersBadge} {filterNames.length}</span>
          </span>
        )}
        {panelNames.length > 0 && (
          <span
            title={panelNames.join(', ')}
            className="inline-flex items-center gap-1 rounded-md border border-fuchsia-500/30 bg-fuchsia-500/10 px-2 py-0.5 text-fuchsia-200"
          >
            <LayoutPanelLeft className="h-3 w-3 shrink-0" aria-hidden />
            <span>{strings.panelsBadge} {panelNames.length}</span>
          </span>
        )}
        {toolNames.length > 0 && (
          <span
            title={toolNames.join(', ')}
            className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-emerald-200"
          >
            <Sparkles className="h-3 w-3 shrink-0" aria-hidden />
            <span>{strings.toolsBadge} {toolNames.length}</span>
          </span>
        )}
        {bridgeNames.length > 0 && (
          <span
            title={bridgeNames.join(', ')}
            className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-amber-200"
          >
            <Wrench className="h-3 w-3 shrink-0" aria-hidden />
            <span>{strings.v3BridgeBadge} {bridgeNames.length}</span>
          </span>
        )}
        {mcpNames.length > 0 && (
          <span
            title={mcpNames.join(', ')}
            className="inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 text-amber-200"
          >
            <Server className="h-3 w-3 shrink-0" aria-hidden />
            <span>{strings.v3McpBadge} {mcpNames.length}</span>
          </span>
        )}
      </div>
    );
  };

  const renderCardHeader = (manifest: PluginManifest, enabled?: boolean) => (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="break-words font-semibold text-neutral-100">
            {resolvePluginName(manifest, language)}
          </span>
          <span className="rounded bg-neutral-800 px-1.5 py-0.5 font-mono text-[10px] text-neutral-300">
            v{manifest.version}
          </span>
          <span
            data-plugin-api-version={manifest.apiVersion}
            className={`rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
              manifest.apiVersion === 3
                ? 'border border-amber-500/50 bg-amber-500/15 text-amber-200'
                : manifest.apiVersion === 2
                  ? 'border border-cyan-500/40 bg-cyan-500/15 text-cyan-200'
                  : 'border border-neutral-700 bg-neutral-800 text-neutral-300'
            }`}
          >
            {strings.apiVersionBadge}{manifest.apiVersion}
          </span>
          {hasV3Permissions(manifest) && (
            <span
              data-plugin-v3-risk-tag="true"
              className="rounded border border-amber-500/45 bg-amber-950/40 px-1.5 py-0.5 text-[10px] font-medium text-amber-200"
            >
              {!v3Policy.allowed
                ? (v3Policy.reason === 'BLOCKED_COLLAB_ROOM' ? strings.v3CollabLocked : strings.v3DesktopOnly)
                : strings.v3HighRiskBadge}
            </span>
          )}
        </div>
        <p className="mt-0.5 break-words text-[11px] text-neutral-400">
          {manifest.author} · <code className="font-mono text-[10px] text-neutral-500">{manifest.id}</code>
        </p>
      </div>
      {enabled !== undefined && (
        <span
          className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${
            enabled
              ? 'border border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
              : 'border border-neutral-700 bg-neutral-800/80 text-neutral-400'
          }`}
        >
          {enabled ? strings.activate : strings.deactivate}
        </span>
      )}
    </div>
  );

  return (
    <AtelierModal
      title={strings.manage.replace(/…$/, '')}
      icon={<Puzzle />}
      onClose={onClose}
      width="lg"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <span className="font-mono text-[11px] text-neutral-500">
            {plugins.length} / {PLUGIN_LIMITS.maxInstalledPlugins}
          </span>
          <button type="button" onClick={onClose} className={modalButton.secondary}>
            {strings.close}
          </button>
        </div>
      }
    >
      <div className="space-y-3">
        {/* Tabs: Installed vs Built-in Marketplace */}
        <div className="flex items-center gap-1 rounded-xl border border-neutral-800 bg-neutral-950/60 p-1" role="tablist">
          <button
            type="button"
            role="tab"
            data-testid="plugin-tab-installed"
            aria-selected={tab === 'installed'}
            onClick={() => setTab('installed')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === 'installed' ? 'bg-indigo-600 text-white shadow' : 'text-neutral-300 hover:bg-neutral-800'
            }`}
          >
            <Puzzle className="h-3.5 w-3.5" />
            <span>{mp.tabInstalled} ({plugins.length})</span>
          </button>
          <button
            type="button"
            role="tab"
            data-testid="plugin-tab-marketplace"
            aria-selected={tab === 'marketplace'}
            onClick={() => setTab('marketplace')}
            className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              tab === 'marketplace' ? 'bg-indigo-600 text-white shadow' : 'text-neutral-300 hover:bg-neutral-800'
            }`}
          >
            <Store className="h-3.5 w-3.5" />
            <span>{mp.tabMarketplace}</span>
          </button>
        </div>

        <input
          ref={input}
          type="file"
          hidden
          accept={pickable('.lumina-plugin,.json,application/json')}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            setPendingSha256(null);
            if (file) void importFile(file);
          }}
        />
        {tab === 'installed' && (
          <div className="flex flex-wrap gap-2">
            <button type="button" className={modalButton.primary} onClick={() => input.current?.click()}>
              <Upload />{strings.import}
            </button>
            {onOpenV3Console && (
              <button
                type="button"
                data-plugin-open-v3-console="true"
                className={modalButton.secondary}
                onClick={onOpenV3Console}
              >
                <Wrench />{strings.v3OpenConsole}
              </button>
            )}
            <a
              href={`${import.meta.env.BASE_URL}plugins/lumina-v3-bridge-demo.lumina-plugin`}
              download
              className={modalButton.secondary}
            >
              <Download />{strings.sampleV3}
            </a>
            <a
              href={`${import.meta.env.BASE_URL}plugins/lumina-motion-atelier.lumina-plugin`}
              download
              className={modalButton.secondary}
            >
              <Download />{strings.sampleV25}
            </a>
            <a
              href={`${import.meta.env.BASE_URL}plugins/lumina-drift-studio-kit.lumina-plugin`}
              download
              className={modalButton.secondary}
            >
              <Download />{strings.sampleV2}
            </a>
            <a
              href={`${import.meta.env.BASE_URL}plugins/studio-tools.lumina-plugin`}
              download
              className={modalButton.secondary}
            >
              <Download />{strings.sample}
            </a>
          </div>
        )}
        {error && <p role="alert" className="break-words text-xs text-rose-300">{error}</p>}
        {pending && (
          <section data-testid="plugin-consent-preview" className="atelier-plugin-sweep space-y-2.5 rounded-xl border border-indigo-500/60 bg-indigo-950/15 p-3">
            {renderCardHeader(pending)}
            {pendingSha256 && (
              <div className="flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-950/35 px-2 py-1 text-[11px] text-emerald-200">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
                <span>{mp.shaVerified}</span>
                <code className="ml-auto font-mono text-[10px] text-emerald-300/90">{pendingSha256.slice(0, 16)}…</code>
              </div>
            )}
            {resolvePluginDescription(pending, language) && (
              <p className="break-words text-xs text-neutral-300">{resolvePluginDescription(pending, language)}</p>
            )}
            {renderContributions(pending)}
            {renderPermissions(pending)}
            <p className="text-[11px] text-neutral-400">
              {replacing ? strings.disabledReplace : strings.disabledInstall}
            </p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="plugin-confirm-install"
                className={modalButton.primary}
                onClick={() =>
                  change(() => {
                    installPlugin(pending);
                    setPending(null);
                    setPendingSha256(null);
                  })
                }
              >
                {replacing ? strings.replace : strings.install}
              </button>
              <button type="button" className={modalButton.secondary} onClick={() => { setPending(null); setPendingSha256(null); }}>
                {strings.cancel}
              </button>
            </div>
          </section>
        )}

        {pendingAssetPack && (
          <section data-testid="asset-pack-consent-preview" className="atelier-plugin-sweep space-y-2.5 rounded-xl border border-emerald-500/60 bg-emerald-950/15 p-3">
            <div className="flex flex-wrap items-center gap-2">
              <Package className="h-4 w-4 text-emerald-300" />
              <strong className="text-xs font-semibold text-neutral-100">
                {pendingAssetPack.pack.i18nName?.[language] ?? pendingAssetPack.pack.name}
              </strong>
              <span className="font-mono text-[10px] text-neutral-400">v{pendingAssetPack.pack.version}</span>
              <span className="rounded border border-emerald-500/40 bg-emerald-950/40 px-1.5 py-0.5 text-[10px] text-emerald-200">
                {mp.assetPackBadge}
              </span>
            </div>
            <div className="flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-950/35 px-2 py-1 text-[11px] text-emerald-200">
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-emerald-400" />
              <span>{mp.shaVerified}</span>
              <code className="ml-auto font-mono text-[10px] text-emerald-300/90">{pendingAssetPack.sha256.slice(0, 16)}…</code>
            </div>
            {(pendingAssetPack.pack.i18nDescription?.[language] ?? pendingAssetPack.pack.description) && (
              <p className="break-words text-xs text-neutral-300">
                {pendingAssetPack.pack.i18nDescription?.[language] ?? pendingAssetPack.pack.description}
              </p>
            )}
            <div className="flex flex-wrap gap-1.5 text-[11px]">
              {pendingAssetPack.pack.brushes.length > 0 && (
                <span className="rounded-md border border-indigo-500/40 bg-indigo-950/40 px-2 py-0.5 text-indigo-200">
                  {mp.packBrushesCount.replace('{count}', String(pendingAssetPack.pack.brushes.length))}
                </span>
              )}
              {pendingAssetPack.pack.palettes.length > 0 && (
                <span className="rounded-md border border-pink-500/40 bg-pink-950/40 px-2 py-0.5 text-pink-200">
                  {mp.packPalettesCount.replace('{count}', String(pendingAssetPack.pack.palettes.length))}
                </span>
              )}
              {pendingAssetPack.pack.gradients.length > 0 && (
                <span className="rounded-md border border-amber-500/40 bg-amber-950/40 px-2 py-0.5 text-amber-200">
                  {mp.packGradientsCount.replace('{count}', String(pendingAssetPack.pack.gradients.length))}
                </span>
              )}
              {pendingAssetPack.pack.paperTextures.length > 0 && (
                <span className="rounded-md border border-cyan-500/40 bg-cyan-950/40 px-2 py-0.5 text-cyan-200">
                  {mp.packPapersCount.replace('{count}', String(pendingAssetPack.pack.paperTextures.length))}
                </span>
              )}
            </div>
            <p className="text-[11px] text-neutral-400">{mp.assetPackConsentNote}</p>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                data-testid="asset-pack-confirm-install"
                disabled={packBusyId === pendingAssetPack.pack.id}
                className={modalButton.primary}
                onClick={() => void handleConfirmInstallAssetPack()}
              >
                {mp.installAssetPack}
              </button>
              <button
                type="button"
                className={modalButton.secondary}
                onClick={() => setPendingAssetPack(null)}
              >
                {strings.cancel}
              </button>
            </div>
          </section>
        )}

        {tab === 'marketplace' && (
          <div data-testid="plugin-marketplace-view" className="space-y-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="flex min-w-[160px] flex-1 items-center gap-1.5 rounded-lg border border-neutral-700/80 bg-neutral-950/70 px-2 py-1">
                <Search className="h-3.5 w-3.5 text-neutral-400" />
                <input
                  type="text"
                  data-testid="marketplace-search"
                  value={marketSearch}
                  onChange={(e) => setMarketSearch(e.target.value)}
                  placeholder={mp.searchPlaceholder}
                  className="w-full bg-transparent text-xs text-neutral-100 placeholder-neutral-500 focus:outline-none"
                />
              </div>
              <button
                type="button"
                data-testid="marketplace-sources-toggle"
                onClick={() => setShowSources((v) => !v)}
                className={modalButton.secondary}
              >
                <Globe className="h-3.5 w-3.5" />
                <span>{mp.communitySources} ({sources.length})</span>
              </button>
              <button
                type="button"
                data-testid="marketplace-refresh"
                disabled={catalogLoading}
                onClick={() => void refreshMarketplace()}
                className={modalButton.secondary}
              >
                <RefreshCw className={`h-3.5 w-3.5 ${catalogLoading ? 'animate-spin' : ''}`} />
                <span>{mp.refresh}</span>
              </button>
            </div>

            {/* Category filter pills */}
            <div className="flex flex-wrap items-center gap-1">
              {(['all', 'shader', 'asset-pack', 'filter', 'tool', 'workflow', 'color', 'bridge'] as MarketplaceCategory[]).map((cat) => (
                <button
                  key={cat}
                  type="button"
                  data-testid={`marketplace-cat-${cat}`}
                  onClick={() => setMarketCategory(cat)}
                  className={`rounded-md border px-2 py-0.5 text-[11px] transition ${
                    marketCategory === cat
                      ? 'border-indigo-400 bg-indigo-600/35 text-indigo-100'
                      : 'border-neutral-800 bg-neutral-900/70 text-neutral-400 hover:text-neutral-200'
                  }`}
                >
                  {mp.categories[cat]}
                </button>
              ))}
              {catalogFromCache && (
                <span className="ml-auto rounded border border-amber-500/40 bg-amber-950/40 px-1.5 py-0.5 text-[10px] text-amber-200">
                  {mp.offlineCacheBadge}
                </span>
              )}
            </div>

            {/* Custom community index URL manager */}
            {showSources && (
              <div data-testid="marketplace-sources-panel" className="space-y-2 rounded-xl border border-neutral-800 bg-neutral-950/70 p-2.5 text-xs">
                <p className="text-[11px] text-neutral-400">{mp.communityHint}</p>
                <div className="flex flex-wrap gap-1.5">
                  <input
                    type="url"
                    data-testid="marketplace-source-url"
                    value={newSourceUrl}
                    onChange={(e) => setNewSourceUrl(e.target.value)}
                    placeholder="https://example.org/lumina-plugins.json"
                    className="atelier-field h-7 min-w-[200px] flex-1 px-2 text-xs"
                  />
                  <input
                    type="text"
                    value={newSourceLabel}
                    onChange={(e) => setNewSourceLabel(e.target.value)}
                    placeholder={mp.sourceLabelPlaceholder}
                    className="atelier-field h-7 w-32 px-2 text-xs"
                  />
                  <button
                    type="button"
                    data-testid="marketplace-source-add"
                    disabled={!newSourceUrl.trim()}
                    onClick={handleAddSource}
                    className={modalButton.primary}
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{mp.addSource}</span>
                  </button>
                </div>
                {sources.length > 0 && (
                  <div className="space-y-1">
                    {sources.map((src) => (
                      <div key={src.url} className="flex items-center gap-2 rounded-lg border border-neutral-800 bg-neutral-900/80 px-2 py-1">
                        <input
                          type="checkbox"
                          checked={src.enabled}
                          onChange={(e) => {
                            const next = toggleCommunityIndexSource(src.url, e.target.checked);
                            setSources(next);
                            void refreshMarketplace(next);
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate font-medium text-neutral-200">{src.label}</div>
                          <div className="truncate font-mono text-[10px] text-neutral-500">{src.url}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            const next = removeCommunityIndexSource(src.url);
                            setSources(next);
                            void refreshMarketplace(next);
                          }}
                          className="atelier-icon-btn h-6 w-6 text-neutral-400 hover:text-rose-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {catalogErrors.length > 0 && (
              <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 px-2.5 py-1.5 text-[11px] text-amber-200">
                {catalogErrors.join(' · ')}
              </div>
            )}

            {filteredCatalog.length === 0 ? (
              <p className="py-4 text-center text-xs text-neutral-400">{mp.emptyCatalog}</p>
            ) : (
              <div className="space-y-2">
                {filteredCatalog.map((entry) => {
                  const isAssetPack = entry.entryKind === 'asset-pack' || entry.category === 'asset-pack';
                  const installedPlugin = !isAssetPack ? plugins.find((p) => p.manifest.id === entry.id) : undefined;
                  const installedPack = isAssetPack ? installedPacks.find((p) => p.manifest.id === entry.id) : undefined;
                  const installedVersion = installedPlugin?.manifest.version ?? installedPack?.manifest.version;
                  const isInstalled = Boolean(installedPlugin || installedPack);
                  const hasUpdate = Boolean(installedVersion && compareSemver(entry.version, installedVersion) > 0);
                  const title = entry.i18nName?.[language] ?? entry.name;
                  const desc = entry.i18nDescription?.[language] ?? entry.description;
                  return (
                    <section
                      key={`${entry.source}:${entry.id}`}
                      data-testid={`marketplace-card-${entry.id}`}
                      className="space-y-2 rounded-xl border border-neutral-800 bg-neutral-900/65 p-3"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <strong className="text-xs font-semibold text-neutral-100">{title}</strong>
                        <span className="font-mono text-[10px] text-neutral-400">v{entry.version}</span>
                        {entry.isGlslShader && (
                          <span className="inline-flex items-center gap-1 rounded border border-fuchsia-500/40 bg-fuchsia-950/35 px-1.5 py-0.5 text-[10px] font-medium text-fuchsia-200">
                            <Cpu className="h-3 w-3" />
                            {mp.glslBadge}
                          </span>
                        )}
                        {isAssetPack && (
                          <span className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-950/35 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200">
                            <Package className="h-3 w-3" />
                            {mp.assetPackBadge}
                          </span>
                        )}
                        {!isAssetPack && (
                          <span className="rounded border border-neutral-700 bg-neutral-800/80 px-1.5 py-0.5 font-mono text-[10px] text-neutral-300">
                            v{entry.apiVersion}
                          </span>
                        )}
                        <span className="rounded border border-cyan-500/30 bg-cyan-950/30 px-1.5 py-0.5 text-[10px] text-cyan-200">
                          {entry.source === 'official' ? mp.officialBadge : mp.communityBadge}
                        </span>
                        <span className="ml-auto font-mono text-[10px] text-neutral-500" title={`SHA-256: ${entry.sha256}`}>
                          SHA256:{entry.sha256.slice(0, 8)}
                        </span>
                      </div>
                      {desc && <p className="text-xs text-neutral-300">{desc}</p>}
                      {isAssetPack && entry.assetSummary && (
                        <div className="flex flex-wrap gap-1.5 text-[10px]">
                          {entry.assetSummary.brushes > 0 && (
                            <span className="rounded border border-indigo-500/30 bg-indigo-950/30 px-1.5 py-0.5 text-indigo-200">
                              {mp.packBrushesCount.replace('{count}', String(entry.assetSummary.brushes))}
                            </span>
                          )}
                          {entry.assetSummary.palettes > 0 && (
                            <span className="rounded border border-pink-500/30 bg-pink-950/30 px-1.5 py-0.5 text-pink-200">
                              {mp.packPalettesCount.replace('{count}', String(entry.assetSummary.palettes))}
                            </span>
                          )}
                          {entry.assetSummary.gradients > 0 && (
                            <span className="rounded border border-amber-500/30 bg-amber-950/30 px-1.5 py-0.5 text-amber-200">
                              {mp.packGradientsCount.replace('{count}', String(entry.assetSummary.gradients))}
                            </span>
                          )}
                          {entry.assetSummary.paperTextures > 0 && (
                            <span className="rounded border border-cyan-500/30 bg-cyan-950/30 px-1.5 py-0.5 text-cyan-200">
                              {mp.packPapersCount.replace('{count}', String(entry.assetSummary.paperTextures))}
                            </span>
                          )}
                        </div>
                      )}
                      <div className="flex flex-wrap items-center gap-1.5 text-[10px] text-neutral-400">
                        <span>{entry.author}</span>
                        {entry.permissions.map((perm) => (
                          <code key={perm} className="rounded border border-neutral-800 bg-neutral-950/80 px-1.5 py-0.5 text-cyan-300">
                            {perm}
                          </code>
                        ))}
                        <div className="ml-auto flex items-center gap-1.5">
                          {isInstalled && !hasUpdate ? (
                            <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-950/35 px-2 py-1 text-[11px] text-emerald-300">
                              <CheckCircle2 className="h-3 w-3" />
                              {mp.installedBadge}
                            </span>
                          ) : (
                            <button
                              type="button"
                              data-testid={`marketplace-install-${entry.id}`}
                              disabled={verifyingId === entry.id}
                              onClick={() => void handleStageMarketplaceEntry(entry)}
                              className={modalButton.primary}
                            >
                              {verifyingId === entry.id
                                ? mp.verifying
                                : hasUpdate
                                  ? `${mp.updateBtn} (v${installedVersion} → v${entry.version})`
                                  : mp.reviewAndInstall}
                            </button>
                          )}
                        </div>
                      </div>
                    </section>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {tab === 'installed' && plugins.length === 0 && installedPacks.length === 0 && !pending && !pendingAssetPack && (
          <p className="py-3 text-neutral-400">{strings.empty}</p>
        )}
        {tab === 'installed' && installedPacks.length > 0 && (
          <div data-testid="installed-asset-packs-section" className="space-y-2">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-300">
              <Package className="h-3.5 w-3.5" />
              <span>{mp.installedAssetPacksHeading} ({installedPacks.length})</span>
            </div>
            {installedPacks.map((rec) => (
              <section
                key={rec.manifest.id}
                data-testid={`installed-asset-pack-${rec.manifest.id}`}
                className="space-y-2 rounded-xl border border-emerald-500/35 bg-neutral-900/70 p-3"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="text-xs font-semibold text-neutral-100">
                    {rec.manifest.i18nName?.[language] ?? rec.manifest.name}
                  </strong>
                  <span className="font-mono text-[10px] text-neutral-400">v{rec.manifest.version}</span>
                  <span className="rounded border border-emerald-500/40 bg-emerald-950/40 px-1.5 py-0.5 text-[10px] text-emerald-200">
                    {mp.assetPackBadge}
                  </span>
                  <span className="ml-auto font-mono text-[10px] text-neutral-500">
                    SHA256:{rec.sha256.slice(0, 8)}
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5 text-[10px]">
                  {rec.installedBrushIds.length > 0 && (
                    <span className="rounded border border-indigo-500/30 bg-indigo-950/30 px-1.5 py-0.5 text-indigo-200">
                      {mp.packBrushesCount.replace('{count}', String(rec.installedBrushIds.length))}
                    </span>
                  )}
                  {rec.installedPaletteIds.length > 0 && (
                    <span className="rounded border border-pink-500/30 bg-pink-950/30 px-1.5 py-0.5 text-pink-200">
                      {mp.packPalettesCount.replace('{count}', String(rec.installedPaletteIds.length))}
                    </span>
                  )}
                  {rec.installedGradientIds.length > 0 && (
                    <span className="rounded border border-amber-500/30 bg-amber-950/30 px-1.5 py-0.5 text-amber-200">
                      {mp.packGradientsCount.replace('{count}', String(rec.installedGradientIds.length))}
                    </span>
                  )}
                  {rec.installedPaperTextureIds.length > 0 && (
                    <span className="rounded border border-cyan-500/30 bg-cyan-950/30 px-1.5 py-0.5 text-cyan-200">
                      {mp.packPapersCount.replace('{count}', String(rec.installedPaperTextureIds.length))}
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap gap-2 pt-0.5">
                  <button
                    type="button"
                    data-testid={`asset-pack-uninstall-${rec.manifest.id}`}
                    disabled={packBusyId === rec.manifest.id}
                    className={modalButton.danger}
                    onClick={() => void handleUninstallAssetPack(rec.manifest.id)}
                  >
                    {mp.cleanUninstallPack}
                  </button>
                </div>
              </section>
            ))}
          </div>
        )}
        {tab === 'installed' && plugins.map(({ manifest, enabled }) => (
          <section
            key={manifest.id}
            data-plugin-card={manifest.id}
            className={`atelier-plugin-sweep space-y-2.5 rounded-xl border p-3 transition-colors ${
              enabled
                ? 'border-cyan-500/40 bg-neutral-900/75'
                : 'border-neutral-700/70 bg-neutral-900/45'
            }`}
          >
            {renderCardHeader(manifest, enabled)}
            {resolvePluginDescription(manifest, language) && (
              <p className="break-words text-xs text-neutral-300">{resolvePluginDescription(manifest, language)}</p>
            )}
            {renderContributions(manifest)}
            {renderPermissions(manifest)}
            <div className="flex flex-wrap gap-2 pt-0.5">
              <button
                type="button"
                data-plugin-toggle={manifest.id}
                className={enabled ? modalButton.secondary : modalButton.primary}
                onClick={() => change(() => setPluginEnabled(manifest.id, !enabled))}
              >
                {enabled ? strings.deactivate : strings.activate}
              </button>
              <button
                type="button"
                data-plugin-remove={manifest.id}
                className={modalButton.secondary}
                onClick={() => change(() => removePlugin(manifest.id))}
              >
                {strings.remove}
              </button>
            </div>
          </section>
        ))}
      </div>
    </AtelierModal>
  );
}
