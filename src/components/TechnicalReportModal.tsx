import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  Award,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eraser,
  Eye,
  FileCheck2,
  FileText,
  ImagePlus,
  Loader2,
  PenTool,
  Printer,
  RotateCcw,
  Save,
  Trash2,
  UserCheck,
  Wrench,
  X,
  AlertCircle
} from 'lucide-react';
import { TechnicalReport, TechnicalReportPhoto, ServiceCompanyConfig } from '../types';
import { dataService } from '../services/dataService';
import { CompanyLogo } from './CompanyLogo';
import { compressImageToBase64, isValidImageUrl } from '../lib/image-utils';
import { cn } from '../lib/utils';

const ENGINEER_STORAGE_KEY = 'lefrio_last_technical_report_engineer_v1';

const VERDICT_PRESETS = [
  'EQUIPAMENTO CONDENADO — SUBSTITUIÇÃO RECOMENDADA',
  'EQUIPAMENTO DESCONTINUADO — SEM PEÇAS DE REPOSIÇÃO',
  'REPARO ECONOMICAMENTE INVIÁVEL — SUBSTITUIÇÃO RECOMENDADA',
  'MANUTENÇÃO CORRETIVA COM TROCA DE COMPONENTES',
  'AVALIAÇÃO TÉCNICA CONCLUÍDA'
];

export const DEFAULT_LEFRIO_COMPANY: ServiceCompanyConfig = {
  id: 'lefrio',
  shortName: 'JR COMÉRCIO E SERVIÇOS (LEFRIO)',
  fullName: 'JR COMERCIO E SERVICOS DE CLIMATIZACAO LTDA',
  cnpj: '22.731.413/0002-60',
  ie: '247308110',
  im: '901424174',
  address: 'RUA DR. ELISIO ALVES PEROBA, 103 - ANTARES - MACEIO - AL',
  email: 'atendimentomaceio@lefrio.com.br',
  phone: '(82) 3221-1031'
};

