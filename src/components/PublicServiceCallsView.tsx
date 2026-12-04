import React, { useEffect, useMemo, useState } from 'react';
import {
  Search,
  RefreshCw,
  Printer,
  AlertCircle,
  Lock,
  ChevronRight,
  X,
  CheckCircle2,
  Wrench,
  Calendar,
  MapPin,
  FileText,
  MessageSquare,
  RotateCcw
} from 'lucide-react';
import { format } from 'date-fns';
import { ptBR } from 'date-fns/locale';
import { dataService } from '../services/dataService';
import {
  PublicCallsShareBoard,
  PublicServiceCallItem,
  ServiceCallPriority,
  ServiceCallStatus
} from '../types';
import { cn } from '../lib/utils';

interface PublicServiceCallsViewProps {
  token: string;
}

const formatIsoDate = (iso?: string, pattern: string = 'dd/MM/yyyy'): string => {
  if (!iso) return '—';
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return '—';
  return format(parsed, pattern, { locale: ptBR });
};

const formatForecastDate = (dateStr?: string): string => {
  if (!dateStr) return '';
  const parsed = new Date(dateStr.includes('T') ? dateStr : `${dateStr}T12:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  return format(parsed, 'dd/MM/yy', { locale: ptBR });
};

const getStatusMeta = (status: ServiceCallStatus) => {
  switch (status) {
    case ServiceCallStatus.RESOLVED:
      return { label: 'Resolvido', textClass: 'text-emerald-700', dotClass: 'bg-emerald-600' };
    case ServiceCallStatus.IN_PROGRESS:
      return { label: 'Em Andamento', textClass: 'text-blue-700', dotClass: 'bg-blue-600' };
    case ServiceCallStatus.CANCELLED:
      return { label: 'Cancelado', textClass: 'text-slate-500', dotClass: 'bg-slate-400' };
    default:
      return { label: 'Pendente', textClass: 'text-amber-700', dotClass: 'bg-amber-500' };
  }
};

const getPriorityMeta = (priority: ServiceCallPriority) => {
  switch (priority) {
    case ServiceCallPriority.HIGH:
      return { label: 'Alta', textClass: 'text-red-700 font-semibold' };
    case ServiceCallPriority.LOW:
      return { label: 'Baixa', textClass: 'text-slate-500 font-normal' };
    default:
      return { label: 'Média', textClass: 'text-slate-700 font-medium' };
  }
};

export default function PublicServiceCallsView({ token }: PublicServiceCallsViewProps) {
  const [board, setBoard] = useState<PublicCallsShareBoard | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [unavailable, setUnavailable] = useState(false);

  // Filtros somente leitura para a diretoria
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'open_all' | ServiceCallStatus>('all');
  const [priorityFilter, setPriorityFilter] = useState<'all' | ServiceCallPriority>('all');
  const [routeFilter, setRouteFilter] = useState<string>('all');
  const [workshopOnly, setWorkshopOnly] = useState(false);
  const [selectedCall, setSelectedCall] = useState<PublicServiceCallItem | null>(null);

  useEffect(() => {
    setLoading(true);
    setUnavailable(false);

    const unsubscribe = dataService.subscribePublicCallsShareByToken(
      token,
      (data) => {
        if (!data) {
          setBoard(null);
          setUnavailable(true);
        } else {
          setBoard(data);
          setUnavailable(false);
        }
        setLoading(false);
      },
      () => {
        setBoard(null);
        setUnavailable(true);
        setLoading(false);
      }
    );

    return () => unsubscribe();
  }, [token]);

  const handleManualRefresh = async () => {
    setRefreshing(true);
    try {
      const fresh = await dataService.getPublicCallsShareByToken(token, true);
      if (fresh) {
        setBoard(fresh);
        setUnavailable(false);
      } else {
        setBoard(null);
        setUnavailable(true);
      }
    } catch {
      setUnavailable(true);
    } finally {
      setRefreshing(false);
    }
  };

  const items = board?.items || [];

  const availableRoutes = useMemo(() => {
    const unique = new Set<string>();
    items.forEach(item => {
      if (item.routeName) unique.add(item.routeName);
    });
    return Array.from(unique).sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));
  }, [items]);

  const filteredItems = useMemo(() => {
    const term = search.trim().toLowerCase();
    return items.filter(item => {
      if (statusFilter === 'open_all') {
        if (item.status !== ServiceCallStatus.OPEN && item.status !== ServiceCallStatus.IN_PROGRESS) return false;
      } else if (statusFilter !== 'all' && item.status !== statusFilter) {
        return false;
      }

      if (priorityFilter !== 'all' && item.priority !== priorityFilter) return false;
      if (workshopOnly && !item.isWorkshop) return false;
      if (routeFilter !== 'all' && item.routeName !== routeFilter) return false;

      if (term) {
        const haystack = [
          item.clientName,
          item.addressLabel,
          item.routeName,
          item.routeNumber,
          item.description,
          item.resolutionNotes || '',
          item.linkedOsNumber || ''
        ]
          .join(' ')
          .toLowerCase();
        if (!haystack.includes(term)) return false;
      }

      return true;
    });
  }, [items, search, statusFilter, priorityFilter, routeFilter, workshopOnly]);

  const hasActiveFilters =
    search.trim().length > 0 ||
    statusFilter !== 'all' ||
    priorityFilter !== 'all' ||
    routeFilter !== 'all' ||
    workshopOnly;

  const resetFilters = () => {
    setSearch('');
    setStatusFilter('all');
    setPriorityFilter('all');
    setRouteFilter('all');
    setWorkshopOnly(false);
  };

  // Estado de carregamento com skeleton alinhado à tabela
  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 text-slate-900">
        <header className="bg-white border-b border-slate-200">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between">
            <div className="h-5 w-48 bg-slate-200 rounded animate-pulse" />
            <div className="h-8 w-24 bg-slate-100 rounded animate-pulse" />
          </div>
        </header>
        <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 space-y-6">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-px bg-slate-200 border border-slate-200 rounded-xl overflow-hidden">
            {Array.from({ length: 6 }).map((_, idx) => (
              <div key={idx} className="bg-white p-4 space-y-2">
                <div className="h-3 w-20 bg-slate-200 rounded animate-pulse" />
                <div className="h-6 w-12 bg-slate-100 rounded animate-pulse" />
              </div>
            ))}
          </div>
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            {Array.from({ length: 7 }).map((_, idx) => (
              <div key={idx} className="px-6 py-4 border-b border-slate-100 flex items-center justify-between gap-4">
                <div className="h-4 w-24 bg-slate-200 rounded animate-pulse" />
                <div className="h-4 w-64 bg-slate-100 rounded animate-pulse" />
                <div className="h-4 w-24 bg-slate-100 rounded animate-pulse" />
                <div className="h-4 flex-1 bg-slate-100 rounded animate-pulse" />
              </div>
            ))}
          </div>
        </main>
      </div>
    );
  }

  // Link inválido, expirado ou pausado
  if (unavailable || !board) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-xl bg-slate-100 text-slate-600 flex items-center justify-center mx-auto">
            <Lock className="w-5 h-5" />
          </div>
          <div className="space-y-1.5">
            <h1 className="text-lg font-bold text-slate-900">Painel indisponível</h1>
            <p className="text-sm text-slate-600 leading-relaxed">
              Este link compartilhado de acompanhamento de chamados é inválido ou foi desativado pela administração.
            </p>
          </div>
          <p className="text-xs text-slate-500 pt-2 border-t border-slate-100">
            Solicite um novo link atualizado à equipe operacional da Le Frio Refrigeração.
          </p>
        </div>
      </div>
    );
  }

  const activeOpenCount = board.openCount + board.inProgressCount;
  const lastUpdatedLabel = board.updatedAtIso
    ? formatIsoDate(board.updatedAtIso, "dd/MM/yyyy 'às' HH:mm")
    : '—';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Cabeçalho institucional limpo e direto */}
      <header className="bg-white border-b border-slate-200 sticky top-0 z-20 print:static">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 min-w-0">
            <span className="text-base sm:text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
              Le Frio Refrigeração
            </span>
            <span className="text-slate-300 hidden sm:inline" aria-hidden="true">/</span>
            <span className="text-sm font-medium text-slate-600 truncate hidden sm:inline">
              Acompanhamento de Chamados
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0 print:hidden">
            <button
              type="button"
              onClick={handleManualRefresh}
              disabled={refreshing}
              className="px-3 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={cn("w-3.5 h-3.5 text-slate-500", refreshing && "animate-spin")} />
              <span>Atualizar</span>
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>Imprimir</span>
            </button>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8 space-y-6">
        {/* Título da página e metadados em texto limpo */}
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              Relatório de Chamados
            </h1>
            <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
              <span>Visualização exclusiva de consulta</span>
              <span aria-hidden="true">·</span>
              <span className="tabular-nums">Última atualização: {lastUpdatedLabel}</span>
            </div>
          </div>

          <div className="text-xs text-slate-500 tabular-nums">
            Exibindo <strong className="text-slate-900 font-semibold">{filteredItems.length}</strong> de{' '}
            <strong className="text-slate-900 font-semibold">{items.length}</strong> chamados
          </div>
        </div>

        {/* Faixa horizontal de indicadores clicáveis (sem aninhamento de cards) */}
        <section
          aria-label="Resumo quantitativo de chamados"
          className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-px bg-slate-200 border border-slate-200 rounded-xl overflow-hidden"
        >
          <button
            type="button"
            onClick={() => {
              setStatusFilter('all');
              setPriorityFilter('all');
              setWorkshopOnly(false);
            }}
            className={cn(
              "bg-white p-4 text-left transition-colors cursor-pointer hover:bg-slate-50",
              statusFilter === 'all' && priorityFilter === 'all' && !workshopOnly && "bg-slate-50"
            )}
          >
            <div className="text-xs font-medium text-slate-500">Total</div>
            <div className="mt-1 text-2xl font-bold text-slate-900 tabular-nums">{board.totalCalls}</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter('open_all');
              setPriorityFilter('all');
              setWorkshopOnly(false);
            }}
            className={cn(
              "bg-white p-4 text-left transition-colors cursor-pointer hover:bg-slate-50",
              statusFilter === 'open_all' && !workshopOnly && priorityFilter === 'all' && "bg-amber-50/60"
            )}
          >
            <div className="text-xs font-medium text-amber-700">Em Aberto</div>
            <div className="mt-1 text-2xl font-bold text-amber-700 tabular-nums">{activeOpenCount}</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter(ServiceCallStatus.IN_PROGRESS);
              setPriorityFilter('all');
              setWorkshopOnly(false);
            }}
            className={cn(
              "bg-white p-4 text-left transition-colors cursor-pointer hover:bg-slate-50",
              statusFilter === ServiceCallStatus.IN_PROGRESS && "bg-blue-50/60"
            )}
          >
            <div className="text-xs font-medium text-blue-700">Em Andamento</div>
            <div className="mt-1 text-2xl font-bold text-blue-700 tabular-nums">{board.inProgressCount}</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter('open_all');
              setPriorityFilter(ServiceCallPriority.HIGH);
              setWorkshopOnly(false);
            }}
            className={cn(
              "bg-white p-4 text-left transition-colors cursor-pointer hover:bg-slate-50",
              priorityFilter === ServiceCallPriority.HIGH && "bg-red-50/70"
            )}
          >
            <div className="text-xs font-medium text-red-700">Alta Prioridade</div>
            <div className="mt-1 text-2xl font-bold text-red-700 tabular-nums">{board.highPriorityCount}</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter('open_all');
              setPriorityFilter('all');
              setWorkshopOnly(true);
            }}
            className={cn(
              "bg-white p-4 text-left transition-colors cursor-pointer hover:bg-slate-50",
              workshopOnly && "bg-indigo-50/70"
            )}
          >
            <div className="text-xs font-medium text-indigo-700">Na Oficina</div>
            <div className="mt-1 text-2xl font-bold text-indigo-700 tabular-nums">{board.workshopCount}</div>
          </button>

          <button
            type="button"
            onClick={() => {
              setStatusFilter(ServiceCallStatus.RESOLVED);
              setPriorityFilter('all');
              setWorkshopOnly(false);
            }}
            className={cn(
              "bg-white p-4 text-left transition-colors cursor-pointer hover:bg-slate-50",
              statusFilter === ServiceCallStatus.RESOLVED && "bg-emerald-50/60"
            )}
          >
            <div className="text-xs font-medium text-emerald-700">Resolvidos</div>
            <div className="mt-1 text-2xl font-bold text-emerald-700 tabular-nums">{board.resolvedCount}</div>
          </button>
        </section>

        {/* Barra de busca e filtros */}
        <section className="bg-white border border-slate-200 rounded-xl p-4 space-y-3 print:hidden">
          <div className="flex flex-col lg:flex-row gap-3">
            <div className="relative flex-1">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Buscar por cliente, endereço, rota, número da O.S. ou descrição..."
                className="w-full pl-10 pr-4 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 placeholder:text-slate-400 focus:outline-none focus:bg-white focus:border-blue-500 transition-colors"
              />
            </div>

            <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
              <select
                value={routeFilter}
                onChange={(e) => setRouteFilter(e.target.value)}
                aria-label="Filtrar por rota"
                className="px-3 py-2 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:bg-white focus:border-blue-500 max-w-full sm:max-w-[240px]"
              >
                <option value="all">Todas as rotas</option>
                {availableRoutes.map(route => (
                  <option key={route} value={route}>{route}</option>
                ))}
              </select>

              <select
                value={priorityFilter}
                onChange={(e) => setPriorityFilter(e.target.value as 'all' | ServiceCallPriority)}
                aria-label="Filtrar por prioridade"
                className="px-3 py-2 text-xs font-medium bg-slate-50 border border-slate-200 rounded-lg text-slate-700 focus:outline-none focus:bg-white focus:border-blue-500"
              >
                <option value="all">Todas as prioridades</option>
                <option value={ServiceCallPriority.HIGH}>Prioridade Alta</option>
                <option value={ServiceCallPriority.MEDIUM}>Prioridade Média</option>
                <option value={ServiceCallPriority.LOW}>Prioridade Baixa</option>
              </select>

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="px-3 py-2 text-xs font-semibold text-slate-600 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/80 rounded-lg transition-colors flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Limpar</span>
                </button>
              )}
            </div>
          </div>

          {/* Controle segmentado de status */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
            <div className="inline-flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
              {[
                { id: 'all', label: 'Todos' },
                { id: 'open_all', label: 'Em Aberto' },
                { id: ServiceCallStatus.OPEN, label: 'Pendentes' },
                { id: ServiceCallStatus.IN_PROGRESS, label: 'Em Andamento' },
                { id: ServiceCallStatus.RESOLVED, label: 'Resolvidos' },
                { id: ServiceCallStatus.CANCELLED, label: 'Cancelados' }
              ].map(tab => {
                const active = statusFilter === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => setStatusFilter(tab.id as any)}
                    className={cn(
                      "px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer",
                      active
                        ? "bg-white text-slate-900 shadow-xs font-semibold"
                        : "text-slate-600 hover:text-slate-900"
                    )}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => setWorkshopOnly(prev => !prev)}
              className={cn(
                "px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer",
                workshopOnly
                  ? "bg-indigo-50 border-indigo-200 text-indigo-800 font-semibold"
                  : "bg-white border-slate-200 text-slate-600 hover:text-slate-900"
              )}
            >
              <Wrench className="w-3.5 h-3.5" />
              <span>Somente Oficina</span>
            </button>
          </div>
        </section>

        {/* Tabela Principal */}
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          {filteredItems.length === 0 ? (
            <div className="p-12 text-center space-y-3">
              <AlertCircle className="w-8 h-8 text-slate-300 mx-auto" />
              <div className="space-y-1">
                <h2 className="text-sm font-semibold text-slate-900">Nenhum chamado encontrado</h2>
                <p className="text-xs text-slate-500">
                  {hasActiveFilters
                    ? 'Nenhum chamado corresponde aos filtros selecionados no momento.'
                    : 'Não há chamados registrados neste painel.'}
                </p>
              </div>
              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="px-4 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
                >
                  Limpar filtros
                </button>
              )}
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                    <th className="py-3.5 px-5 whitespace-nowrap">Status / Prioridade</th>
                    <th className="py-3.5 px-5">Cliente / Endereço / Rota</th>
                    <th className="py-3.5 px-5 whitespace-nowrap">Abertura / Previsão</th>
                    <th className="py-3.5 px-5">Descrição e Andamento</th>
                    <th className="py-3.5 px-5 text-right whitespace-nowrap print:hidden">Detalhes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {filteredItems.map(item => {
                    const statusMeta = getStatusMeta(item.status);
                    const priorityMeta = getPriorityMeta(item.priority);
                    const isClosed =
                      item.status === ServiceCallStatus.RESOLVED ||
                      item.status === ServiceCallStatus.CANCELLED;
                    const lastUpdate =
                      item.recentUpdates && item.recentUpdates.length > 0
                        ? item.recentUpdates[item.recentUpdates.length - 1]
                        : null;

                    return (
                      <tr
                        key={item.id}
                        onClick={() => setSelectedCall(item)}
                        className="hover:bg-slate-50/80 transition-colors cursor-pointer align-top"
                      >
                        <td className="py-4 px-5 whitespace-nowrap">
                          <div className="space-y-1">
                            <div className={cn("text-xs font-semibold", statusMeta.textClass)}>
                              {statusMeta.label}
                            </div>
                            <div className="flex items-center gap-1.5 text-xs text-slate-500">
                              <span className={priorityMeta.textClass}>Prioridade {priorityMeta.label}</span>
                            </div>
                            {(item.isWorkshop || item.linkedOsNumber) && (
                              <div className="flex items-center gap-1.5 text-xs text-slate-500 pt-0.5">
                                {item.isWorkshop && (
                                  <span className="text-indigo-700 font-medium">Oficina</span>
                                )}
                                {item.isWorkshop && item.linkedOsNumber && (
                                  <span aria-hidden="true">·</span>
                                )}
                                {item.linkedOsNumber && (
                                  <span className="font-mono text-[11px] text-slate-600">
                                    O.S. #{item.linkedOsNumber}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>
                        </td>

                        <td className="py-4 px-5 min-w-[240px] max-w-[340px]">
                          <div className="space-y-1">
                            <div className="font-semibold text-slate-900 leading-snug">
                              {item.clientName}
                            </div>
                            <div className="text-xs text-slate-600 leading-snug">
                              {item.addressLabel}
                            </div>
                            <div className="text-xs text-slate-500">
                              Rota: <span className="font-medium text-slate-700">{item.routeName}</span>
                            </div>
                          </div>
                        </td>

                        <td className="py-4 px-5 whitespace-nowrap">
                          <div className="space-y-1 text-xs tabular-nums">
                            <div className="text-slate-900 font-medium">
                              {formatIsoDate(item.createdAtIso, 'dd/MM/yyyy')}
                            </div>
                            {!isClosed && item.forecastDate && (
                              <div className="text-amber-700">
                                Previsão: {formatForecastDate(item.forecastDate)}
                              </div>
                            )}
                            {item.status === ServiceCallStatus.RESOLVED && item.resolvedAtIso && (
                              <div className="text-emerald-700">
                                Concluído: {formatIsoDate(item.resolvedAtIso, 'dd/MM/yyyy')}
                              </div>
                            )}
                          </div>
                        </td>

                        <td className="py-4 px-5 min-w-[260px]">
                          <div className="space-y-1.5">
                            <p className="text-xs text-slate-800 leading-relaxed line-clamp-3">
                              {item.description || 'Sem descrição registrada.'}
                            </p>
                            {item.resolutionNotes && (
                              <p className="text-xs text-emerald-700 leading-relaxed line-clamp-2">
                                <span className="font-semibold">Conclusão:</span> {item.resolutionNotes}
                              </p>
                            )}
                            {!item.resolutionNotes && lastUpdate && (
                              <p className="text-xs text-slate-500 leading-relaxed line-clamp-2">
                                <span className="font-medium text-slate-700">Último registro ({lastUpdate.authorName}):</span>{' '}
                                {lastUpdate.content}
                              </p>
                            )}
                            {item.commentsCount > 0 && (
                              <div className="text-[11px] text-slate-500 tabular-nums">
                                {item.commentsCount}{' '}
                                {item.commentsCount === 1 ? 'atualização registrada' : 'atualizações registradas'}
                              </div>
                            )}
                          </div>
                        </td>

                        <td className="py-4 px-5 text-right whitespace-nowrap print:hidden">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSelectedCall(item);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer"
                          >
                            <span>Ver</span>
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </main>

      {/* Rodapé discreto */}
      <footer className="border-t border-slate-200 bg-white mt-auto print:hidden">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-4 flex flex-col sm:flex-row items-center justify-between gap-2 text-xs text-slate-500">
          <span>Le Frio Refrigeração · Painel Externo de Chamados (Somente Leitura)</span>
          <span className="tabular-nums">Sincronização automática ativa · {lastUpdatedLabel}</span>
        </div>
      </footer>

      {/* Modal de Detalhes Somente Leitura */}
      {selectedCall && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/40 backdrop-blur-[1px] flex items-center justify-center p-4 print:hidden"
          onClick={() => setSelectedCall(null)}
        >
          <div
            className="w-full max-w-2xl bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden max-h-[88vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
                  <span className={cn("font-semibold", getStatusMeta(selectedCall.status).textClass)}>
                    {getStatusMeta(selectedCall.status).label}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>Prioridade {getPriorityMeta(selectedCall.priority).label}</span>
                  {selectedCall.isWorkshop && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="text-indigo-700 font-medium">Equipamento na Oficina</span>
                    </>
                  )}
                  {selectedCall.linkedOsNumber && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-slate-700">O.S. #{selectedCall.linkedOsNumber}</span>
                    </>
                  )}
                </div>
                <h2 className="mt-1 text-lg font-bold text-slate-900 truncate">
                  {selectedCall.clientName}
                </h2>
              </div>

              <button
                type="button"
                onClick={() => setSelectedCall(null)}
                aria-label="Fechar detalhes"
                className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-100 rounded-lg transition-colors cursor-pointer shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-6 text-sm">
              {/* Localização e Datas */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pb-5 border-b border-slate-100">
                <div className="space-y-1">
                  <div className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                    <MapPin className="w-3.5 h-3.5 text-slate-400" />
                    <span>Endereço e Rota</span>
                  </div>
                  <p className="text-slate-900 font-medium leading-snug">{selectedCall.addressLabel}</p>
                  <p className="text-xs text-slate-600">Rota: {selectedCall.routeName}</p>
                </div>

                <div className="space-y-1.5 tabular-nums">
                  <div className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                    <Calendar className="w-3.5 h-3.5 text-slate-400" />
                    <span>Cronologia</span>
                  </div>
                  <div className="text-xs text-slate-700">
                    Abertura: <strong className="text-slate-900">{formatIsoDate(selectedCall.createdAtIso, "dd/MM/yyyy 'às' HH:mm")}</strong>
                  </div>
                  {selectedCall.forecastDate && (
                    <div className="text-xs text-amber-700">
                      Previsão de atendimento: <strong>{formatForecastDate(selectedCall.forecastDate)}</strong>
                    </div>
                  )}
                  {selectedCall.resolvedAtIso && (
                    <div className="text-xs text-emerald-700">
                      Conclusão: <strong>{formatIsoDate(selectedCall.resolvedAtIso, "dd/MM/yyyy 'às' HH:mm")}</strong>
                    </div>
                  )}
                </div>
              </div>

              {/* Descrição completa */}
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-slate-400" />
                  <span>Descrição do Chamado</span>
                </div>
                <p className="text-sm text-slate-800 leading-relaxed whitespace-pre-wrap">
                  {selectedCall.description || 'Sem descrição registrada.'}
                </p>
              </div>

              {/* Notas de Resolução */}
              {selectedCall.resolutionNotes && (
                <div className="space-y-1.5 pt-4 border-t border-slate-100">
                  <div className="text-xs font-medium text-emerald-700 flex items-center gap-1.5">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>Resolução / Encerramento</span>
                  </div>
                  <p className="text-sm text-slate-800 leading-relaxed whitespace-pre-wrap">
                    {selectedCall.resolutionNotes}
                  </p>
                </div>
              )}

              {/* Histórico recente de andamentos */}
              {selectedCall.recentUpdates && selectedCall.recentUpdates.length > 0 && (
                <div className="space-y-3 pt-4 border-t border-slate-100">
                  <div className="text-xs font-medium text-slate-500 flex items-center gap-1.5">
                    <MessageSquare className="w-3.5 h-3.5 text-slate-400" />
                    <span>Últimas Atualizações ({selectedCall.recentUpdates.length})</span>
                  </div>
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                    {selectedCall.recentUpdates.map((upd, idx) => (
                      <div key={idx} className="p-3.5 space-y-1">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-slate-900">{upd.authorName}</span>
                          <span className="text-slate-500 tabular-nums">
                            {formatIsoDate(upd.createdAtIso, "dd/MM/yyyy 'às' HH:mm")}
                          </span>
                        </div>
                        <p className="text-xs text-slate-700 leading-relaxed whitespace-pre-wrap">
                          {upd.content}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="px-6 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between">
              <span className="text-xs text-slate-500">Visualização somente leitura</span>
              <button
                type="button"
                onClick={() => setSelectedCall(null)}
                className="px-4 py-2 text-xs font-semibold text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
              >
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
