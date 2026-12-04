import React, { useEffect, useMemo, useState } from 'react';
import {
  Database,
  Download,
  ExternalLink,
  Trash2,
  SlidersHorizontal,
  ArrowUpDown,
  AlertTriangle,
  Check,
  X,
  HardDrive,
  Smartphone,
  RefreshCw,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
} from 'recharts';
import { cn } from '../lib/utils';
import firebaseConfig from '../../firebase-applet-config.json';
import { dataService } from '../services/dataService';
import { TechnicianConnectionStatus } from '../types';
import {
  usageTelemetry,
  formatBytes,
  getCollectionDisplayName,
  getLocalDateKey,
  CollectionUsageStats,
  QuotaReferenceLimits,
  TelemetryOperation,
} from '../services/usageTelemetry';

type PeriodOption = 1 | 7 | 30;
type ChartMode = 'operations' | 'traffic';
type EventFilter = 'all' | 'heavy' | 'images' | 'writes' | 'cache';
type SortColumn = 'reads' | 'writes' | 'queries' | 'cacheHits' | 'totalBytes' | 'imageBytes' | 'latency';

const OPERATION_LABELS: Record<TelemetryOperation, string> = {
  read_query: 'Consulta (Lista)',
  read_doc: 'Leitura (Doc)',
  read_count: 'Contagem (Count)',
  listener: 'Tempo Real (Listener)',
  write_add: 'Criação (Add)',
  write_set: 'Gravação (Set)',
  write_update: 'Atualização (Update)',
  write_batch: 'Lote (Batch)',
  delete: 'Exclusão',
  cache_hit: 'Cache Local',
};

function formatNumber(n: number): string {
  return new Intl.NumberFormat('pt-BR').format(Math.round(n || 0));
}

function formatDateShort(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  return `${parts[2]}/${parts[1]}`;
}