export function formatIssueDateExtenso(dateStr?: string): string {
  const months = [
    'janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho',
    'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'
  ];
  if (dateStr && /^\d{4}-\d{2}-\d{2}/.test(dateStr)) {
    const [y, m, d] = dateStr.slice(0, 10).split('-').map(Number);
    if (y && m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${String(d).padStart(2, '0')} de ${months[m - 1]} de ${y}`;
    }
  }
  const now = new Date();
  return `${String(now.getDate()).padStart(2, '0')} de ${months[now.getMonth()]} de ${now.getFullYear()}`;
}

export function formatShortBrDate(dateStr?: string): string {
  if (!dateStr) return '-';
  if (/^\d{4}-\d{2}-\d{2}/.test(dateStr)) {
    const [y, m, d] = dateStr.slice(0, 10).split('-');
    return `${d}/${m}/${y}`;
  }
  return dateStr;
}

export function getTodayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

async function recompressDataUrlIfLarge(dataUrl: string, maxChars = 135000): Promise<string> {
  if (!dataUrl || !dataUrl.startsWith('data:image/') || dataUrl.length <= maxChars) {
    return dataUrl;
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const maxDim = 760;
        let w = img.width || 600;
        let h = img.height || 600;
        if (w > h && w > maxDim) {
          h = Math.round((h * maxDim) / w);
          w = maxDim;
        } else if (h >= w && h > maxDim) {
          w = Math.round((w * maxDim) / h);
          h = maxDim;
        }
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(10, w);
        canvas.height = Math.max(10, h);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(dataUrl);
          return;
        }
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        const compressed = canvas.toDataURL('image/jpeg', 0.55);
        resolve(compressed.length < dataUrl.length ? compressed : dataUrl);
      } catch {
        resolve(dataUrl);
      }
    };
    img.onerror = () => resolve(dataUrl);
    img.src = dataUrl;
  });
}

// ============================================================
// Folha Formal A4 para Pré-visualização e Impressão Isolada
// ============================================================
export interface TechnicalReportPrintableSheetProps {
  report: TechnicalReport;
  company: ServiceCompanyConfig;
  generatedByName?: string;
}

export const TechnicalReportPrintableSheet: React.FC<TechnicalReportPrintableSheetProps> = ({
  report,
  company,
  generatedByName
}) => {
  const isAlclima = company?.id === 'alclima' || (company?.shortName || '').toLowerCase().includes('al clima');
  const bannerBg = isAlclima ? 'bg-teal-50 border-teal-900' : 'bg-[#dce9f6] border-slate-900';
  const accentText = isAlclima ? 'text-teal-900' : 'text-[#0c4a6e]';

  const generatedAtStr = useMemo(() => {
    const now = new Date();
    const dd = String(now.getDate()).padStart(2, '0');
    const mm = String(now.getMonth() + 1).padStart(2, '0');
    const yyyy = now.getFullYear();
    const hh = String(now.getHours()).padStart(2, '0');
    const min = String(now.getMinutes()).padStart(2, '0');
    const sec = String(now.getSeconds()).padStart(2, '0');
    return `${dd}/${mm}/${yyyy} ${hh}:${min}:${sec}`;
  }, []);

  const validPhotos = (report.photos || []).filter((p) => p && isValidImageUrl(p.url));
  const photoCols = validPhotos.length >= 5 ? 'grid-cols-3' : 'grid-cols-2';
  const photoHeight = validPhotos.length >= 5 ? 'h-[125px]' : validPhotos.length >= 3 ? 'h-[145px]' : 'h-[175px]';

  const hasEngineerBlock = Boolean(
    (report.engineerName && report.engineerName.trim()) ||
    (report.engineerCrea && report.engineerCrea.trim())
  );

  const clientSubLine = [
    report.clientRepresentativeMatricula ? `Mat.: ${report.clientRepresentativeMatricula}` : '',
    report.clientRepresentativeRole || ''
  ]
    .filter(Boolean)
    .join(' • ');

  return (
    <div className="bg-white text-slate-900 w-full max-w-[210mm] mx-auto px-7 py-6 sm:px-9 sm:py-7 font-sans text-[11.5px] leading-snug print:px-0 print:py-0 print:max-w-none flex flex-col justify-between min-h-[268mm] print:min-h-[272mm]">
      <div>
        {/* Cabeçalho Corporativo */}
        <div className="flex items-start justify-between gap-4 pb-3 border-b border-slate-300">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="shrink-0 flex items-center justify-center pt-0.5">
              <CompanyLogo
                companyId={company.id}
                logoUrl={company.logoUrl}
                className="w-16 h-14 object-contain"
                alt={company.shortName || company.fullName}
              />
            </div>
            <div className="text-[10px] leading-[1.38] text-slate-800 min-w-0">
              <p className="font-black text-[11.5px] uppercase tracking-tight text-slate-950">
                {company.fullName}
              </p>
              <p className="font-semibold">
                CNPJ: {company.cnpj}
                {company.ie ? ` - IE: ${company.ie}` : ''}
                {company.im ? ` - IM: ${company.im}` : ''}
              </p>
              {company.address && <p className="uppercase">{company.address}</p>}
              <p>
                {company.email ? `E-mail: ${company.email}` : ''}
                {company.email && company.phone ? ' - ' : ''}
                {company.phone ? `Telefone: ${company.phone}` : ''}
              </p>
            </div>
          </div>

          <div className="text-right text-[9.5px] leading-[1.4] text-slate-700 shrink-0 whitespace-nowrap">
            <p className="font-semibold">Página: 1 de 1</p>
            <p>
              Usuário: <span className="font-bold uppercase">{generatedByName || report.createdByName || 'ADMINISTRATIVO'}</span>
            </p>
            <p>Gerado em: {generatedAtStr}</p>
          </div>
        </div>

        {/* Data por extenso alinhada à direita (idêntico ao modelo oficial) */}
        <div className="text-right mt-3 mb-2">
          <span className="text-[11px] font-bold text-slate-900">
            {formatIssueDateExtenso(report.issueDate)}
          </span>
        </div>

        {/* Faixa de Título Formal */}
        <div className={cn('border-[1.5px] py-1.5 px-3 text-center mb-4', bannerBg)}>
          <h1 className={cn('text-[13.5px] font-black uppercase tracking-wider', accentText)}>
            LAUDO TÉCNICO — O.S.: {report.osNumber}
            {report.externalOs ? `  |  O.S. EXTERNA: ${report.externalOs}` : ''}
          </h1>
        </div>

        {/* Identificação do Cliente e Equipamento */}
        <div className="space-y-1.5 pb-3.5 mb-4 border-b border-slate-200 text-[11px]">
          <div className="leading-snug">
            <span className="font-black uppercase text-slate-900">Cliente: </span>
            <span className="font-bold uppercase text-slate-950">{report.clientName}</span>
            {report.clientCnpj && (
              <>
                <span className="font-black uppercase text-slate-900"> — CNPJ: </span>
                <span className="font-bold text-slate-950">{report.clientCnpj}</span>
              </>
            )}
          </div>
          {report.addressLabel && (
            <div className="leading-snug">
              <span className="font-black uppercase text-slate-900">Endereço: </span>
              <span className="font-semibold uppercase text-slate-900">{report.addressLabel}</span>
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1 pt-2">
            <div>
              <span className="font-black uppercase text-slate-900">Setor: </span>
              <span className="font-semibold uppercase text-slate-900">{report.equipmentSector || 'NÃO INFORMADO'}</span>
            </div>
            <div>
              <span className="font-black uppercase text-slate-900">Equipamento: </span>
              <span className="font-semibold uppercase text-slate-900">{report.equipmentName || 'NÃO INFORMADO'}</span>
            </div>
            <div>
              <span className="font-black uppercase text-slate-900">Marca: </span>
              <span className="font-semibold uppercase text-slate-900">{report.equipmentBrand || 'NÃO INFORMADA'}</span>
            </div>
            <div>
              <span className="font-black uppercase text-slate-900">BTUs: </span>
              <span className="font-semibold uppercase text-slate-900">{report.equipmentBtus || 'NÃO INFORMADO'}</span>
            </div>
            {report.equipmentPatrimony && (
              <div>
                <span className="font-black uppercase text-slate-900">Patrimônio: </span>
                <span className="font-semibold uppercase text-slate-900">{report.equipmentPatrimony}</span>
              </div>
            )}
            {report.technicianNames && (
              <div>
                <span className="font-black uppercase text-slate-900">Técnico(s): </span>
                <span className="font-semibold uppercase text-slate-900">{report.technicianNames}</span>
              </div>
            )}
          </div>

          {report.verdict && (
            <div className="mt-2.5 pt-2 border-t border-slate-200/80 flex items-center gap-2">
              <span className="font-black uppercase text-[10px] tracking-wider px-2 py-0.5 border border-slate-800 bg-slate-100 text-slate-900 shrink-0">
                PARECER TÉCNICO
              </span>
              <span className="font-black uppercase text-[11px] text-slate-950">
                {report.verdict}
              </span>
            </div>
          )}
        </div>

        {/* Seções Técnicas Principais */}
        <div className="space-y-3.5 mb-5">
          <div>
            <h2 className="text-[11px] font-black uppercase tracking-wide text-slate-950 mb-1">
              DEFEITO APRESENTADO:
            </h2>
            <p className="text-[11px] font-medium uppercase text-slate-900 whitespace-pre-wrap leading-relaxed bg-slate-50/70 border-l-2 border-slate-400 pl-2.5 py-1.5 print:bg-transparent">
              {report.defectPresented || 'NÃO INFORMADO.'}
            </p>
          </div>

          <div>
            <h2 className="text-[11px] font-black uppercase tracking-wide text-slate-950 mb-1">
              PERÍCIA REALIZADA:
            </h2>
            <p className="text-[11px] font-medium uppercase text-slate-900 whitespace-pre-wrap leading-relaxed bg-slate-50/70 border-l-2 border-slate-400 pl-2.5 py-1.5 print:bg-transparent">
              {report.inspectionPerformed || 'NÃO INFORMADA.'}
            </p>
          </div>

          <div>
            <h2 className="text-[11px] font-black uppercase tracking-wide text-slate-950 mb-1">
              SOLUÇÃO RECOMENDADA:
            </h2>
            <p className="text-[11px] font-medium uppercase text-slate-900 whitespace-pre-wrap leading-relaxed bg-slate-50/70 border-l-2 border-slate-800 pl-2.5 py-1.5 print:bg-transparent">
              {report.recommendedSolution || 'NÃO INFORMADA.'}
            </p>
          </div>
        </div>

        {/* Evidências Fotográficas */}
        {validPhotos.length > 0 && (
          <div className="mb-5">
            <h2 className="text-[10.5px] font-black uppercase tracking-wide text-slate-950 mb-2">
              REGISTRO FOTOGRÁFICO ({validPhotos.length} {validPhotos.length === 1 ? 'IMAGEM' : 'IMAGENS'}):
            </h2>
            <div className={cn('grid gap-3', photoCols)}>
              {validPhotos.map((photo, idx) => (
                <div
                  key={idx}
                  className="border border-slate-300 rounded-sm overflow-hidden bg-white break-inside-avoid flex flex-col"
                >
                  <div className={cn('w-full bg-slate-50 flex items-center justify-center overflow-hidden', photoHeight)}>
                    <img
                      src={photo.url}
                      alt={photo.caption || `Evidência fotográfica ${idx + 1}`}
                      className="w-full h-full object-contain"
                    />
                  </div>
                  {photo.caption && (
                    <div className="px-2 py-1 border-t border-slate-200 text-[9.5px] font-semibold uppercase text-slate-700 text-center">
                      {photo.caption}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Rodapé: Carimbo CREA opcional + 3 Assinaturas */}
      <div className="pt-4 mt-auto break-inside-avoid">
        {hasEngineerBlock && (
          <div className="flex justify-end mb-5">
            <div className="border border-slate-400/80 px-4 py-2 text-center min-w-[210px] rounded-xs">
              <p className="text-[9px] font-black uppercase tracking-wider text-slate-700">
                {company.shortName}
              </p>
              {report.engineerName && (
                <p className="text-[10.5px] font-black text-slate-950 mt-0.5">
                  {report.engineerName}
                </p>
              )}
              {report.engineerTitle && (
                <p className="text-[9.5px] font-semibold text-slate-800">
                  {report.engineerTitle}
                </p>
              )}
              {report.engineerCrea && (
                <p className="text-[9.5px] font-bold text-slate-900">
                  {report.engineerCrea.toUpperCase().includes('CREA') ? report.engineerCrea : `CREA: ${report.engineerCrea}`}
                </p>
              )}
            </div>
          </div>
        )}

        <div className="grid grid-cols-3 gap-6 items-end pt-2">
          {/* 1. Técnico Responsável */}
          <div className="text-center flex flex-col items-center">
            <div className="h-14 w-full flex items-end justify-center pb-1">
              {isValidImageUrl(report.techSignature) ? (
                <img
                  src={report.techSignature}
                  alt="Assinatura Técnico"
                  className="max-h-14 max-w-full object-contain"
                />
              ) : report.authenticatedTeam ? (
                <span className="text-[8.5px] font-bold text-slate-600 uppercase leading-tight px-1">
                  Validado digitalmente
                </span>
              ) : null}
            </div>
            <div className="w-full border-t border-slate-900 pt-1">
              <p className="text-[10px] font-black uppercase text-slate-950 truncate">
                {report.technicianNames || 'TÉCNICO RESPONSÁVEL'}
              </p>
              <p className="text-[9px] font-semibold text-slate-600">
                Técnico Responsável
              </p>
            </div>
          </div>

          {/* 2. Coordenador Administrativo */}
          <div className="text-center flex flex-col items-center">
            <div className="h-14 w-full flex items-end justify-center pb-1">
              {isValidImageUrl(report.coordinatorSignature) && (
                <img
                  src={report.coordinatorSignature}
                  alt="Assinatura Coordenador Administrativo"
                  className="max-h-14 max-w-full object-contain"
                />
              )}
            </div>
            <div className="w-full border-t border-slate-900 pt-1">
              <p className="text-[10px] font-black uppercase text-slate-950 truncate">
                {report.coordinatorName || 'COORDENAÇÃO ADMINISTRATIVA'}
              </p>
              <p className="text-[9px] font-semibold text-slate-600">
                {report.coordinatorRole || 'Coordenador Administrativo'}
              </p>
            </div>
          </div>

          {/* 3. Responsável pelo Cliente */}
          <div className="text-center flex flex-col items-center">
            <div className="h-14 w-full flex items-end justify-center pb-1">
              {isValidImageUrl(report.clientSignature) && (
                <img
                  src={report.clientSignature}
                  alt="Assinatura Cliente"
                  className="max-h-14 max-w-full object-contain"
                />
              )}
            </div>
            <div className="w-full border-t border-slate-900 pt-1">
              <p className="text-[10px] font-black uppercase text-slate-950 truncate">
                {report.clientRepresentative || 'RESPONSÁVEL PELO CLIENTE'}
              </p>
              <p className="text-[9px] font-semibold text-slate-600 truncate">
                {clientSubLine || 'Ciente do Cliente'}
              </p>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

// ============================================================
// Portal Isolado de Impressão A4 (zero window.open / iframe safe)
// ============================================================
export function useTechnicalReportPrint() {
  const [printPayload, setPrintPayload] = useState<{
    report: TechnicalReport;
    company: ServiceCompanyConfig;
    generatedByName?: string;
  } | null>(null);

  const cleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      if (cleanupRef.current) cleanupRef.current();
    };
  }, []);

  const triggerPrint = (
    report: TechnicalReport,
    company: ServiceCompanyConfig,
    generatedByName?: string
  ) => {
    setPrintPayload({ report, company, generatedByName });

    const cleanup = () => {
      document.body.classList.remove('printing-technical-report-only');
      window.removeEventListener('afterprint', cleanup);
      cleanupRef.current = null;
    };

    if (cleanupRef.current) cleanupRef.current();
    cleanupRef.current = cleanup;

    document.body.classList.add('printing-technical-report-only');
    window.addEventListener('afterprint', cleanup);

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        setTimeout(() => {
          window.print();
          // Fallback caso afterprint não dispare em alguns browsers/iframes
          setTimeout(() => {
            if (document.body.classList.contains('printing-technical-report-only')) {
              cleanup();
            }
          }, 1500);
        }, 120);
      });
    });
  };

  const renderPrintPortal = () => {
    if (!printPayload || typeof document === 'undefined') return null;
    let container = document.getElementById('technical-report-print-root');
    if (!container) {
      container = document.createElement('div');
      container.id = 'technical-report-print-root';
      container.className = 'hidden';
      document.body.appendChild(container);
    }
    return createPortal(
      <TechnicalReportPrintableSheet
        report={printPayload.report}
        company={printPayload.company}
        generatedByName={printPayload.generatedByName}
      />,
      container
    );
  };

  return { triggerPrint, renderPrintPortal };
}

// ============================================================
// Pad de Assinatura Digital para o Coordenador Administrativo
// ============================================================
const CoordinatorSignaturePad: React.FC<{
  value: string;
  onChange: (dataUrl: string) => void;
  disabled?: boolean;
}> = ({ value, onChange, disabled }) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const isDrawingRef = useRef(false);
  const hasStrokeRef = useRef(false);
  const [isRedrawing, setIsRedrawing] = useState(!isValidImageUrl(value));

  useEffect(() => {
    if (!isValidImageUrl(value)) {
      setIsRedrawing(true);
    }
  }, [value]);

  const getPoint = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height
    };
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    canvas.setPointerCapture(e.pointerId);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { x, y } = getPoint(e);
    ctx.strokeStyle = '#1e3a8a';
    ctx.lineWidth = 2.4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    ctx.moveTo(x, y);
    isDrawingRef.current = true;
    hasStrokeRef.current = true;
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current || disabled) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    const { x, y } = getPoint(e);
    ctx.lineTo(x, y);
    ctx.stroke();
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!isDrawingRef.current) return;
    isDrawingRef.current = false;
    const canvas = canvasRef.current;
    if (!canvas) return;
    try {
      canvas.releasePointerCapture(e.pointerId);
    } catch {
      // ignore
    }
    if (hasStrokeRef.current) {
      const dataUrl = canvas.toDataURL('image/png');
      onChange(dataUrl);
    }
  };

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (canvas) {
      const ctx = canvas.getContext('2d');
      ctx?.clearRect(0, 0, canvas.width, canvas.height);
    }
    hasStrokeRef.current = false;
    onChange('');
    setIsRedrawing(true);
  };

  if (!isRedrawing && isValidImageUrl(value)) {
    return (
      <div className="space-y-1.5">
        <div className="h-24 w-full rounded-lg border border-emerald-200 bg-emerald-50/40 flex items-center justify-center p-2">
          <img src={value} alt="Assinatura do Coordenador" className="max-h-20 max-w-full object-contain" />
        </div>
        {!disabled && (
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold text-emerald-700 flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3" /> Assinatura digital anexada
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  onChange('');
                  setIsRedrawing(true);
                }}
                className="text-[10px] font-bold text-slate-600 hover:text-blue-700 px-2 py-0.5 rounded border border-slate-200 bg-white cursor-pointer"
              >
                Refazer
              </button>
              <button
                type="button"
                onClick={clearCanvas}
                className="text-[10px] font-bold text-rose-600 hover:text-rose-700 px-2 py-0.5 rounded border border-rose-200 bg-white cursor-pointer"
              >
                Deixar em branco
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-1.5">
      <div className="relative rounded-lg border border-dashed border-slate-300 bg-white overflow-hidden">
        <canvas
          ref={canvasRef}
          width={420}
          height={120}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          className={cn(
            'w-full h-24 touch-none block',
            disabled ? 'cursor-not-allowed bg-slate-50' : 'cursor-crosshair'
          )}
        />
        {!value && (
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-[10px] font-semibold text-slate-400 select-none">
            Assine aqui com mouse ou toque (ou deixe em branco para assinar no papel)
          </span>
        )}
      </div>
      {!disabled && (
        <div className="flex items-center justify-between">
          <span className="text-[10px] text-slate-500 font-medium">
            {value ? 'Assinatura capturada' : 'Opcional — linha em branco na impressão'}
          </span>
          {value && (
            <button
              type="button"
              onClick={clearCanvas}
              className="inline-flex items-center gap-1 text-[10px] font-bold text-rose-600 hover:text-rose-700 cursor-pointer"
            >
              <Eraser className="w-3 h-3" /> Limpar
            </button>
          )}
        </div>
      )}
    </div>
  );
};

// ============================================================
// Modal / Editor Completo de Laudo Técnico
// ============================================================
export interface TechnicalReportSourceOrderData {
  serviceOrderId: string;
  osNumber: string;
  externalOs?: string;
  serviceCompany?: string;
  clientId: string;
  clientName: string;
  clientCnpj?: string;
  addressId?: string;
  addressLabel: string;
  equipmentId?: string;
  equipmentName?: string;
  equipmentBrand?: string;
  equipmentBtus?: string;
  equipmentSector?: string;
  equipmentPatrimony?: string;
  description: string;
  diagnosis: string;
  solution: string;
  photos: string[];
  mediaExternalized?: boolean;
  technicianNames: string;
  techSignature?: string;
  authenticatedTeam?: string;
  clientRepresentative?: string;
  clientRepresentativeMatricula?: string;
  clientRepresentativeRole?: string;
  clientSignature?: string;
  clientSignatureDate?: string;
}

export interface TechnicalReportModalProps {
  mode: 'from_os' | 'standalone';
  sourceOrder?: TechnicalReportSourceOrderData;
  initialReport?: TechnicalReport | null;
  company: ServiceCompanyConfig;
  currentUserName: string;
  readOnly?: boolean;
  onBackToOS?: () => void;
  onClose: () => void;
  onSaved?: (savedReport: TechnicalReport) => void;
}

interface SelectablePhotoItem {
  url: string;
  selected: boolean;
  caption: string;
  fromOS?: boolean;
}

export const TechnicalReportModal: React.FC<TechnicalReportModalProps> = ({
  mode,
  sourceOrder,
  initialReport,
  company,
  currentUserName,
  readOnly = false,
  onBackToOS,
  onClose,
  onSaved
}) => {
  const [isLoadingInitial, setIsLoadingInitial] = useState(mode === 'from_os' && !initialReport);
  const [existingReportId, setExistingReportId] = useState<string | undefined>(initialReport?.id);
  const [existingCreatedAt, setExistingCreatedAt] = useState<any>(initialReport?.createdAt);
  const [activeView, setActiveView] = useState<'edit' | 'preview'>(readOnly ? 'preview' : 'edit');

  // Campos principais do Laudo
  const [issueDate, setIssueDate] = useState(initialReport?.issueDate || getTodayIsoDate());
  const [verdict, setVerdict] = useState(initialReport?.verdict || '');
  const [defectPresented, setDefectPresented] = useState(
    initialReport?.defectPresented ?? sourceOrder?.description ?? ''
  );
  const [inspectionPerformed, setInspectionPerformed] = useState(
    initialReport?.inspectionPerformed ?? sourceOrder?.diagnosis ?? ''
  );
  const [recommendedSolution, setRecommendedSolution] = useState(
    initialReport?.recommendedSolution ?? sourceOrder?.solution ?? ''
  );

  // Fotos selecionáveis
  const [photoItems, setPhotoItems] = useState<SelectablePhotoItem[]>([]);

  // Assinaturas e responsáveis
  const [technicianNames, setTechnicianNames] = useState(
    initialReport?.technicianNames ?? sourceOrder?.technicianNames ?? ''
  );
  const [techSignature, setTechSignature] = useState(
    initialReport?.techSignature ?? sourceOrder?.techSignature ?? ''
  );
  const [authenticatedTeam, setAuthenticatedTeam] = useState(
    initialReport?.authenticatedTeam ?? sourceOrder?.authenticatedTeam ?? ''
  );

  const [coordinatorName, setCoordinatorName] = useState(
    initialReport?.coordinatorName || currentUserName.trim().toUpperCase()
  );
  const [coordinatorRole, setCoordinatorRole] = useState(
    initialReport?.coordinatorRole || 'Coordenador Administrativo'
  );
  const [coordinatorSignature, setCoordinatorSignature] = useState(
    initialReport?.coordinatorSignature || ''
  );

  const [clientRepresentative, setClientRepresentative] = useState(
    initialReport?.clientRepresentative ?? sourceOrder?.clientRepresentative ?? ''
  );
  const [clientRepresentativeMatricula, setClientRepresentativeMatricula] = useState(
    initialReport?.clientRepresentativeMatricula ?? sourceOrder?.clientRepresentativeMatricula ?? ''
  );
  const [clientRepresentativeRole, setClientRepresentativeRole] = useState(
    initialReport?.clientRepresentativeRole ?? sourceOrder?.clientRepresentativeRole ?? ''
  );
  const [clientSignature, setClientSignature] = useState(
    initialReport?.clientSignature ?? sourceOrder?.clientSignature ?? ''
  );
  const [includeClientSignature, setIncludeClientSignature] = useState(
    isValidImageUrl(initialReport?.clientSignature ?? sourceOrder?.clientSignature)
  );
  const [clientSignatureDate, setClientSignatureDate] = useState(
    initialReport?.clientSignatureDate ?? sourceOrder?.clientSignatureDate ?? ''
  );

  // Bloco opcional de Engenheiro / CREA
  const [showEngineerSection, setShowEngineerSection] = useState(
    Boolean(initialReport?.engineerName || initialReport?.engineerCrea)
  );
  const [engineerName, setEngineerName] = useState(initialReport?.engineerName || '');
  const [engineerTitle, setEngineerTitle] = useState(initialReport?.engineerTitle || '');
  const [engineerCrea, setEngineerCrea] = useState(initialReport?.engineerCrea || '');

  // Estados de ação
  const [isSaving, setIsSaving] = useState(false);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; message: string } | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  const { triggerPrint, renderPrintPortal } = useTechnicalReportPrint();

  // Carrega laudo já salvo (se existir) + fotos/assinaturas externalizadas da O.S.
  useEffect(() => {
    let cancelled = false;

    const hydrate = async () => {
      if (mode === 'standalone' && initialReport) {
        const initialPhotos: SelectablePhotoItem[] = (initialReport.photos || [])
          .filter((p) => p && isValidImageUrl(p.url))
          .map((p) => ({
            url: p.url,
            selected: true,
            caption: p.caption || ''
          }));
        setPhotoItems(initialPhotos);
        setIsLoadingInitial(false);
        return;
      }

      if (!sourceOrder) {
        setIsLoadingInitial(false);
        return;
      }

      setIsLoadingInitial(true);
      try {
        const [savedReport, externalMedia] = await Promise.all([
          dataService.getTechnicalReportByOrderId(sourceOrder.serviceOrderId),
          (sourceOrder.mediaExternalized || sourceOrder.photos.length === 0 || !sourceOrder.clientSignature)
            ? dataService.getServiceOrderMedia(sourceOrder.serviceOrderId).catch(() => null)
            : Promise.resolve(null)
        ]);

        if (cancelled) return;

        const osPhotos = (
          sourceOrder.photos && sourceOrder.photos.length > 0
            ? sourceOrder.photos
            : (externalMedia?.photos || [])
        ).filter((u) => isValidImageUrl(u));

        const resolvedTechSig = sourceOrder.techSignature || externalMedia?.techSignature || '';
        const resolvedClientSig = sourceOrder.clientSignature || externalMedia?.clientSignature || '';

        if (savedReport) {
          setExistingReportId(savedReport.id);
          setExistingCreatedAt(savedReport.createdAt);
          setIssueDate(savedReport.issueDate || getTodayIsoDate());
          setVerdict(savedReport.verdict || '');
          setDefectPresented(savedReport.defectPresented || '');
          setInspectionPerformed(savedReport.inspectionPerformed || '');
          setRecommendedSolution(savedReport.recommendedSolution || '');
          setTechnicianNames(savedReport.technicianNames || sourceOrder.technicianNames || '');
          setTechSignature(savedReport.techSignature || resolvedTechSig);
          setAuthenticatedTeam(savedReport.authenticatedTeam || sourceOrder.authenticatedTeam || '');
          setCoordinatorName(savedReport.coordinatorName || currentUserName.trim().toUpperCase());
          setCoordinatorRole(savedReport.coordinatorRole || 'Coordenador Administrativo');
          setCoordinatorSignature(savedReport.coordinatorSignature || '');
          setClientRepresentative(savedReport.clientRepresentative ?? sourceOrder.clientRepresentative ?? '');
          setClientRepresentativeMatricula(
            savedReport.clientRepresentativeMatricula ?? sourceOrder.clientRepresentativeMatricula ?? ''
          );
          setClientRepresentativeRole(savedReport.clientRepresentativeRole ?? sourceOrder.clientRepresentativeRole ?? '');
          const effClientSig = savedReport.clientSignature || resolvedClientSig;
          setClientSignature(effClientSig);
          setIncludeClientSignature(isValidImageUrl(savedReport.clientSignature));
          setClientSignatureDate(savedReport.clientSignatureDate ?? sourceOrder.clientSignatureDate ?? '');
          setEngineerName(savedReport.engineerName || '');
          setEngineerTitle(savedReport.engineerTitle || '');
          setEngineerCrea(savedReport.engineerCrea || '');
          setShowEngineerSection(Boolean(savedReport.engineerName || savedReport.engineerCrea));

          // Mescla fotos salvas no laudo + outras fotos da O.S. que possam ter sido adicionadas depois
          const savedPhotoMap = new Map<string, TechnicalReportPhoto>();
          (savedReport.photos || []).forEach((p) => {
            if (p && isValidImageUrl(p.url)) savedPhotoMap.set(p.url, p);
          });

          const merged: SelectablePhotoItem[] = [];
          savedPhotoMap.forEach((p) => {
            merged.push({
              url: p.url,
              selected: true,
              caption: p.caption || '',
              fromOS: osPhotos.includes(p.url)
            });
          });
          osPhotos.forEach((u) => {
            if (!savedPhotoMap.has(u)) {
              merged.push({
                url: u,
                selected: false,
                caption: '',
                fromOS: true
              });
            }
          });
          setPhotoItems(merged);
        } else {
          // Novo Laudo — pré-preenche com os dados da O.S.
          setDefectPresented(sourceOrder.description || '');
          setInspectionPerformed(sourceOrder.diagnosis || '');
          setRecommendedSolution(sourceOrder.solution || '');
          setTechnicianNames(sourceOrder.technicianNames || '');
          setTechSignature(resolvedTechSig);
          setAuthenticatedTeam(sourceOrder.authenticatedTeam || '');
          setClientRepresentative(sourceOrder.clientRepresentative || '');
          setClientRepresentativeMatricula(sourceOrder.clientRepresentativeMatricula || '');
          setClientRepresentativeRole(sourceOrder.clientRepresentativeRole || '');
          setClientSignature(resolvedClientSig);
          setIncludeClientSignature(isValidImageUrl(resolvedClientSig));
          setClientSignatureDate(sourceOrder.clientSignatureDate || '');
          setPhotoItems(
            osPhotos.map((u, idx) => ({
              url: u,
              selected: idx < 6,
              caption: '',
              fromOS: true
            }))
          );
        }
      } catch (err) {
        console.error('[TechnicalReportModal] Erro ao carregar dados do laudo:', err);
      } finally {
        if (!cancelled) setIsLoadingInitial(false);
      }
    };

    hydrate();
    return () => {
      cancelled = true;
    };
  }, [mode, sourceOrder?.serviceOrderId, initialReport?.id]);

  // Meta imutável (vinda da O.S. ou do laudo salvo)
  const meta = useMemo(() => {
    const src = initialReport || sourceOrder;
    return {
      serviceOrderId: src?.serviceOrderId || '',
      osNumber: src?.osNumber || '',
      externalOs: src?.externalOs || '',
      serviceCompany: src?.serviceCompany || company.id || 'lefrio',
      clientId: src?.clientId || '',
      clientName: src?.clientName || '',
      clientCnpj: src?.clientCnpj || '',
      addressId: src?.addressId || '',
      addressLabel: src?.addressLabel || '',
      equipmentId: src?.equipmentId || '',
      equipmentName: src?.equipmentName || '',
      equipmentBrand: src?.equipmentBrand || '',
      equipmentBtus: src?.equipmentBtus || '',
      equipmentSector: src?.equipmentSector || '',
      equipmentPatrimony: src?.equipmentPatrimony || ''
    };
  }, [initialReport, sourceOrder, company.id]);

  const selectedPhotosCount = useMemo(
    () => photoItems.filter((p) => p.selected).length,
    [photoItems]
  );

  const buildReportObject = (overridePhotos?: TechnicalReportPhoto[]): TechnicalReport => {
    const photos: TechnicalReportPhoto[] =
      overridePhotos ??
      photoItems
        .filter((p) => p.selected && isValidImageUrl(p.url))
        .slice(0, 6)
        .map((p) => (p.caption.trim() ? { url: p.url, caption: p.caption.trim() } : { url: p.url }));

    return {
      id: existingReportId || dataService.buildTechnicalReportId(meta.serviceOrderId),
      serviceOrderId: meta.serviceOrderId,
      osNumber: meta.osNumber,
      externalOs: meta.externalOs || undefined,
      serviceCompany: meta.serviceCompany,
      clientId: meta.clientId,
      clientName: meta.clientName,
      clientCnpj: meta.clientCnpj || undefined,
      addressId: meta.addressId || undefined,
      addressLabel: meta.addressLabel,
      equipmentId: meta.equipmentId || undefined,
      equipmentName: meta.equipmentName || undefined,
      equipmentBrand: meta.equipmentBrand || undefined,
      equipmentBtus: meta.equipmentBtus || undefined,
      equipmentSector: meta.equipmentSector || undefined,
      equipmentPatrimony: meta.equipmentPatrimony || undefined,
      verdict: verdict.trim() || undefined,
      defectPresented: defectPresented.trim(),
      inspectionPerformed: inspectionPerformed.trim(),
      recommendedSolution: recommendedSolution.trim(),
      issueDate: issueDate || getTodayIsoDate(),
      photos,
      technicianNames: technicianNames.trim(),
      techSignature: isValidImageUrl(techSignature) ? techSignature : undefined,
      authenticatedTeam: authenticatedTeam.trim() || undefined,
      clientRepresentative: clientRepresentative.trim() || undefined,
      clientRepresentativeMatricula: clientRepresentativeMatricula.trim() || undefined,
      clientRepresentativeRole: clientRepresentativeRole.trim() || undefined,
      clientSignature: includeClientSignature && isValidImageUrl(clientSignature) ? clientSignature : undefined,
      clientSignatureDate: clientSignatureDate.trim() || undefined,
      coordinatorName: coordinatorName.trim(),
      coordinatorRole: coordinatorRole.trim() || 'Coordenador Administrativo',
      coordinatorSignature: isValidImageUrl(coordinatorSignature) ? coordinatorSignature : undefined,
      engineerName: showEngineerSection ? engineerName.trim() || undefined : undefined,
      engineerTitle: showEngineerSection ? engineerTitle.trim() || undefined : undefined,
      engineerCrea: showEngineerSection ? engineerCrea.trim() || undefined : undefined,
      createdByName: initialReport?.createdByName || currentUserName.trim().toUpperCase(),
      createdAt: existingCreatedAt
    };
  };

  const previewReport = useMemo(
    () => buildReportObject(),
    [
      existingReportId,
      existingCreatedAt,
      meta,
      verdict,
      defectPresented,
      inspectionPerformed,
      recommendedSolution,
      issueDate,
      photoItems,
      technicianNames,
      techSignature,
      authenticatedTeam,
      clientRepresentative,
      clientRepresentativeMatricula,
      clientRepresentativeRole,
      clientSignature,
      includeClientSignature,
      clientSignatureDate,
      coordinatorName,
      coordinatorRole,
      coordinatorSignature,
      showEngineerSection,
      engineerName,
      engineerTitle,
      engineerCrea,
      currentUserName
    ]
  );

  const handleTogglePhoto = (index: number) => {
    setPhotoItems((prev) => {
      const target = prev[index];
      if (!target) return prev;
      if (!target.selected && prev.filter((p) => p.selected).length >= 6) {
        setFeedback({
          type: 'error',
          message: 'Você pode selecionar até 6 fotos para o laudo para manter o documento compacto e leve.'
        });
        return prev;
      }
      setFeedback(null);
      return prev.map((item, idx) => (idx === index ? { ...item, selected: !item.selected } : item));
    });
  };

  const handlePhotoCaptionChange = (index: number, caption: string) => {
    setPhotoItems((prev) => prev.map((item, idx) => (idx === index ? { ...item, caption } : item)));
  };

  const handleRemoveAddedPhoto = (index: number) => {
    setPhotoItems((prev) => prev.filter((_, idx) => idx !== index));
  };

  const handleAddExtraPhotos = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setIsUploadingPhoto(true);
    setFeedback(null);
    try {
      const added: SelectablePhotoItem[] = [];
      const currentSelected = photoItems.filter((p) => p.selected).length;
      for (let i = 0; i < files.length; i++) {
        const base64 = await compressImageToBase64(files[i], 760, 760, 0.58);
        added.push({
          url: base64,
          selected: currentSelected + added.length < 6,
          caption: '',
          fromOS: false
        });
      }
      setPhotoItems((prev) => [...prev, ...added]);
    } catch (err: any) {
      setFeedback({ type: 'error', message: err?.message || 'Não foi possível carregar a foto.' });
    } finally {
      setIsUploadingPhoto(false);
      if (photoInputRef.current) photoInputRef.current.value = '';
    }
  };

  const handleLoadSavedEngineerPreset = () => {
    try {
      const raw = localStorage.getItem(ENGINEER_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (parsed?.engineerName) setEngineerName(parsed.engineerName);
      if (parsed?.engineerTitle) setEngineerTitle(parsed.engineerTitle);
      if (parsed?.engineerCrea) setEngineerCrea(parsed.engineerCrea);
      setShowEngineerSection(true);
    } catch {
      // ignore
    }
  };

  const hasSavedEngineerPreset = useMemo(() => {
    try {
      return Boolean(localStorage.getItem(ENGINEER_STORAGE_KEY));
    } catch {
      return false;
    }
  }, []);

  const handleSave = async (printAfterSave: boolean = false) => {
    if (readOnly) {
      if (printAfterSave) {
        triggerPrint(previewReport, company, currentUserName.trim().toUpperCase());
      }
      return;
    }

    if (!defectPresented.trim() && !inspectionPerformed.trim() && !recommendedSolution.trim()) {
      setFeedback({
        type: 'error',
        message: 'Preencha ao menos um dos campos técnicos (Defeito Apresentado, Perícia Realizada ou Solução Recomendada).'
      });
      return;
    }

    setIsSaving(true);
    setFeedback(null);
    try {
      // Re-comprime fotos grandes para garantir que o documento nunca exceda o limite de 1 MB do Firestore
      const selectedRaw = photoItems
        .filter((p) => p.selected && isValidImageUrl(p.url))
        .slice(0, 6);

      const compressedPhotos: TechnicalReportPhoto[] = [];
      for (const item of selectedRaw) {
        const safeUrl = await recompressDataUrlIfLarge(item.url, 125000);
        const cap = item.caption.trim();
        compressedPhotos.push(cap ? { url: safeUrl, caption: cap } : { url: safeUrl });
      }

      const draftToSave = buildReportObject(compressedPhotos);
      const saved = await dataService.saveTechnicalReport(
        draftToSave,
        currentUserName.trim().toUpperCase()
      );

      // Guarda dados do engenheiro no navegador para facilitar próximos laudos
      if (showEngineerSection && (engineerName.trim() || engineerCrea.trim())) {
        try {
          localStorage.setItem(
            ENGINEER_STORAGE_KEY,
            JSON.stringify({
              engineerName: engineerName.trim(),
              engineerTitle: engineerTitle.trim(),
              engineerCrea: engineerCrea.trim()
            })
          );
        } catch {
          // ignore
        }
      }

      setExistingReportId(saved.id);
      setExistingCreatedAt(saved.createdAt);
      setFeedback({ type: 'success', message: 'Laudo técnico salvo com sucesso no sistema.' });
      if (onSaved) onSaved(saved);

      if (printAfterSave) {
        triggerPrint(saved, company, currentUserName.trim().toUpperCase());
      }
    } catch (err: any) {
      console.error('[TechnicalReportModal] Erro ao salvar laudo:', err);
      setFeedback({
        type: 'error',
        message: err?.message || 'Não foi possível salvar o laudo técnico. Verifique sua conexão e tente novamente.'
      });
    } finally {
      setIsSaving(false);
    }
  };

  const modalContent = (
    <div className="bg-white border border-slate-200 rounded-2xl flex flex-col w-full max-w-4xl my-4 sm:my-6 shadow-2xl max-h-[92vh] overflow-hidden">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3 bg-slate-50/80 rounded-t-2xl shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          {mode === 'from_os' && onBackToOS && (
            <button
              type="button"
              onClick={onBackToOS}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white hover:bg-slate-100 border border-slate-200 text-slate-700 text-[11px] font-bold transition-colors cursor-pointer shrink-0"
              title="Voltar para a tela de edição da Ordem de Serviço"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Voltar p/ O.S.</span>
            </button>
          )}
          <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0">
            <FileCheck2 className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <h3 className="text-xs font-black text-slate-900 uppercase tracking-wider truncate">
                Laudo Técnico — O.S. #{meta.osNumber}
              </h3>
              {existingReportId ? (
                <span className="px-2 py-0.5 text-[9px] font-black uppercase tracking-wider bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-md">
                  Salvo no Sistema
                </span>
              ) : (
                <span className="px-2 py-0.5 text-[9px] font-black uppercase tracking-wider bg-blue-50 text-blue-700 border border-blue-200 rounded-md">
                  Novo Laudo
                </span>
              )}
            </div>
            <p className="text-[10.5px] font-medium text-slate-500 truncate">
              {meta.clientName} {meta.equipmentName ? `• ${meta.equipmentName}` : ''}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          {!readOnly && (
            <div className="inline-flex rounded-lg border border-slate-200 bg-white p-0.5">
              <button
                type="button"
                onClick={() => setActiveView('edit')}
                className={cn(
                  'px-2.5 py-1 rounded-md text-[10.5px] font-bold flex items-center gap-1 transition-all cursor-pointer',
                  activeView === 'edit'
                    ? 'bg-slate-900 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                <FileText className="w-3 h-3" />
                Editar
              </button>
              <button
                type="button"
                onClick={() => setActiveView('preview')}
                className={cn(
                  'px-2.5 py-1 rounded-md text-[10.5px] font-bold flex items-center gap-1 transition-all cursor-pointer',
                  activeView === 'preview'
                    ? 'bg-slate-900 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                )}
              >
                <Eye className="w-3 h-3" />
                Pré-visualizar A4
              </button>
            </div>
          )}

          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 hover:bg-slate-200/60 rounded-lg transition-colors cursor-pointer"
            title="Fechar"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-5 bg-slate-50/50 space-y-4">
        {feedback && (
          <div
            className={cn(
              'rounded-xl px-3.5 py-2.5 text-xs font-semibold flex items-center justify-between gap-2 border',
              feedback.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            )}
          >
            <div className="flex items-center gap-2">
              {feedback.type === 'success' ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
              ) : (
                <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              )}
              <span>{feedback.message}</span>
            </div>
            <button
              type="button"
              onClick={() => setFeedback(null)}
              className="p-0.5 hover:bg-black/5 rounded cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {isLoadingInitial ? (
          <div className="flex flex-col items-center justify-center py-20 gap-3 text-slate-500">
            <Loader2 className="w-7 h-7 animate-spin text-blue-600" />
            <span className="text-xs font-bold uppercase tracking-wider">
              Preparando dados do laudo e anexos da O.S....
            </span>
          </div>
        ) : activeView === 'preview' ? (
          <div className="bg-slate-200/70 p-3 sm:p-5 rounded-xl border border-slate-300 overflow-x-auto">
            <div className="shadow-lg mx-auto max-w-[210mm] bg-white">
              <TechnicalReportPrintableSheet
                report={previewReport}
                company={company}
                generatedByName={currentUserName.trim().toUpperCase()}
              />
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            {/* Resumo dos Dados Importados da O.S. + Data e Parecer */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-2.5 border-b border-slate-100">
                <div className="min-w-0">
                  <p className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                    Identificação do Cliente e Equipamento (Importado da O.S.)
                  </p>
                  <p className="text-xs font-black text-slate-900 uppercase mt-0.5">
                    {meta.clientName}
                    {meta.clientCnpj ? ` • CNPJ: ${meta.clientCnpj}` : ''}
                  </p>
                  <p className="text-[11px] font-medium text-slate-600 uppercase">
                    {meta.addressLabel || 'Endereço não informado'}
                  </p>
                </div>
                <div className="text-right shrink-0">
                  <span className="text-[10px] font-bold uppercase text-slate-500 block">Empresa Emissora</span>
                  <span className="text-xs font-black text-blue-700 uppercase">{company.shortName}</span>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-[11px] bg-slate-50 rounded-lg p-2.5 border border-slate-100">
                <div>
                  <span className="text-[9.5px] font-bold uppercase text-slate-400 block">Setor</span>
                  <span className="font-bold text-slate-800 uppercase">{meta.equipmentSector || '—'}</span>
                </div>
                <div>
                  <span className="text-[9.5px] font-bold uppercase text-slate-400 block">Equipamento</span>
                  <span className="font-bold text-slate-800 uppercase">{meta.equipmentName || '—'}</span>
                </div>
                <div>
                  <span className="text-[9.5px] font-bold uppercase text-slate-400 block">Marca / BTUs</span>
                  <span className="font-bold text-slate-800 uppercase">
                    {[meta.equipmentBrand, meta.equipmentBtus].filter(Boolean).join(' • ') || '—'}
                  </span>
                </div>
                <div>
                  <span className="text-[9.5px] font-bold uppercase text-slate-400 block">Patrimônio / O.S. Ext.</span>
                  <span className="font-bold text-slate-800 uppercase">
                    {[meta.equipmentPatrimony, meta.externalOs].filter(Boolean).join(' / ') || '—'}
                  </span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                <div>
                  <label className="text-[10px] font-black uppercase text-slate-600 tracking-wider block mb-1">
                    Data do Laudo
                  </label>
                  <input
                    type="date"
                    value={issueDate}
                    onChange={(e) => setIssueDate(e.target.value)}
                    className="w-full bg-white border border-slate-200 rounded-lg py-1.5 px-2.5 text-xs font-semibold text-slate-800 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/10 outline-none"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="text-[10px] font-black uppercase text-slate-600 tracking-wider block mb-1">
                    Parecer Técnico / Situação do Equipamento (Opcional)
                  </label>
                  <input
                    type="text"
                    value={verdict}
                    onChange={(e) => setVerdict(e.target.value)}
                    placeholder="Ex: EQUIPAMENTO CONDENADO — SUBSTITUIÇÃO RECOMENDADA"
                    className="w-full bg-white border border-slate-200 rounded-lg py-1.5 px-2.5 text-xs font-semibold uppercase text-slate-800 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/10 outline-none"
                  />
                  <div className="flex flex-wrap gap-1 mt-1.5">
                    {VERDICT_PRESETS.slice(0, 3).map((preset) => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setVerdict(preset)}
                        className={cn(
                          'text-[9.5px] font-bold px-2 py-0.5 rounded border transition-colors cursor-pointer',
                          verdict === preset
                            ? 'bg-slate-900 text-white border-slate-900'
                            : 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                        )}
                      >
                        {preset.split(' — ')[0]}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            {/* Textos Técnicos Editáveis (pré-preenchidos da O.S., salvos de forma independente) */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div>
                  <h4 className="text-xs font-black uppercase tracking-wider text-slate-900">
                    Conteúdo Técnico do Laudo
                  </h4>
                  <p className="text-[10.5px] text-slate-500 font-medium">
                    Os campos vêm preenchidos da O.S. e podem ser redigidos em linguagem formal sem alterar a Ordem de Serviço original.
                  </p>
                </div>
                {sourceOrder && (
                  <button
                    type="button"
                    onClick={() => {
                      setDefectPresented(sourceOrder.description || '');
                      setInspectionPerformed(sourceOrder.diagnosis || '');
                      setRecommendedSolution(sourceOrder.solution || '');
                    }}
                    className="inline-flex items-center gap-1 text-[10.5px] font-bold text-slate-600 hover:text-blue-700 bg-slate-50 hover:bg-blue-50 border border-slate-200 px-2.5 py-1 rounded-lg transition-colors cursor-pointer"
                    title="Reimportar os textos originais dos campos Descrição, Diagnóstico e Solução da O.S."
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reimportar da O.S.
                  </button>
                )}
              </div>

              <div>
                <label className="text-[10.5px] font-black uppercase text-slate-700 tracking-wider block mb-1">
                  Defeito Apresentado
                </label>
                <textarea
                  rows={3}
                  value={defectPresented}
                  onChange={(e) => setDefectPresented(e.target.value)}
                  placeholder="Descreva o defeito apresentado pelo equipamento..."
                  className="w-full bg-white border border-slate-200 rounded-lg p-2.5 text-xs font-medium text-slate-800 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/10 outline-none resize-y"
                />
              </div>

              <div>
                <label className="text-[10.5px] font-black uppercase text-slate-700 tracking-wider block mb-1">
                  Perícia Realizada
                </label>
                <textarea
                  rows={4}
                  value={inspectionPerformed}
                  onChange={(e) => setInspectionPerformed(e.target.value)}
                  placeholder="Descreva os testes, medições e constatações técnicas da perícia..."
                  className="w-full bg-white border border-slate-200 rounded-lg p-2.5 text-xs font-medium text-slate-800 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/10 outline-none resize-y"
                />
              </div>

              <div>
                <label className="text-[10.5px] font-black uppercase text-slate-700 tracking-wider block mb-1">
                  Solução Recomendada
                </label>
                <textarea
                  rows={3}
                  value={recommendedSolution}
                  onChange={(e) => setRecommendedSolution(e.target.value)}
                  placeholder="Informe a recomendação técnica (ex.: substituição do equipamento, retirada de linha, etc.)..."
                  className="w-full bg-white border border-slate-200 rounded-lg p-2.5 text-xs font-medium text-slate-800 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/10 outline-none resize-y"
                />
              </div>
            </div>

            {/* Evidências Fotográficas */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-2">
                  <Camera className="w-4 h-4 text-slate-600" />
                  <div>
                    <h4 className="text-xs font-black uppercase tracking-wider text-slate-900">
                      Imagens do Laudo ({selectedPhotosCount}/6 selecionadas)
                    </h4>
                    <p className="text-[10.5px] text-slate-500 font-medium">
                      As fotos anexadas à O.S. são importadas automaticamente. Marque quais devem aparecer no documento e adicione legendas se desejar.
                    </p>
                  </div>
                </div>
                <div>
                  <input
                    ref={photoInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={handleAddExtraPhotos}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={isUploadingPhoto}
                    onClick={() => photoInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-50 hover:bg-blue-50 text-slate-700 hover:text-blue-700 border border-slate-200 text-[11px] font-bold transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {isUploadingPhoto ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <ImagePlus className="w-3.5 h-3.5" />
                    )}
                    <span>Adicionar Foto</span>
                  </button>
                </div>
              </div>

              {photoItems.length === 0 ? (
                <div className="border border-dashed border-slate-200 rounded-lg py-6 px-4 text-center text-xs text-slate-400">
                  Nenhuma foto anexada na O.S. até o momento. Clique em <strong>Adicionar Foto</strong> caso queira incluir evidências no laudo.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {photoItems.map((item, idx) => (
                    <div
                      key={idx}
                      className={cn(
                        'rounded-xl border p-2 transition-all space-y-2',
                        item.selected
                          ? 'border-blue-500 bg-blue-50/30 ring-1 ring-blue-500/20'
                          : 'border-slate-200 bg-slate-50/50 opacity-70'
                      )}
                    >
                      <div className="relative h-32 w-full rounded-lg overflow-hidden bg-white border border-slate-200">
                        <img
                          src={item.url}
                          alt={`Foto ${idx + 1}`}
                          className="w-full h-full object-contain"
                        />
                        <button
                          type="button"
                          onClick={() => handleTogglePhoto(idx)}
                          className={cn(
                            'absolute top-1.5 left-1.5 px-2 py-0.5 rounded-md text-[10px] font-black uppercase flex items-center gap-1 shadow-xs cursor-pointer transition-colors',
                            item.selected
                              ? 'bg-blue-600 text-white'
                              : 'bg-white/95 text-slate-700 border border-slate-300'
                          )}
                        >
                          <Check className="w-3 h-3" />
                          {item.selected ? 'Incluída' : 'Incluir'}
                        </button>
                        {!item.fromOS && (
                          <button
                            type="button"
                            onClick={() => handleRemoveAddedPhoto(idx)}
                            className="absolute top-1.5 right-1.5 p-1 rounded-md bg-white/95 text-rose-600 hover:bg-rose-50 border border-rose-200 cursor-pointer"
                            title="Remover foto adicionada"
                          >
                            <Trash2 className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                      <input
                        type="text"
                        value={item.caption}
                        onChange={(e) => handlePhotoCaptionChange(idx, e.target.value)}
                        placeholder={`Legenda opcional (ex: Serpentina corroída)`}
                        disabled={!item.selected}
                        className="w-full bg-white border border-slate-200 rounded-md px-2 py-1 text-[11px] font-medium text-slate-700 outline-none focus:border-blue-500 disabled:bg-slate-100 disabled:text-slate-400"
                      />
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* 3 Assinaturas: Técnico(s), Coordenador Administrativo e Cliente */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
              <div>
                <h4 className="text-xs font-black uppercase tracking-wider text-slate-900">
                  Responsáveis e Assinaturas
                </h4>
                <p className="text-[10.5px] text-slate-500 font-medium">
                  Os nomes dos técnicos e a assinatura do cliente são importados da O.S. O Coordenador Administrativo pode assinar digitalmente abaixo ou deixar em branco para assinatura manual.
                </p>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-3.5">
                {/* 1. Técnico(s) */}
                <div className="border border-slate-200 rounded-xl p-3 bg-slate-50/40 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-slate-800">
                    <Wrench className="w-3.5 h-3.5 text-blue-600" />
                    <span className="text-[10.5px] font-black uppercase tracking-wider">1. Técnico(s) Responsável(is)</span>
                  </div>
                  <div>
                    <label className="text-[9.5px] font-bold uppercase text-slate-500 block mb-0.5">
                      Nome(s) do(s) Técnico(s)
                    </label>
                    <input
                      type="text"
                      value={technicianNames}
                      onChange={(e) => setTechnicianNames(e.target.value)}
                      placeholder="Ex: MARCOS / AILTON"
                      className="w-full bg-white border border-slate-200 rounded-lg py-1.5 px-2.5 text-xs font-semibold uppercase text-slate-800 outline-none focus:border-blue-500"
                    />
                  </div>
                  <div className="h-24 rounded-lg border border-slate-200 bg-white flex flex-col items-center justify-center p-2 text-center">
                    {isValidImageUrl(techSignature) ? (
                      <img src={techSignature} alt="Assinatura Técnico" className="max-h-20 max-w-full object-contain" />
                    ) : authenticatedTeam ? (
                      <span className="text-[10px] font-bold text-slate-600 uppercase">
                        Equipe autenticada: {authenticatedTeam}
                      </span>
                    ) : (
                      <span className="text-[10px] font-medium text-slate-400">
                        Linha pronta para assinatura manual na impressão
                      </span>
                    )}
                  </div>
                </div>

                {/* 2. Coordenador Administrativo */}
                <div className="border border-blue-200 rounded-xl p-3 bg-blue-50/20 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-blue-900">
                    <PenTool className="w-3.5 h-3.5 text-blue-600" />
                    <span className="text-[10.5px] font-black uppercase tracking-wider">2. Coordenador Administrativo</span>
                  </div>
                  <div className="grid grid-cols-1 gap-2">
                    <div>
                      <label className="text-[9.5px] font-bold uppercase text-slate-500 block mb-0.5">
                        Nome do Coordenador
                      </label>
                      <input
                        type="text"
                        value={coordinatorName}
                        onChange={(e) => setCoordinatorName(e.target.value)}
                        placeholder="Nome do Coordenador"
                        className="w-full bg-white border border-slate-200 rounded-lg py-1.5 px-2.5 text-xs font-semibold uppercase text-slate-800 outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label className="text-[9.5px] font-bold uppercase text-slate-500 block mb-0.5">
                        Cargo exibido no laudo
                      </label>
                      <input
                        type="text"
                        value={coordinatorRole}
                        onChange={(e) => setCoordinatorRole(e.target.value)}
                        placeholder="Coordenador Administrativo"
                        className="w-full bg-white border border-slate-200 rounded-lg py-1 px-2.5 text-[11px] font-medium text-slate-700 outline-none focus:border-blue-500"
                      />
                    </div>
                  </div>
                  <CoordinatorSignaturePad
                    value={coordinatorSignature}
                    onChange={setCoordinatorSignature}
                    disabled={readOnly}
                  />
                </div>

                {/* 3. Responsável pelo Cliente */}
                <div className="border border-slate-200 rounded-xl p-3 bg-slate-50/40 space-y-2.5">
                  <div className="flex items-center gap-1.5 text-slate-800">
                    <UserCheck className="w-3.5 h-3.5 text-emerald-600" />
                    <span className="text-[10.5px] font-black uppercase tracking-wider">3. Responsável pelo Cliente</span>
                  </div>
                  <div className="grid grid-cols-1 gap-2">
                    <div>
                      <label className="text-[9.5px] font-bold uppercase text-slate-500 block mb-0.5">
                        Nome do Representante
                      </label>
                      <input
                        type="text"
                        value={clientRepresentative}
                        onChange={(e) => setClientRepresentative(e.target.value)}
                        placeholder="Representante do cliente"
                        className="w-full bg-white border border-slate-200 rounded-lg py-1.5 px-2.5 text-xs font-semibold uppercase text-slate-800 outline-none focus:border-blue-500"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-1.5">
                      <input
                        type="text"
                        value={clientRepresentativeMatricula}
                        onChange={(e) => setClientRepresentativeMatricula(e.target.value)}
                        placeholder="Matrícula"
                        className="w-full bg-white border border-slate-200 rounded-lg py-1 px-2 text-[11px] font-medium text-slate-700 outline-none focus:border-blue-500"
                      />
                      <input
                        type="text"
                        value={clientRepresentativeRole}
                        onChange={(e) => setClientRepresentativeRole(e.target.value)}
                        placeholder="Cargo / Setor"
                        className="w-full bg-white border border-slate-200 rounded-lg py-1 px-2 text-[11px] font-medium text-slate-700 outline-none focus:border-blue-500"
                      />
                    </div>
                  </div>
                  <div className="h-24 rounded-lg border border-slate-200 bg-white flex flex-col items-center justify-center p-2 text-center relative">
                    {isValidImageUrl(clientSignature) ? (
                      includeClientSignature ? (
                        <img src={clientSignature} alt="Assinatura Cliente" className="max-h-20 max-w-full object-contain" />
                      ) : (
                        <span className="text-[10px] font-medium text-slate-400">
                          Assinatura digital ocultada — linha em branco na impressão
                        </span>
                      )
                    ) : (
                      <span className="text-[10px] font-medium text-slate-400">
                        Cliente ainda não assinou na O.S. (linha em branco no documento)
                      </span>
                    )}
                  </div>
                  {isValidImageUrl(clientSignature) && (
                    <label className="flex items-center gap-1.5 text-[10px] font-bold text-slate-600 cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={includeClientSignature}
                        onChange={(e) => setIncludeClientSignature(e.target.checked)}
                        className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                      />
                      Incluir assinatura digital coletada na O.S.
                    </label>
                  )}
                </div>
              </div>
            </div>

            {/* Bloco Opcional: Engenheiro Responsável / CREA */}
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <button
                type="button"
                onClick={() => setShowEngineerSection((prev) => !prev)}
                className="w-full px-4 py-2.5 flex items-center justify-between text-left hover:bg-slate-50 transition-colors cursor-pointer"
              >
                <div className="flex items-center gap-2">
                  <Award className="w-4 h-4 text-slate-500" />
                  <span className="text-[11px] font-black uppercase tracking-wider text-slate-700">
                    Responsável Técnico / Engenheiro — CREA (Opcional)
                  </span>
                  {showEngineerSection && (engineerName || engineerCrea) && (
                    <span className="text-[9.5px] font-bold bg-blue-50 text-blue-700 border border-blue-200 px-1.5 py-0.5 rounded">
                      Incluído no documento
                    </span>
                  )}
                </div>
                {showEngineerSection ? (
                  <ChevronUp className="w-4 h-4 text-slate-400" />
                ) : (
                  <ChevronDown className="w-4 h-4 text-slate-400" />
                )}
              </button>

              {showEngineerSection && (
                <div className="px-4 pb-4 pt-2 border-t border-slate-100 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <p className="text-[10.5px] text-slate-500">
                      Quando preenchido, imprime o carimbo/quadro de identificação do Engenheiro acima das assinaturas (como no modelo oficial).
                    </p>
                    {hasSavedEngineerPreset && !engineerName && (
                      <button
                        type="button"
                        onClick={handleLoadSavedEngineerPreset}
                        className="text-[10px] font-bold text-blue-700 hover:underline cursor-pointer"
                      >
                        Preencher último utilizado
                      </button>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                    <div>
                      <label className="text-[9.5px] font-bold uppercase text-slate-500 block mb-0.5">
                        Nome do Engenheiro
                      </label>
                      <input
                        type="text"
                        value={engineerName}
                        onChange={(e) => setEngineerName(e.target.value)}
                        placeholder="Ex: Antônio Barbosa Teles"
                        className="w-full bg-white border border-slate-200 rounded-lg py-1.5 px-2.5 text-xs font-semibold text-slate-800 outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label className="text-[9.5px] font-bold uppercase text-slate-500 block mb-0.5">
                        Formação / Título
                      </label>
                      <input
                        type="text"
                        value={engineerTitle}
                        onChange={(e) => setEngineerTitle(e.target.value)}
                        placeholder="Ex: Engº Mecânico"
                        className="w-full bg-white border border-slate-200 rounded-lg py-1.5 px-2.5 text-xs font-semibold text-slate-800 outline-none focus:border-blue-500"
                      />
                    </div>
                    <div>
                      <label className="text-[9.5px] font-bold uppercase text-slate-500 block mb-0.5">
                        Registro CREA
                      </label>
                      <input
                        type="text"
                        value={engineerCrea}
                        onChange={(e) => setEngineerCrea(e.target.value)}
                        placeholder="Ex: CREA 060932642-5"
                        className="w-full bg-white border border-slate-200 rounded-lg py-1.5 px-2.5 text-xs font-semibold text-slate-800 outline-none focus:border-blue-500"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 px-5 py-3 bg-white rounded-b-2xl shrink-0">
        <div className="text-[11px] font-medium text-slate-500">
          {mode === 'from_os'
            ? 'Salvo separadamente na aba Laudos — não altera a O.S. original.'
            : `O.S. #${meta.osNumber} • ${formatShortBrDate(issueDate)}`}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={mode === 'from_os' && onBackToOS ? onBackToOS : onClose}
            className="px-3.5 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition-colors cursor-pointer"
          >
            {mode === 'from_os' ? 'Voltar para O.S.' : 'Fechar'}
          </button>

          {readOnly ? (
            <button
              type="button"
              onClick={() => triggerPrint(previewReport, company, currentUserName.trim().toUpperCase())}
              className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              Imprimir / Salvar PDF
            </button>
          ) : (
            <>
              <button
                type="button"
                disabled={isSaving || isLoadingInitial}
                onClick={() => handleSave(false)}
                className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer disabled:opacity-50"
              >
                {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                Salvar Laudo
              </button>
              <button
                type="button"
                disabled={isSaving || isLoadingInitial}
                onClick={() => handleSave(true)}
                className="px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-black uppercase tracking-wider flex items-center gap-1.5 shadow-xs transition-colors cursor-pointer disabled:opacity-50"
              >
                {isSaving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Printer className="w-3.5 h-3.5" />}
                Salvar e Imprimir / PDF
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {mode === 'standalone' ? (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 z-50 overflow-y-auto no-print print:hidden">
          {modalContent}
        </div>
      ) : (
        modalContent
      )}
      {renderPrintPortal()}
    </>
  );
};
