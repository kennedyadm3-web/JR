import React, { useState, useEffect, useMemo } from 'react';
import { dataService } from '../services/dataService';
import { Address, Client, MaintenanceRecord, MaintenanceStatus, RouteConfiguration } from '../types';
import { format } from 'date-fns';
import { ChevronDown, ChevronRight, Loader2, MapPin, RefreshCw } from 'lucide-react';
import { cn, getCanonicalRouteName, normalizeText, parseFlexibleDate } from '../lib/utils';

interface MacroTableProps {
  currentMonthStr: string;
  addresses: Address[];
  clients: Client[];
  routeConfigs: RouteConfiguration[];
  searchTerm?: string;
}

export const MacroTable = ({
  currentMonthStr,
  addresses,
  clients,
  routeConfigs,
  searchTerm = ''
}: MacroTableProps) => {
  const [expandedRoutes, setExpandedRoutes] = useState<Record<string, boolean>>({});
  const [loadedRoutes, setLoadedRoutes] = useState<Record<string, boolean>>({});
  const [loadingRoutes, setLoadingRoutes] = useState<Record<string, boolean>>({});
  const [routeErrors, setRouteErrors] = useState<Record<string, string | null>>({});
  const [routeRecordsMap, setRouteRecordsMap] = useState<Record<string, MaintenanceRecord[]>>({});

  const rollingMonths = useMemo(() => {
    const [yearStr, monthStr] = currentMonthStr.split('-');
    const year = parseInt(yearStr, 10);
    const month = parseInt(monthStr, 10) - 1; // 0-indexed month

    const result: { value: string; label: string }[] = [];
    const monthNamesAbbr = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

    for (let i = 2; i >= 0; i--) {
      const d = new Date(year, month - i, 1);
      const yStr = d.getFullYear().toString();
      const mStr = (d.getMonth() + 1).toString().padStart(2, '0');

      const abbr = monthNamesAbbr[d.getMonth()];
      const shortYear = d.getFullYear().toString().slice(-2);

      result.push({
        value: `${yStr}-${mStr}`,
        label: `${abbr}/${shortYear}`
      });
    }
    return result;
  }, [currentMonthStr]);

  const rollingMonthValues = useMemo(
    () => rollingMonths.map(m => m.value),
    [rollingMonths]
  );

  // Ao trocar o mês de referência, limpa o cache local de rotas carregadas sem disparar nenhuma busca automática
  useEffect(() => {
    setExpandedRoutes({});
    setLoadedRoutes({});
    setLoadingRoutes({});
    setRouteErrors({});
    setRouteRecordsMap({});
  }, [currentMonthStr]);

  const clientsById = useMemo(() => {
    const map = new Map<string, Client>();
    clients.forEach(c => {
      if (c?.id) map.set(c.id, c);
    });
    return map;
  }, [clients]);

  const rowsByRoute = useMemo(() => {
    const map: Record<string, Address[]> = {};
    addresses.forEach(addr => {
      const route = getCanonicalRouteName(addr.route, routeConfigs);
      if (!map[route]) map[route] = [];
      map[route].push(addr);
    });

    const normSearch = normalizeText(searchTerm);
    const routes = Object.keys(map).sort((a, b) => a.localeCompare(b, 'pt-BR'));

    return routes
      .map(route => {
        const config = routeConfigs.find(rc => {
          if (rc.id === route) return true;
          const canonC = getCanonicalRouteName(rc.routeName || rc.id, routeConfigs);
          return canonC.toLowerCase() === route.toLowerCase();
        });

        const sortedAddresses = [...map[route]].sort((a, b) => {
          const nameA = a.clientName || clientsById.get(a.clientId)?.name || '';
          const nameB = b.clientName || clientsById.get(b.clientId)?.name || '';
          if (nameA && nameB) {
            const comp = nameA.localeCompare(nameB, 'pt-BR');
            if (comp !== 0) return comp;
          } else if (!nameA && nameB) {
            return 1;
          } else if (nameA && !nameB) {
            return -1;
          }
          return (a.street || '').localeCompare(b.street || '', 'pt-BR');
        });

        if (!normSearch) {
          return {
            route,
            config,
            addresses: sortedAddresses,
            allAddressIds: sortedAddresses.map(a => a.id)
          };
        }

        const routeMatches = normalizeText(route).includes(normSearch);
        const filteredAddresses = routeMatches
          ? sortedAddresses
          : sortedAddresses.filter(addr => {
              const clientName = addr.clientName || clientsById.get(addr.clientId)?.name || '';
              return (
                normalizeText(clientName).includes(normSearch) ||
                normalizeText(addr.street || '').includes(normSearch) ||
                normalizeText(addr.neighborhood || '').includes(normSearch) ||
                normalizeText(addr.city || '').includes(normSearch)
              );
            });

        return {
          route,
          config,
          addresses: filteredAddresses,
          allAddressIds: sortedAddresses.map(a => a.id)
        };
      })
      .filter(group => group.addresses.length > 0);
  }, [addresses, clientsById, routeConfigs, searchTerm]);

  const loadRouteData = async (
    routeName: string,
    addressIds: string[],
    forceRefresh: boolean = false
  ) => {
    if (loadingRoutes[routeName]) return;

    setExpandedRoutes(prev => ({ ...prev, [routeName]: true }));
    setLoadingRoutes(prev => ({ ...prev, [routeName]: true }));
    setRouteErrors(prev => ({ ...prev, [routeName]: null }));

    try {
      const fetched = await dataService.getRecordsForAddressesInMonths(
        addressIds,
        rollingMonthValues,
        { forceRefresh }
      );
      setRouteRecordsMap(prev => ({ ...prev, [routeName]: fetched }));
      setLoadedRoutes(prev => ({ ...prev, [routeName]: true }));
    } catch (e) {
      console.error(`Erro ao carregar dados trimestrais da rota ${routeName}:`, e);
      setRouteErrors(prev => ({
        ...prev,
        [routeName]: 'Não foi possível carregar os dados desta rota.'
      }));
    } finally {
      setLoadingRoutes(prev => ({ ...prev, [routeName]: false }));
    }
  };

  const handleToggleRoute = (routeName: string, addressIds: string[]) => {
    const isExpanded = Boolean(expandedRoutes[routeName]);
    const isLoaded = Boolean(loadedRoutes[routeName]);

    if (isExpanded) {
      setExpandedRoutes(prev => ({ ...prev, [routeName]: false }));
      return;
    }

    if (!isLoaded) {
      void loadRouteData(routeName, addressIds, false);
    } else {
      setExpandedRoutes(prev => ({ ...prev, [routeName]: true }));
    }
  };

  if (rowsByRoute.length === 0) {
    return (
      <div className="bg-white border border-gray-200 rounded-2xl shadow-sm px-4 py-12 text-center text-gray-400 font-medium text-sm">
        {searchTerm.trim()
          ? 'Nenhuma rota ou endereço encontrado para a busca informada.'
          : 'Nenhum endereço cadastrado.'}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Faixa informativa discreta */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs text-gray-500">
        <span>
          Clique em uma rota para carregar o histórico trimestral sob demanda (
          <strong className="text-gray-700">
            {rollingMonths.map(m => m.label).join(' • ')}
          </strong>
          ).
        </span>
        <span className="text-[11px] font-medium text-gray-400">
          {Object.values(loadedRoutes).filter(Boolean).length} de {rowsByRoute.length} rotas carregadas
        </span>
      </div>

      {rowsByRoute.map(group => {
        const isExpanded = Boolean(expandedRoutes[group.route]);
        const isLoaded = Boolean(loadedRoutes[group.route]);
        const isLoading = Boolean(loadingRoutes[group.route]);
        const routeError = routeErrors[group.route];
        const routeRecords = routeRecordsMap[group.route] || [];

        // Indexa os registros carregados por `${addressId}__${month}` para leitura O(1)
        const recordLookup = new Map<string, MaintenanceRecord>();
        for (const r of routeRecords) {
          if (r?.addressId && r?.month) {
            const key = `${r.addressId}__${r.month}`;
            const existing = recordLookup.get(key);
            if (!existing || r.status === MaintenanceStatus.COMPLETED) {
              recordLookup.set(key, r);
            }
          }
        }

        return (
          <div
            key={group.route}
            className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden transition-all"
          >
            {/* Cabeçalho clicável do card da rota */}
            <div
              onClick={() => handleToggleRoute(group.route, group.allAddressIds)}
              className="bg-gray-50/90 px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-3 cursor-pointer hover:bg-gray-100/70 transition-colors select-none"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                {isLoading ? (
                  <Loader2 className="w-4 h-4 text-blue-600 animate-spin shrink-0" />
                ) : isExpanded ? (
                  <ChevronDown className="w-4 h-4 text-gray-400 shrink-0" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-gray-400 shrink-0" />
                )}
                <MapPin className="w-4 h-4 text-blue-600 shrink-0" />
                <h3 className="font-bold text-gray-800 text-xs sm:text-sm uppercase tracking-wider truncate">
                  ROTA: {group.route}
                </h3>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                <span className="text-[11px] font-medium text-gray-500 bg-white px-2.5 py-1 rounded-lg border border-gray-200">
                  {group.addresses.length} {group.addresses.length === 1 ? 'endereço' : 'endereços'}
                </span>

                {/* Botão simples e discreto de carregamento / atualização da rota */}
                <button
                  type="button"
                  disabled={isLoading}
                  onClick={(e) => {
                    e.stopPropagation();
                    void loadRouteData(group.route, group.allAddressIds, isLoaded);
                  }}
                  className={cn(
                    "inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-all cursor-pointer disabled:opacity-60",
                    isLoaded
                      ? "bg-white text-gray-600 border-gray-200 hover:bg-gray-50 hover:text-blue-600 hover:border-blue-200"
                      : "bg-white text-blue-600 border-blue-200/80 hover:bg-blue-50"
                  )}
                  title={
                    isLoaded
                      ? 'Recarregar dados trimestrais desta rota'
                      : 'Carregar dados trimestrais desta rota'
                  }
                >
                  {isLoading ? (
                    <>
                      <Loader2 className="w-3 h-3 animate-spin" />
                      <span>Carregando...</span>
                    </>
                  ) : isLoaded ? (
                    <>
                      <RefreshCw className="w-3 h-3" />
                      <span>Atualizar</span>
                    </>
                  ) : (
                    <>
                      <RefreshCw className="w-3 h-3" />
                      <span>Carregar</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Conteúdo expandido da rota */}
            {isExpanded && (
              <div className="border-t border-gray-200">
                {isLoading && !isLoaded ? (
                  <div className="py-10 flex flex-col items-center justify-center gap-2 text-gray-500 text-xs font-medium">
                    <Loader2 className="w-5 h-5 text-blue-600 animate-spin" />
                    <span>Carregando histórico trimestral da rota...</span>
                  </div>
                ) : routeError ? (
                  <div className="py-8 px-4 text-center space-y-2">
                    <p className="text-xs font-medium text-rose-600">{routeError}</p>
                    <button
                      type="button"
                      onClick={() => void loadRouteData(group.route, group.allAddressIds, true)}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-gray-100 hover:bg-gray-200 text-gray-700 transition-colors cursor-pointer"
                    >
                      <RefreshCw className="w-3.5 h-3.5" />
                      Tentar novamente
                    </button>
                  </div>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm border-collapse">
                      <thead>
                        <tr className="bg-gray-50/70 border-b border-gray-200">
                          <th className="px-4 py-2.5 font-bold text-gray-700 text-xs min-w-[180px] border-r border-gray-100">
                            Cliente
                          </th>
                          <th className="px-4 py-2.5 font-bold text-gray-700 text-xs min-w-[240px] border-r border-gray-100">
                            Endereço
                          </th>
                          {rollingMonths.map(m => (
                            <th
                              key={m.value}
                              className="px-2 py-2.5 font-bold text-gray-500 text-center text-[11px] uppercase tracking-wider min-w-[70px] border-r border-gray-100 last:border-0"
                            >
                              {m.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {group.addresses.map(addr => (
                          <tr
                            key={addr.id}
                            className="border-b border-gray-100 last:border-b-0 hover:bg-gray-50/50 transition-colors"
                          >
                            <td className="px-4 py-2 text-xs font-bold text-gray-900 border-r border-gray-100">
                              {addr.clientName || clientsById.get(addr.clientId)?.name || 'Sem Cliente'}
                            </td>
                            <td className="px-4 py-2 text-xs font-medium text-gray-700 border-r border-gray-100">
                              {addr.street}
                            </td>
                            {rollingMonths.map(m => {
                              const record = recordLookup.get(`${addr.id}__${m.value}`);
                              const isCompleted = record?.status === MaintenanceStatus.COMPLETED;
                              let displayDate = '-';
                              if (isCompleted) {
                                const parsedDate = parseFlexibleDate(
                                  record?.executionDate || record?.completionDate
                                );
                                if (parsedDate) {
                                  displayDate = format(parsedDate, 'dd/MM');
                                }
                              }

                              return (
                                <td
                                  key={m.value}
                                  className="px-2 py-2 text-center border-r border-gray-100 last:border-0"
                                >
                                  {isCompleted ? (
                                    <span className="inline-block px-1.5 py-0.5 bg-emerald-50 text-emerald-700 text-[10px] font-bold rounded-lg border border-emerald-100/50 min-w-[40px]">
                                      {displayDate}
                                    </span>
                                  ) : (
                                    <span className="text-gray-300 font-medium">-</span>
                                  )}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
};