function formatTime(ts: number): string {
  try {
    return new Date(ts).toLocaleTimeString('pt-BR', {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  } catch {
    return '--:--:--';
  }
}

function getThresholdStatus(pct: number): { label: string; barClass: string; textClass: string } {
  if (pct >= 85) {
    return { label: 'Crítico', barClass: 'bg-red-600', textClass: 'text-red-700' };
  }
  if (pct >= 60) {
    return { label: 'Atenção', barClass: 'bg-amber-500', textClass: 'text-amber-700' };
  }
  return { label: 'Normal', barClass: 'bg-emerald-600', textClass: 'text-emerald-700' };
}

export default function UsageSettingsView() {
  const [tick, setTick] = useState(0);
  const [period, setPeriod] = useState<PeriodOption>(1);
  const [chartMode, setChartMode] = useState<ChartMode>('operations');
  const [eventFilter, setEventFilter] = useState<EventFilter>('all');
  const [collectionSearch, setCollectionSearch] = useState('');
  const [sortColumn, setSortColumn] = useState<SortColumn>('reads');
  const [sortAsc, setSortAsc] = useState(false);

  const [isEditingLimits, setIsEditingLimits] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);

  // Dispositivos externos (técnicos em campo) — leitura leve sob demanda com cache de 2 min
  const [fieldStatuses, setFieldStatuses] = useState<TechnicianConnectionStatus[]>([]);
  const [loadingField, setLoadingField] = useState(false);
  const [fieldLoadedOnce, setFieldLoadedOnce] = useState(false);
  const [fieldLastSyncAt, setFieldLastSyncAt] = useState<number | null>(null);
  const [fieldOnlyToday, setFieldOnlyToday] = useState(true);

  const savedLimits = usageTelemetry.getLimits();
  const [draftLimits, setDraftLimits] = useState<QuotaReferenceLimits>(savedLimits);

  // Atualiza automaticamente em tempo real sempre que qualquer operação ocorre nesta sessão
  useEffect(() => {
    return usageTelemetry.subscribe(() => {
      setTick(t => t + 1);
    });
  }, []);

  const loadFieldDevices = async (forceRefresh = false) => {
    setLoadingField(true);
    try {
      const list = await dataService.getTechnicianConnectionStatuses(forceRefresh);
      setFieldStatuses(Array.isArray(list) ? list : []);
      setFieldLoadedOnce(true);
      setFieldLastSyncAt(Date.now());
    } catch {
      // Mantém lista anterior em caso de falha transitória
    } finally {
      setLoadingField(false);
    }
  };

  useEffect(() => {
    loadFieldDevices(false);
  }, []);

  const aggregated = useMemo(() => usageTelemetry.getAggregatedRange(period), [period, tick]);
  const today = usageTelemetry.getTodayRecord();
  const todayKey = getLocalDateKey();
  const limits = usageTelemetry.getLimits();
  const sessionEvents = usageTelemetry.getSessionEvents();

  // Deduplica técnicos (pois o heartbeat pode gravar réplica pelo PIN) e ordena por maior consumo
  const fieldDevices = useMemo(() => {
    const byTech = new Map<string, TechnicianConnectionStatus>();

    for (const item of fieldStatuses) {
      if (!item) continue;
      const key = String(item.technicianName || item.technicianId || '')
        .trim()
        .toUpperCase();
      if (!key) continue;

      const existing = byTech.get(key);
      if (!existing) {
        byTech.set(key, item);
        continue;
      }

      const existingHasToday = existing.dailyUsage?.date === todayKey;
      const itemHasToday = item.dailyUsage?.date === todayKey;

      if (itemHasToday && !existingHasToday) {
        byTech.set(key, item);
      } else if (itemHasToday === existingHasToday) {
        const existingOps = (existing.dailyUsage?.reads || 0) + (existing.dailyUsage?.writes || 0);
        const itemOps = (item.dailyUsage?.reads || 0) + (item.dailyUsage?.writes || 0);
        const existingSeen = existing.lastSeenAt ? new Date(existing.lastSeenAt).getTime() : 0;
        const itemSeen = item.lastSeenAt ? new Date(item.lastSeenAt).getTime() : 0;
        if (itemOps > existingOps || (itemOps === existingOps && itemSeen > existingSeen)) {
          byTech.set(key, item);
        }
      }
    }

    const list = Array.from(byTech.values());
    list.sort((a, b) => {
      const aToday = a.dailyUsage?.date === todayKey ? 1 : 0;
      const bToday = b.dailyUsage?.date === todayKey ? 1 : 0;
      if (bToday !== aToday) return bToday - aToday;
      const aWeight = (a.dailyUsage?.reads || 0) + (a.dailyUsage?.writes || 0);
      const bWeight = (b.dailyUsage?.reads || 0) + (b.dailyUsage?.writes || 0);
      if (bWeight !== aWeight) return bWeight - aWeight;
      return String(b.lastSeenAt || '').localeCompare(String(a.lastSeenAt || ''));
    });

    return list;
  }, [fieldStatuses, todayKey]);

  const fieldSummaryToday = useMemo(() => {
    let devicesReportingToday = 0;
    let onlineNow = 0;
    let reads = 0;
    let writes = 0;
    let deletes = 0;
    let cacheHits = 0;
    let queries = 0;
    let docBytes = 0;
    let imageBytes = 0;
    const nowMs = Date.now();

    for (const dev of fieldDevices) {
      const lastSeenMs = dev.lastSeenAt ? new Date(dev.lastSeenAt).getTime() : 0;
      const isRecentlyOnline = Boolean(dev.isOnline && lastSeenMs > 0 && nowMs - lastSeenMs < 5 * 60 * 1000);
      if (isRecentlyOnline) onlineNow += 1;

      if (dev.dailyUsage && dev.dailyUsage.date === todayKey) {
        devicesReportingToday += 1;
        reads += dev.dailyUsage.reads || 0;
        writes += dev.dailyUsage.writes || 0;
        deletes += dev.dailyUsage.deletes || 0;
        cacheHits += dev.dailyUsage.cacheHits || 0;
        queries += dev.dailyUsage.queries || 0;
        docBytes += dev.dailyUsage.docBytes || 0;
        imageBytes += dev.dailyUsage.imageBytes || 0;
      }
    }

    const totalBytes = docBytes + imageBytes;
    const totalReqs = queries + cacheHits;
    const cacheRate = totalReqs > 0 ? (cacheHits / totalReqs) * 100 : 0;

    return {
      totalDevices: fieldDevices.length,
      devicesReportingToday,
      onlineNow,
      reads,
      writes,
      deletes,
      cacheHits,
      cacheRate,
      docBytes,
      imageBytes,
      totalBytes,
    };
  }, [fieldDevices, todayKey]);

  const visibleFieldDevices = useMemo(() => {
    if (!fieldOnlyToday) return fieldDevices;
    return fieldDevices.filter(d => d.dailyUsage?.date === todayKey);
  }, [fieldDevices, fieldOnlyToday, todayKey]);

  const todayTotalBytes =
    today.docBytesRead + today.imageBytesRead + today.docBytesWritten + today.imageBytesWritten;
  const todayTrafficMB = todayTotalBytes / (1024 * 1024);

  const readsPct = limits.dailyReads > 0 ? Math.min(100, (today.reads / limits.dailyReads) * 100) : 0;
  const writesPct = limits.dailyWrites > 0 ? Math.min(100, (today.writes / limits.dailyWrites) * 100) : 0;
  const deletesPct = limits.dailyDeletes > 0 ? Math.min(100, (today.deletes / limits.dailyDeletes) * 100) : 0;
  const trafficPct = limits.dailyTrafficMB > 0 ? Math.min(100, (todayTrafficMB / limits.dailyTrafficMB) * 100) : 0;

  // Dados para o gráfico principal (por hora quando Hoje, por dia quando 7 ou 30 dias)
  const chartData = useMemo(() => {
    if (period === 1) {
      const hours: {
        label: string;
        reads: number;
        writes: number;
        deletes: number;
        docKB: number;
        imageKB: number;
      }[] = [];
      for (let h = 0; h < 24; h++) {
        const b = today.byHour[String(h)];
        hours.push({
          label: `${String(h).padStart(2, '0')}h`,
          reads: b?.reads || 0,
          writes: b?.writes || 0,
          deletes: b?.deletes || 0,
          docKB: Number(((b?.docBytes || 0) / 1024).toFixed(1)),
          imageKB: Number(((b?.imageBytes || 0) / 1024).toFixed(1)),
        });
      }
      return hours;
    }

    return aggregated.days.map(day => ({
      label: formatDateShort(day.date),
      reads: day.reads,
      writes: day.writes,
      deletes: day.deletes,
      docKB: Number(((day.docBytesRead + day.docBytesWritten) / 1024).toFixed(1)),
      imageKB: Number(((day.imageBytesRead + day.imageBytesWritten) / 1024).toFixed(1)),
    }));
  }, [period, today, aggregated.days]);

  // Top 5 coleções por volume de operações + tráfego
  const topCollections = useMemo(() => {
    const list = [...aggregated.collections];
    list.sort((a, b) => {
      if (chartMode === 'traffic') {
        const bTot = b.docBytesRead + b.imageBytesRead + b.docBytesWritten + b.imageBytesWritten;
        const aTot = a.docBytesRead + a.imageBytesRead + a.docBytesWritten + a.imageBytesWritten;
        return bTot - aTot;
      }
      return (b.reads + b.writes + b.deletes) - (a.reads + a.writes + a.deletes);
    });
    return list.slice(0, 6);
  }, [aggregated.collections, chartMode]);

  const topMaxValue = useMemo(() => {
    if (topCollections.length === 0) return 1;
    const first = topCollections[0];
    if (chartMode === 'traffic') {
      return Math.max(
        1,
        first.docBytesRead + first.imageBytesRead + first.docBytesWritten + first.imageBytesWritten
      );
    }
    return Math.max(1, first.reads + first.writes + first.deletes);
  }, [topCollections, chartMode]);

  // Tabela detalhada por coleção (filtrável e ordenável)
  const sortedCollections = useMemo(() => {
    const q = collectionSearch.trim().toLowerCase();
    const filtered = aggregated.collections.filter(col => {
      if (!q) return true;
      return (
        col.collection.toLowerCase().includes(q) ||
        getCollectionDisplayName(col.collection).toLowerCase().includes(q)
      );
    });

    const getVal = (c: CollectionUsageStats): number => {
      switch (sortColumn) {
        case 'reads':
          return c.reads;
        case 'writes':
          return c.writes + c.deletes;
        case 'queries':
          return c.queries;
        case 'cacheHits':
          return c.cacheHits;
        case 'totalBytes':
          return c.docBytesRead + c.imageBytesRead + c.docBytesWritten + c.imageBytesWritten;
        case 'imageBytes':
          return c.imageBytesRead + c.imageBytesWritten;
        case 'latency':
          return c.latencySamples > 0 ? c.totalLatencyMs / c.latencySamples : 0;
        default:
          return c.reads;
      }
    };

    return filtered.sort((a, b) => {
      const diff = getVal(b) - getVal(a);
      return sortAsc ? -diff : diff;
    });
  }, [aggregated.collections, collectionSearch, sortColumn, sortAsc]);

  // Log filtrado da sessão atual
  const filteredEvents = useMemo(() => {
    return sessionEvents.filter(ev => {
      if (eventFilter === 'all') return true;
      if (eventFilter === 'cache') return ev.source === 'cache';
      if (eventFilter === 'writes') {
        return ev.operation.startsWith('write_') || ev.operation === 'delete';
      }
      if (eventFilter === 'images') return ev.imageBytes > 0;
      if (eventFilter === 'heavy') {
        return ev.source === 'server' && (ev.billedUnits >= 30 || ev.docBytes + ev.imageBytes >= 50 * 1024);
      }
      return true;
    });
  }, [sessionEvents, eventFilter]);

  const handleSort = (col: SortColumn) => {
    if (sortColumn === col) {
      setSortAsc(prev => !prev);
    } else {
      setSortColumn(col);
      setSortAsc(false);
    }
  };

  const handleExportCsv = () => {
    const externalCsvRows = fieldDevices
      .filter(d => Boolean(d.dailyUsage))
      .map(d => ({
        technicianName: d.technicianName || d.technicianId,
        date: d.dailyUsage!.date,
        queries: d.dailyUsage!.queries || 0,
        reads: d.dailyUsage!.reads || 0,
        writes: d.dailyUsage!.writes || 0,
        deletes: d.dailyUsage!.deletes || 0,
        cacheHits: d.dailyUsage!.cacheHits || 0,
        docBytes: d.dailyUsage!.docBytes || 0,
        imageBytes: d.dailyUsage!.imageBytes || 0,
        avgLatencyMs: d.dailyUsage!.avgLatencyMs || 0,
      }));

    const csv = usageTelemetry.buildCsvExport(period, externalCsvRows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const dateStamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = `consumo_banco_${period}d_${dateStamp}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const handleSaveLimits = () => {
    usageTelemetry.updateLimits(draftLimits);
    setIsEditingLimits(false);
  };

  const handleConfirmClear = () => {
    usageTelemetry.clearAll();
    setConfirmClear(false);
  };

  const imageSharePct =
    aggregated.totalBytes > 0 ? Math.round((aggregated.totalImageBytes / aggregated.totalBytes) * 100) : 0;

  const firebaseConsoleUrl = `https://console.firebase.google.com/project/${firebaseConfig.projectId}/firestore/databases/${firebaseConfig.firestoreDatabaseId}/usage`;

  const periodLabel = period === 1 ? 'Hoje' : `Últimos ${period} dias`;

  return (
    <div className="space-y-6 pb-8">
      {/* Cabeçalho e controles principais */}
      <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 border-b border-slate-200 pb-5">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Database className="w-5 h-5 text-slate-700 shrink-0" />
            <h2 className="text-xl font-bold text-slate-950 tracking-tight">
              Consumo e Tráfego do Banco de Dados
            </h2>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
            <span>Visão local deste dispositivo</span>
            <span aria-hidden="true">·</span>
            <span className="font-mono">{firebaseConfig.firestoreDatabaseId}</span>
            <span aria-hidden="true">·</span>
            <span>Custo deste painel no Firestore: 0 leituras/escritas</span>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Seletor de período */}
          <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200/70">
            {([1, 7, 30] as PeriodOption[]).map(opt => (
              <button
                key={opt}
                type="button"
                onClick={() => setPeriod(opt)}
                className={cn(
                  'px-3 py-1.5 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                  period === opt
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                {opt === 1 ? 'Hoje' : `${opt} dias`}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            Exportar CSV
          </button>

          <a
            href={firebaseConsoleUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors whitespace-nowrap shrink-0"
            title="Abrir painel oficial de faturamento e cota consolidada no Firebase Console"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Console Firebase
          </a>

          {confirmClear ? (
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 bg-red-50 border border-red-200 rounded-lg">
              <span className="text-xs font-semibold text-red-700 whitespace-nowrap">Zerar histórico?</span>
              <button
                type="button"
                onClick={handleConfirmClear}
                className="p-1 text-red-700 hover:bg-red-100 rounded cursor-pointer"
                title="Confirmar limpeza"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
              <button
                type="button"
                onClick={() => setConfirmClear(false)}
                className="p-1 text-slate-600 hover:bg-white rounded cursor-pointer"
                title="Cancelar"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => setConfirmClear(true)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-600 bg-white border border-slate-200 rounded-lg hover:text-red-700 hover:border-red-200 hover:bg-red-50/40 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              title="Limpar medições salvas neste dispositivo"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Limpar
            </button>
          )}
        </div>
      </div>

      {/* Faixa principal de KPIs (4 colunas, elevação única, numerais tabulares) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-slate-500 font-medium">
            <span>Leituras de Documentos</span>
            <span>{periodLabel}</span>
          </div>
          <div className="font-mono tabular-nums text-2xl font-bold text-slate-950 tracking-tight">
            {formatNumber(aggregated.reads)}
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-500 tabular-nums">
            <span>{formatNumber(aggregated.queries)} requisições</span>
            <span aria-hidden="true">·</span>
            <span>{readsPct.toFixed(1)}% da meta diária</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-slate-500 font-medium">
            <span>Escritas e Exclusões</span>
            <span>{periodLabel}</span>
          </div>
          <div className="font-mono tabular-nums text-2xl font-bold text-slate-950 tracking-tight">
            {formatNumber(aggregated.writes + aggregated.deletes)}
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-500 tabular-nums">
            <span>{formatNumber(aggregated.writes)} escritas</span>
            <span aria-hidden="true">·</span>
            <span>{formatNumber(aggregated.deletes)} exclusões</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-slate-500 font-medium">
            <span>Tráfego (Docs + Imagens)</span>
            <span>{imageSharePct}% imagens</span>
          </div>
          <div className="font-mono tabular-nums text-2xl font-bold text-slate-950 tracking-tight">
            {formatBytes(aggregated.totalBytes)}
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-500 tabular-nums">
            <span>Docs: {formatBytes(aggregated.totalDocBytes)}</span>
            <span aria-hidden="true">·</span>
            <span>Imagens: {formatBytes(aggregated.totalImageBytes)}</span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col justify-between gap-3">
          <div className="flex items-center justify-between text-xs text-slate-500 font-medium">
            <span>Economia de Cache</span>
            <span>Latência média</span>
          </div>
          <div className="font-mono tabular-nums text-2xl font-bold text-slate-950 tracking-tight">
            {aggregated.cacheHitRate.toFixed(1)}%
          </div>
          <div className="flex items-center gap-2 text-xs text-slate-500 tabular-nums">
            <span>{formatNumber(aggregated.cacheHits)} consultas evitadas</span>
            <span aria-hidden="true">·</span>
            <span>{aggregated.avgLatencyMs} ms</span>
          </div>
        </div>
      </div>

      {/* Termômetro Diário de Referência (Cota Local vs Meta do TI) */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-100 pb-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Referência de Cota Diária (Consumo de Hoje neste Dispositivo)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Comparação estimada frente aos tetos diários configurados pelo T.I (padrão de referência Spark/Firestore).
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setDraftLimits(limits);
              setIsEditingLimits(prev => !prev);
            }}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            {isEditingLimits ? 'Fechar Metas' : 'Ajustar Metas'}
          </button>
        </div>

        {isEditingLimits && (
          <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Meta Leituras/dia
              </label>
              <input
                type="number"
                min={100}
                value={draftLimits.dailyReads}
                onChange={e => setDraftLimits(p => ({ ...p, dailyReads: Number(e.target.value) }))}
                className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono tabular-nums text-slate-900 outline-none focus:border-blue-600"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Meta Escritas/dia
              </label>
              <input
                type="number"
                min={100}
                value={draftLimits.dailyWrites}
                onChange={e => setDraftLimits(p => ({ ...p, dailyWrites: Number(e.target.value) }))}
                className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono tabular-nums text-slate-900 outline-none focus:border-blue-600"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Meta Exclusões/dia
              </label>
              <input
                type="number"
                min={100}
                value={draftLimits.dailyDeletes}
                onChange={e => setDraftLimits(p => ({ ...p, dailyDeletes: Number(e.target.value) }))}
                className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono tabular-nums text-slate-900 outline-none focus:border-blue-600"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1">
                Meta Tráfego (MB/dia)
              </label>
              <input
                type="number"
                min={10}
                value={draftLimits.dailyTrafficMB}
                onChange={e => setDraftLimits(p => ({ ...p, dailyTrafficMB: Number(e.target.value) }))}
                className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded-lg text-xs font-mono tabular-nums text-slate-900 outline-none focus:border-blue-600"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleSaveLimits}
                className="flex-1 px-3 py-1.5 bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold rounded-lg transition-colors whitespace-nowrap cursor-pointer"
              >
                Salvar Metas
              </button>
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-5">
          {[
            {
              title: 'Leituras Hoje',
              current: formatNumber(today.reads),
              target: formatNumber(limits.dailyReads),
              pct: readsPct,
            },
            {
              title: 'Escritas Hoje',
              current: formatNumber(today.writes),
              target: formatNumber(limits.dailyWrites),
              pct: writesPct,
            },
            {
              title: 'Exclusões Hoje',
              current: formatNumber(today.deletes),
              target: formatNumber(limits.dailyDeletes),
              pct: deletesPct,
            },
            {
              title: 'Tráfego Hoje',
              current: `${todayTrafficMB.toFixed(2)} MB`,
              target: `${limits.dailyTrafficMB} MB`,
              pct: trafficPct,
            },
          ].map(item => {
            const st = getThresholdStatus(item.pct);
            return (
              <div key={item.title} className="space-y-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-700">{item.title}</span>
                  <span className={cn('font-semibold tabular-nums', st.textClass)}>
                    {item.pct.toFixed(1)}% · {st.label}
                  </span>
                </div>
                <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden">
                  <div
                    className={cn('h-full rounded-full transition-all duration-300', st.barClass)}
                    style={{ width: `${Math.max(item.pct > 0 ? 2 : 0, Math.min(100, item.pct))}%` }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono tabular-nums">
                  <span>{item.current}</span>
                  <span>meta {item.target}</span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Gráficos: Evolução Temporal + Ranking Top Coleções */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        <div className="lg:col-span-8 bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-4">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                {chartMode === 'operations'
                  ? `Evolução de Operações (${period === 1 ? 'Por Hora - Hoje' : periodLabel})`
                  : `Evolução de Tráfego: Documentos vs Imagens (${period === 1 ? 'Por Hora - Hoje' : periodLabel})`}
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {chartMode === 'operations'
                  ? 'Quantidade de documentos lidos e gravados no servidor Firestore.'
                  : 'Volume transferido em KB separando dados estruturados de imagens/assinaturas Base64.'}
              </p>
            </div>
            <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200/70 self-start">
              <button
                type="button"
                onClick={() => setChartMode('operations')}
                className={cn(
                  'px-2.5 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                  chartMode === 'operations'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                Operações
              </button>
              <button
                type="button"
                onClick={() => setChartMode('traffic')}
                className={cn(
                  'px-2.5 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                  chartMode === 'traffic'
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                Tráfego (KB)
              </button>
            </div>
          </div>

          <div className="w-full h-72">
            <ResponsiveContainer width="100%" height="100%">
              {chartMode === 'operations' ? (
                <BarChart data={chartData} margin={{ top: 8, right: 12, left: -10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#ffffff',
                      borderColor: '#e2e8f0',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                    formatter={(value: any, name: any) => [formatNumber(Number(value)), name]}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Bar dataKey="reads" name="Leituras (Docs)" fill="#2563eb" radius={[3, 3, 0, 0]} maxBarSize={28} />
                  <Bar dataKey="writes" name="Escritas" fill="#0f766e" radius={[3, 3, 0, 0]} maxBarSize={28} />
                  <Bar dataKey="deletes" name="Exclusões" fill="#dc2626" radius={[3, 3, 0, 0]} maxBarSize={28} />
                </BarChart>
              ) : (
                <BarChart data={chartData} margin={{ top: 8, right: 12, left: -10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <YAxis tick={{ fontSize: 11, fill: '#64748b' }} axisLine={false} tickLine={false} />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#ffffff',
                      borderColor: '#e2e8f0',
                      borderRadius: '8px',
                      fontSize: '12px',
                    }}
                    formatter={(value: any, name: any) => [`${Number(value).toFixed(1)} KB`, name]}
                  />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                  <Bar dataKey="docKB" name="Documentos (KB)" stackId="traffic" fill="#334155" radius={[0, 0, 0, 0]} maxBarSize={28} />
                  <Bar dataKey="imageKB" name="Imagens / Assinaturas (KB)" stackId="traffic" fill="#d97706" radius={[3, 3, 0, 0]} maxBarSize={28} />
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
        </div>

        {/* Ranking das coleções mais pesadas */}
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-xl p-5 flex flex-col gap-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Maiores Consumidores ({chartMode === 'traffic' ? 'Tráfego' : 'Operações'})
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Coleções que mais impactaram o consumo em {periodLabel.toLowerCase()}.
            </p>
          </div>

          {topCollections.length === 0 ? (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-10 text-slate-400 gap-2">
              <HardDrive className="w-7 h-7 text-slate-300" />
              <p className="text-xs text-slate-500 max-w-xs">
                Navegue pelas telas do sistema (O.S., Cronograma, Chamados) para capturar o consumo em tempo real.
              </p>
            </div>
          ) : (
            <div className="space-y-3.5">
              {topCollections.map(col => {
                const colTotalBytes =
                  col.docBytesRead + col.imageBytesRead + col.docBytesWritten + col.imageBytesWritten;
                const colImgBytes = col.imageBytesRead + col.imageBytesWritten;
                const val = chartMode === 'traffic' ? colTotalBytes : col.reads + col.writes + col.deletes;
                const widthPct = Math.max(4, Math.min(100, (val / topMaxValue) * 100));

                return (
                  <div key={col.collection} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-semibold text-slate-800 truncate" title={col.collection}>
                        {getCollectionDisplayName(col.collection)}
                      </span>
                      <span className="font-mono tabular-nums font-semibold text-slate-900 shrink-0">
                        {chartMode === 'traffic' ? formatBytes(colTotalBytes) : formatNumber(val)}
                      </span>
                    </div>
                    <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
                      <div
                        className={cn(
                          'h-full rounded-full',
                          chartMode === 'traffic' && colImgBytes > colTotalBytes * 0.4
                            ? 'bg-amber-500'
                            : 'bg-blue-600'
                        )}
                        style={{ width: `${widthPct}%` }}
                      />
                    </div>
                    <div className="flex items-center justify-between text-[11px] text-slate-500 font-mono tabular-nums">
                      <span>{formatNumber(col.reads)} leit. · {formatNumber(col.writes)} escr.</span>
                      <span>{colImgBytes > 0 ? `${formatBytes(colImgBytes)} img` : `${formatBytes(colTotalBytes)}`}</span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Tabela Detalhada por Coleção */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Detalhamento por Coleção do Banco</h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Clique nos cabeçalhos para ordenar e identificar gargalos de leitura ou anexos pesados.
            </p>
          </div>
          <input
            type="text"
            value={collectionSearch}
            onChange={e => setCollectionSearch(e.target.value)}
            placeholder="Filtrar coleção..."
            className="w-full sm:w-56 px-3 py-1.5 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-800 outline-none focus:border-blue-600"
          />
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-[11px] font-semibold text-slate-600">
                <th className="py-2.5 px-4">Coleção</th>
                <th className="py-2.5 px-3 text-right">
                  <button type="button" onClick={() => handleSort('queries')} className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer">
                    Consultas <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3 text-right">
                  <button type="button" onClick={() => handleSort('reads')} className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer">
                    Docs Lidos <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3 text-right">
                  <button type="button" onClick={() => handleSort('writes')} className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer">
                    Escritas / Excl. <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3 text-right">
                  <button type="button" onClick={() => handleSort('cacheHits')} className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer">
                    Cache Hits <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3 text-right">
                  <button type="button" onClick={() => handleSort('totalBytes')} className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer">
                    Tráfego Docs <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-3 text-right">
                  <button type="button" onClick={() => handleSort('imageBytes')} className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer">
                    Tráfego Imagens <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
                <th className="py-2.5 px-4 text-right">
                  <button type="button" onClick={() => handleSort('latency')} className="inline-flex items-center gap-1 hover:text-slate-900 cursor-pointer">
                    Latência Média <ArrowUpDown className="w-3 h-3" />
                  </button>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {sortedCollections.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 px-4 text-center text-slate-500">
                    Nenhuma operação registrada para este filtro no período selecionado.
                  </td>
                </tr>
              ) : (
                sortedCollections.map(col => {
                  const docBytes = col.docBytesRead + col.docBytesWritten;
                  const imgBytes = col.imageBytesRead + col.imageBytesWritten;
                  const avgMs = col.latencySamples > 0 ? Math.round(col.totalLatencyMs / col.latencySamples) : 0;

                  return (
                    <tr key={col.collection} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-slate-900">{getCollectionDisplayName(col.collection)}</div>
                        <div className="text-[11px] font-mono text-slate-400">{col.collection}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                        {formatNumber(col.queries)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {formatNumber(col.reads)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                        {formatNumber(col.writes)}
                        {col.deletes > 0 ? ` / ${formatNumber(col.deletes)}` : ''}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700">
                        {formatNumber(col.cacheHits)}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                        {formatBytes(docBytes)}
                      </td>
                      <td className={cn(
                        'py-2.5 px-3 text-right font-mono tabular-nums',
                        imgBytes > 512 * 1024 ? 'text-amber-700 font-semibold' : 'text-slate-600'
                      )}>
                        {formatBytes(imgBytes)}
                      </td>
                      <td className="py-2.5 px-4 text-right font-mono tabular-nums text-slate-600">
                        {avgMs > 0 ? `${avgMs} ms` : '—'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Inspetor de Operações Recentes da Sessão */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Auditoria ao Vivo da Sessão ({filteredEvents.length} eventos)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Mostra em tempo real cada consulta, escrita ou hit de cache disparado ao navegar pelo sistema.
            </p>
          </div>
          <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg border border-slate-200/70">
            {(
              [
                { id: 'all', label: 'Todas' },
                { id: 'heavy', label: 'Mais Pesadas' },
                { id: 'images', label: 'Com Imagens' },
                { id: 'writes', label: 'Escritas' },
                { id: 'cache', label: 'Cache Local' },
              ] as { id: EventFilter; label: string }[]
            ).map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setEventFilter(tab.id)}
                className={cn(
                  'px-2.5 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                  eventFilter === tab.id
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto max-h-96 overflow-y-auto">
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
              <tr>
                <th className="py-2.5 px-4">Hora</th>
                <th className="py-2.5 px-3">Operação</th>
                <th className="py-2.5 px-3">Coleção</th>
                <th className="py-2.5 px-3">Origem</th>
                <th className="py-2.5 px-3 text-right">Docs / Unidades</th>
                <th className="py-2.5 px-3 text-right">Docs (Dados)</th>
                <th className="py-2.5 px-3 text-right">Imagens</th>
                <th className="py-2.5 px-4 text-right">Latência</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {filteredEvents.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-8 px-4 text-center text-slate-500">
                    Nenhuma operação registrada neste filtro durante a sessão atual.
                  </td>
                </tr>
              ) : (
                filteredEvents.map(ev => {
                  const isHeavy = ev.source === 'server' && (ev.billedUnits >= 100 || ev.docBytes + ev.imageBytes >= 250 * 1024);
                  return (
                    <tr key={ev.id} className={cn('hover:bg-slate-50/70 transition-colors', isHeavy && 'bg-amber-50/40')}>
                      <td className="py-2 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                        {formatTime(ev.timestamp)}
                      </td>
                      <td className="py-2 px-3 font-medium text-slate-800 whitespace-nowrap">
                        <div className="flex items-center gap-1.5">
                          {isHeavy && <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0" />}
                          <span>{OPERATION_LABELS[ev.operation] || ev.operation}</span>
                        </div>
                        {ev.detail && <div className="text-[11px] text-slate-400 truncate max-w-xs">{ev.detail}</div>}
                      </td>
                      <td className="py-2 px-3 text-slate-700 whitespace-nowrap">
                        {getCollectionDisplayName(ev.collection)}
                      </td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        <span className={cn(
                          'text-xs font-medium',
                          ev.source === 'cache' ? 'text-emerald-700' : 'text-slate-700'
                        )}>
                          {ev.source === 'cache' ? 'Cache (0 cota)' : 'Servidor'}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-800">
                        {formatNumber(ev.docsCount)}
                        {ev.source === 'server' && ev.billedUnits !== ev.docsCount ? ` (${formatNumber(ev.billedUnits)} u.)` : ''}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-700">
                        {ev.docBytes > 0 ? formatBytes(ev.docBytes) : '—'}
                      </td>
                      <td className={cn(
                        'py-2 px-3 text-right font-mono tabular-nums',
                        ev.imageBytes > 0 ? 'text-amber-700 font-semibold' : 'text-slate-400'
                      )}>
                        {ev.imageBytes > 0 ? formatBytes(ev.imageBytes) : '—'}
                      </td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums text-slate-600">
                        {ev.latencyMs > 0 ? `${ev.latencyMs} ms` : '0 ms'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Dispositivos Externos (Técnicos em Campo) — Resumo leve via check-in existente */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex items-center gap-2">
              <Smartphone className="w-4 h-4 text-slate-700 shrink-0" />
              <h3 className="text-sm font-bold text-slate-900">
                Dispositivos Externos (Técnicos em Campo)
              </h3>
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500">
              <span>Resumo diário acoplado ao check-in de conexão</span>
              <span aria-hidden="true">·</span>
              <span>0 escritas extras no banco</span>
              {fieldLastSyncAt && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">Atualizado às {formatTime(fieldLastSyncAt)}</span>
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center p-1 bg-slate-100 rounded-lg border border-slate-200/70">
              <button
                type="button"
                onClick={() => setFieldOnlyToday(true)}
                className={cn(
                  'px-2.5 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                  fieldOnlyToday
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                Hoje ({fieldSummaryToday.devicesReportingToday})
              </button>
              <button
                type="button"
                onClick={() => setFieldOnlyToday(false)}
                className={cn(
                  'px-2.5 py-1 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer',
                  !fieldOnlyToday
                    ? 'bg-white text-slate-900 shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                Todos ({fieldSummaryToday.totalDevices})
              </button>
            </div>

            <button
              type="button"
              onClick={() => loadFieldDevices(true)}
              disabled={loadingField}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={cn('w-3.5 h-3.5', loadingField && 'animate-spin')} />
              {loadingField ? 'Atualizando...' : 'Atualizar'}
            </button>
          </div>
        </div>

        {/* Faixa de totais somados da equipe externa hoje */}
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y lg:divide-y-0 lg:divide-x divide-slate-200 border-b border-slate-200 bg-slate-50/60">
          <div className="px-5 py-3.5">
            <div className="text-[11px] font-medium text-slate-500">Aparelhos Reportando Hoje</div>
            <div className="font-mono tabular-nums text-lg font-bold text-slate-900 mt-0.5">
              {fieldSummaryToday.devicesReportingToday}{' '}
              <span className="text-xs font-normal text-slate-500">
                / {fieldSummaryToday.totalDevices} ({fieldSummaryToday.onlineNow} online)
              </span>
            </div>
          </div>
          <div className="px-5 py-3.5">
            <div className="text-[11px] font-medium text-slate-500">Leituras em Campo (Hoje)</div>
            <div className="font-mono tabular-nums text-lg font-bold text-slate-900 mt-0.5">
              {formatNumber(fieldSummaryToday.reads)}
            </div>
          </div>
          <div className="px-5 py-3.5">
            <div className="text-[11px] font-medium text-slate-500">Escritas / Exclusões (Hoje)</div>
            <div className="font-mono tabular-nums text-lg font-bold text-slate-900 mt-0.5">
              {formatNumber(fieldSummaryToday.writes)}
              {fieldSummaryToday.deletes > 0 ? (
                <span className="text-xs font-normal text-slate-500"> / {formatNumber(fieldSummaryToday.deletes)}</span>
              ) : null}
            </div>
          </div>
          <div className="px-5 py-3.5">
            <div className="text-[11px] font-medium text-slate-500">Tráfego em Campo (Hoje)</div>
            <div className="font-mono tabular-nums text-lg font-bold text-slate-900 mt-0.5">
              {formatBytes(fieldSummaryToday.totalBytes)}
              <span className="text-xs font-normal text-slate-500 ml-1.5">
                ({formatBytes(fieldSummaryToday.imageBytes)} img)
              </span>
            </div>
          </div>
        </div>

        {/* Tabela por técnico / aparelho */}
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/40 text-[11px] font-semibold text-slate-600">
                <th className="py-2.5 px-4">Técnico / Dispositivo</th>
                <th className="py-2.5 px-3">Último Envio</th>
                <th className="py-2.5 px-3 text-right">Docs Lidos</th>
                <th className="py-2.5 px-3 text-right">Escritas / Excl.</th>
                <th className="py-2.5 px-3 text-right">Cache</th>
                <th className="py-2.5 px-3 text-right">Tráfego Docs</th>
                <th className="py-2.5 px-3 text-right">Tráfego Imagens</th>
                <th className="py-2.5 px-4">Maior Coleção</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {loadingField && !fieldLoadedOnce ? (
                <tr>
                  <td colSpan={8} className="py-8 px-4 text-center text-slate-500">
                    Carregando resumo dos dispositivos externos...
                  </td>
                </tr>
              ) : visibleFieldDevices.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-9 px-4 text-center text-slate-500">
                    {fieldOnlyToday
                      ? 'Nenhum tablet ou celular de técnico enviou resumo de consumo hoje ainda. Assim que os técnicos abrirem o sistema em campo, os números aparecerão aqui automaticamente.'
                      : 'Nenhum dispositivo externo registrado até o momento.'}
                  </td>
                </tr>
              ) : (
                visibleFieldDevices.map(dev => {
                  const u = dev.dailyUsage;
                  const isTodayReport = u?.date === todayKey;
                  const lastSeenMs = dev.lastSeenAt ? new Date(dev.lastSeenAt).getTime() : 0;
                  const isOnlineNow = Boolean(dev.isOnline && lastSeenMs > 0 && Date.now() - lastSeenMs < 5 * 60 * 1000);
                  const totalReqs = (u?.queries || 0) + (u?.cacheHits || 0);
                  const cachePct = totalReqs > 0 ? Math.round(((u?.cacheHits || 0) / totalReqs) * 100) : 0;

                  const reportedTimeLabel = u?.reportedAt
                    ? (isTodayReport
                        ? formatTime(new Date(u.reportedAt).getTime())
                        : `${formatDateShort(u.date)} · ${formatTime(new Date(u.reportedAt).getTime())}`)
                    : dev.lastSeenAt
                      ? formatTime(new Date(dev.lastSeenAt).getTime())
                      : '—';

                  return (
                    <tr key={dev.technicianId} className="hover:bg-slate-50/70 transition-colors">
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-slate-900">
                          {dev.technicianName || dev.technicianId}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-500">
                          <span className={cn('font-medium', isOnlineNow ? 'text-emerald-700' : 'text-slate-500')}>
                            {isOnlineNow ? 'Online' : 'Offline'}
                          </span>
                          {dev.effectiveType && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="uppercase font-mono">{dev.effectiveType}</span>
                            </>
                          )}
                          {dev.deviceInfo && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span className="truncate max-w-[200px]">{dev.deviceInfo}</span>
                            </>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                        {u ? reportedTimeLabel : 'Aguardando versão'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {u ? formatNumber(u.reads) : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                        {u ? (
                          <>
                            {formatNumber(u.writes)}
                            {u.deletes > 0 ? ` / ${formatNumber(u.deletes)}` : ''}
                          </>
                        ) : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-emerald-700">
                        {u ? `${cachePct}% (${formatNumber(u.cacheHits)})` : '—'}
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums text-slate-700">
                        {u ? formatBytes(u.docBytes) : '—'}
                      </td>
                      <td className={cn(
                        'py-2.5 px-3 text-right font-mono tabular-nums',
                        (u?.imageBytes || 0) > 1024 * 1024 ? 'text-amber-700 font-semibold' : 'text-slate-600'
                      )}>
                        {u ? formatBytes(u.imageBytes) : '—'}
                      </td>
                      <td className="py-2.5 px-4 text-slate-700 whitespace-nowrap">
                        {u?.topCollection && u.topCollection !== 'unknown'
                          ? getCollectionDisplayName(u.topCollection)
                          : '—'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Nota informativa técnica sobre escopo local e dispositivos externos */}
      <div className="bg-slate-50 border border-slate-200 rounded-xl px-5 py-4 text-xs text-slate-600 leading-relaxed flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <p>
          <strong className="text-slate-800">Como funciona o monitoramento leve:</strong> os gráficos superiores medem em tempo real este navegador (custo zero no banco). A tabela de <strong className="text-slate-800">Dispositivos Externos</strong> aproveita o check-in já existente dos tablets/celulares dos técnicos (0 escritas extras) e carrega sob demanda. Para o total oficial faturado pela conta, acesse o <strong className="text-slate-800">Console Firebase</strong> no topo.
        </p>
      </div>
    </div>
  );
}
