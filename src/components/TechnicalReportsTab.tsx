import React, { useState, useEffect, useMemo } from 'react';
import {
  Camera,
  Check,
  Edit3,
  Eye,
  FileCheck2,
  Loader2,
  Printer,
  RefreshCw,
  Search,
  Trash2,
  X,
  AlertCircle
} from 'lucide-react';
import { Client, ServiceCompanyConfig, TechnicalReport, UserRole } from '../types';
import { dataService } from '../services/dataService';
import { cn, normalizeText } from '../lib/utils';
import {
  TechnicalReportModal,
  useTechnicalReportPrint,
  formatShortBrDate,
  DEFAULT_LEFRIO_COMPANY
} from './TechnicalReportModal';

export interface TechnicalReportsTabProps {
  clients: Client[];
  userRole: UserRole;
  managerClientId?: string;
  currentUserName: string;
  getCompanyConfig: (companyId?: string) => ServiceCompanyConfig;
  refreshTrigger?: number;
  onReportDeleted?: (serviceOrderId: string) => void;
}

export const TechnicalReportsTab: React.FC<TechnicalReportsTabProps> = ({
  clients,
  userRole,
  managerClientId,
  currentUserName,
  getCompanyConfig,
  refreshTrigger = 0,
  onReportDeleted
}) => {
  const [reports, setReports] = useState<TechnicalReport[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [clientFilter, setClientFilter] = useState<string>('all');
  const [selectedReport, setSelectedReport] = useState<TechnicalReport | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const { triggerPrint, renderPrintPortal } = useTechnicalReportPrint();

  const canEdit = userRole !== UserRole.MANAGER && userRole !== UserRole.TECHNICIAN;
  const canDelete = userRole === UserRole.ADMIN || userRole === UserRole.ASSISTANT;

  const loadReports = async () => {
    setLoading(true);
    setError(null);
    try {
      const effectiveClient = userRole === UserRole.MANAGER ? managerClientId : undefined;
      const list = await dataService.getTechnicalReports(effectiveClient);
      setReports(list);
    } catch (err: any) {
      console.error('[TechnicalReportsTab] Erro ao carregar laudos:', err);
      setError('Não foi possível carregar os laudos técnicos. Tente atualizar.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadReports();
  }, [managerClientId, userRole, refreshTrigger]);

  const availableClients = useMemo(() => {
    const map = new Map<string, string>();
    reports.forEach((r) => {
      if (r.clientId && r.clientName) {
        map.set(r.clientId, r.clientName);
      }
    });
    clients.forEach((c) => {
      if (map.has(c.id)) map.set(c.id, c.name);
    });
    return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [reports, clients]);

  const filteredReports = useMemo(() => {
    const q = normalizeText(searchQuery.trim());
    return reports.filter((r) => {
      if (clientFilter !== 'all' && r.clientId !== clientFilter) return false;
      if (!q) return true;
      const haystack = normalizeText(
        [
          r.osNumber,
          r.externalOs,
          r.clientName,
          r.addressLabel,
          r.equipmentName,
          r.equipmentBrand,
          r.equipmentSector,
          r.equipmentPatrimony,
          r.verdict,
          r.defectPresented,
          r.inspectionPerformed,
          r.recommendedSolution,
          r.technicianNames,
          r.coordinatorName
        ]
          .filter(Boolean)
          .join(' ')
      );
      return haystack.includes(q);
    });
  }, [reports, searchQuery, clientFilter]);

  const handleConfirmDelete = async (report: TechnicalReport) => {
    setDeletingId(report.id);
    try {
      await dataService.deleteTechnicalReport(report.id, report.serviceOrderId, currentUserName);
      setReports((prev) => prev.filter((item) => item.id !== report.id));
      setConfirmDeleteId(null);
      if (onReportDeleted && report.serviceOrderId) {
        onReportDeleted(report.serviceOrderId);
      }
    } catch (err: any) {
      console.error('[TechnicalReportsTab] Erro ao excluir laudo:', err);
      setError(err?.message || 'Não foi possível excluir o laudo técnico.');
    } finally {
      setDeletingId(null);
    }
  };

  const resolveCompany = (companyId?: string): ServiceCompanyConfig => {
    try {
      return getCompanyConfig(companyId) || DEFAULT_LEFRIO_COMPANY;
    } catch {
      return DEFAULT_LEFRIO_COMPANY;
    }
  };

  return (
    <div className="space-y-4 no-print">
      {/* Barra de Cabeçalho, Busca e Filtros */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-3xs space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-blue-50 text-blue-700 border border-blue-100 flex items-center justify-center shrink-0">
              <FileCheck2 className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-black text-slate-900 uppercase tracking-wide">
                Laudos Técnicos Emitidos
              </h2>
              <p className="text-xs text-slate-500 font-medium">
                Consulte, edite e imprima em A4 os laudos gerados a partir das Ordens de Serviço.
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 self-start sm:self-center">
            <span className="text-xs font-bold text-slate-600 bg-slate-100 border border-slate-200 px-3 py-1.5 rounded-lg tabular-nums">
              {filteredReports.length} {filteredReports.length === 1 ? 'laudo' : 'laudos'}
            </span>
            <button
              type="button"
              onClick={loadReports}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white hover:bg-slate-50 border border-slate-200 text-xs font-bold text-slate-700 transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} />
              Atualizar
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
          <div className="md:col-span-8 relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Buscar por nº da O.S., cliente, endereço, equipamento, patrimônio, parecer ou texto..."
              className="w-full pl-9 pr-8 py-2 bg-slate-50 focus:bg-white border border-slate-200 focus:border-blue-500 rounded-xl text-xs font-medium text-slate-800 outline-none transition-all"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                title="Limpar busca"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="md:col-span-4">
            <select
              value={clientFilter}
              onChange={(e) => setClientFilter(e.target.value)}
              disabled={userRole === UserRole.MANAGER}
              className="w-full py-2 px-3 bg-slate-50 focus:bg-white border border-slate-200 focus:border-blue-500 rounded-xl text-xs font-semibold text-slate-700 outline-none"
            >
              <option value="all">Todos os Clientes ({reports.length})</option>
              {availableClients.map(([id, name]) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {error && (
        <div className="bg-rose-50 border border-rose-200 text-rose-800 rounded-xl px-4 py-3 text-xs font-semibold flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={() => setError(null)}
            className="p-0.5 hover:bg-rose-100 rounded cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Listagem */}
      <div className="bg-white border border-slate-200 rounded-2xl shadow-3xs overflow-hidden">
        {loading ? (
          <div className="flex flex-col items-center justify-center py-20 gap-3 text-slate-400">
            <Loader2 className="w-7 h-7 animate-spin text-blue-600" />
            <span className="text-xs font-bold uppercase tracking-wider">Carregando laudos técnicos...</span>
          </div>
        ) : filteredReports.length === 0 ? (
          <div className="py-16 px-6 text-center space-y-2">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 text-slate-400 flex items-center justify-center mx-auto">
              <FileCheck2 className="w-6 h-6" />
            </div>
            <p className="text-sm font-black text-slate-700">
              {reports.length === 0
                ? 'Nenhum laudo técnico emitido ainda'
                : 'Nenhum laudo encontrado para este filtro'}
            </p>
            <p className="text-xs text-slate-500 max-w-md mx-auto">
              {reports.length === 0
                ? 'Abra qualquer Ordem de Serviço e clique em "Gerar Laudo" para criar, assinar e arquivar um laudo técnico formal.'
                : 'Tente limpar a busca ou selecionar outro cliente.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/90 border-b border-slate-200 text-[10px] font-black uppercase tracking-wider text-slate-500">
                  <th className="py-3 px-4 whitespace-nowrap">O.S. / Data</th>
                  <th className="py-3 px-4">Cliente / Endereço</th>
                  <th className="py-3 px-4">Equipamento</th>
                  <th className="py-3 px-4">Parecer / Resumo</th>
                  <th className="py-3 px-4 text-right whitespace-nowrap">Ações</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredReports.map((report) => {
                  const photoCount = Array.isArray(report.photos) ? report.photos.length : 0;
                  const isConfirmingDelete = confirmDeleteId === report.id;
                  const isDeleting = deletingId === report.id;

                  return (
                    <tr key={report.id} className="hover:bg-slate-50/70 transition-colors align-top">
                      <td className="py-3 px-4 whitespace-nowrap">
                        <div className="font-black text-blue-700">#{report.osNumber}</div>
                        {report.externalOs && (
                          <div className="text-[10px] font-semibold text-slate-500">Ext.: {report.externalOs}</div>
                        )}
                        <div className="text-[11px] font-semibold text-slate-600 mt-0.5 tabular-nums">
                          {formatShortBrDate(report.issueDate)}
                        </div>
                      </td>

                      <td className="py-3 px-4 min-w-[210px] max-w-[280px]">
                        <div className="font-black text-slate-900 uppercase leading-snug">
                          {report.clientName}
                        </div>
                        <div className="text-[11px] text-slate-600 uppercase leading-snug mt-0.5">
                          {report.addressLabel || 'Endereço não informado'}
                        </div>
                      </td>

                      <td className="py-3 px-4 min-w-[180px] max-w-[240px]">
                        <div className="font-bold text-slate-800 uppercase leading-snug">
                          {report.equipmentName || 'Equipamento não informado'}
                        </div>
                        <div className="text-[11px] text-slate-500 uppercase mt-0.5">
                          {[report.equipmentSector, report.equipmentBrand, report.equipmentBtus]
                            .filter(Boolean)
                            .join(' • ') || '—'}
                        </div>
                        {report.equipmentPatrimony && (
                          <div className="text-[10px] font-bold text-slate-500 mt-0.5">
                            Patrimônio: {report.equipmentPatrimony}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4 min-w-[240px] max-w-[360px]">
                        {report.verdict && (
                          <div className="text-[10.5px] font-black text-slate-900 uppercase mb-1">
                            {report.verdict}
                          </div>
                        )}
                        <p className="text-[11px] text-slate-600 line-clamp-2 uppercase leading-relaxed">
                          {report.recommendedSolution || report.inspectionPerformed || report.defectPresented || '—'}
                        </p>
                        <div className="flex items-center gap-3 mt-1.5 text-[10px] font-semibold text-slate-500">
                          {photoCount > 0 && (
                            <span className="inline-flex items-center gap-1 text-slate-600">
                              <Camera className="w-3 h-3" /> {photoCount} {photoCount === 1 ? 'foto' : 'fotos'}
                            </span>
                          )}
                          {report.technicianNames && (
                            <span className="truncate max-w-[150px] uppercase">Téc.: {report.technicianNames}</span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        {isConfirmingDelete ? (
                          <div className="inline-flex items-center gap-1.5 bg-rose-50 border border-rose-200 rounded-lg px-2 py-1">
                            <span className="text-[10px] font-black text-rose-800 uppercase">Excluir?</span>
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={() => handleConfirmDelete(report)}
                              className="p-1 rounded bg-rose-600 hover:bg-rose-700 text-white cursor-pointer disabled:opacity-50"
                              title="Confirmar exclusão"
                            >
                              {isDeleting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                            </button>
                            <button
                              type="button"
                              disabled={isDeleting}
                              onClick={() => setConfirmDeleteId(null)}
                              className="p-1 rounded bg-white hover:bg-slate-100 text-slate-600 border border-slate-200 cursor-pointer"
                              title="Cancelar"
                            >
                              <X className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() =>
                                triggerPrint(
                                  report,
                                  resolveCompany(report.serviceCompany),
                                  currentUserName.trim().toUpperCase()
                                )
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-bold transition-colors cursor-pointer"
                              title="Imprimir ou salvar laudo em PDF"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              <span>PDF</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => setSelectedReport(report)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200 text-[11px] font-bold transition-colors cursor-pointer"
                              title={canEdit ? 'Abrir e editar laudo' : 'Visualizar laudo'}
                            >
                              {canEdit ? <Edit3 className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                              <span>{canEdit ? 'Editar' : 'Ver'}</span>
                            </button>
                            {canDelete && (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(report.id)}
                                className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 border border-transparent hover:border-rose-200 transition-colors cursor-pointer"
                                title="Excluir laudo"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Modal de Visualização / Edição do Laudo selecionado */}
      {selectedReport && (
        <TechnicalReportModal
          mode="standalone"
          initialReport={selectedReport}
          company={resolveCompany(selectedReport.serviceCompany)}
          currentUserName={currentUserName}
          readOnly={!canEdit}
          onClose={() => setSelectedReport(null)}
          onSaved={(saved) => {
            setReports((prev) => prev.map((item) => (item.id === saved.id ? saved : item)));
            setSelectedReport(saved);
          }}
        />
      )}

      {renderPrintPortal()}
    </div>
  );
};
