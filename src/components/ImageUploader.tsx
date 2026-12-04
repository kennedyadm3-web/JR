import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import { Upload, X, Loader2, Link as LinkIcon, Image as ImageIcon, ExternalLink, Camera, Check } from 'lucide-react';
import { cn } from '../lib/utils';
import { compressImageToBase64 } from '../lib/image-utils';

const BASE64_IMAGE_REGEX = /^data:image\/(png|jpeg|jpg|gif|webp|bmp|svg\+xml);base64,/i;

/**
 * Normaliza e valida URLs externas de forma segura (aceita apenas http/https).
 * Caso o usuário cole um domínio sem protocolo (ex: "www.google.com/..." ou "drive.google.com/..."),
 * adiciona automaticamente "https://". Rejeita esquemas inseguros (javascript:, data:, etc.).
 */
function normalizeSafeExternalUrl(raw: string): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/^["'<]+|[>"']+$/g, '').trim();
  if (!cleaned) return null;

  // Bloqueia explicitamente esquemas perigosos
  if (/^(javascript|vbscript|data|file):/i.test(cleaned)) {
    return null;
  }

  let candidate = cleaned;
  if (!/^https?:\/\//i.test(candidate)) {
    // Aceita domínios comuns com ponto (ex: drive.google.com/..., www.exemplo.com/...)
    if (/^[a-z0-9-]+(\.[a-z0-9-]+)+([/:?#].*)?$/i.test(candidate)) {
      candidate = `https://${candidate}`;
    } else {
      return null;
    }
  }

  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

function getCompactLinkLabel(url: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./i, '');
    const path = parsed.pathname && parsed.pathname !== '/' ? parsed.pathname : '';
    return `${host}${path}`;
  } catch {
    return url.replace(/^https?:\/\/(www\.)?/i, '');
  }
}

export function ImageUploader({
  value,
  onChange,
  compact = false,
  allowUrl = true,
  readOnly = false
}: {
  value: string;
  onChange: (val: string) => void | Promise<void>;
  compact?: boolean;
  allowUrl?: boolean;
  readOnly?: boolean;
}) {
  const [isUploading, setIsUploading] = useState(false);
  const [mode, setMode] = useState<'link' | 'upload'>(allowUrl ? 'link' : 'upload');
  const [dragActive, setDragActive] = useState(false);
  const [urlDraft, setUrlDraft] = useState('');
  const [urlError, setUrlError] = useState<string | null>(null);
  const [imagePreviewError, setImagePreviewError] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setImagePreviewError(false);
    if (!value) {
      setUrlDraft('');
      setUrlError(null);
    }
  }, [value]);

  const isBase64Image = Boolean(value && BASE64_IMAGE_REGEX.test(value.trim()));
  const safeExternalUrl = !isBase64Image && value ? normalizeSafeExternalUrl(value) : null;

  const commitUrlValue = (rawInput: string) => {
    const trimmed = rawInput.trim();
    if (!trimmed) {
      setUrlError(null);
      return;
    }
    const normalized = normalizeSafeExternalUrl(trimmed);
    if (!normalized) {
      setUrlError('Link inválido. Cole uma URL completa (ex: https://...)');
      return;
    }
    setUrlError(null);
    setUrlDraft('');
    void onChange(normalized);
  };

  const handleUrlPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = e.clipboardData?.getData('text') || '';
    if (!pasted.trim()) return;
    const normalized = normalizeSafeExternalUrl(pasted);
    if (normalized) {
      e.preventDefault();
      setUrlError(null);
      setUrlDraft('');
      void onChange(normalized);
    }
  };

  const processFile = async (file: File) => {
    if (readOnly) return;
    if (!file.type.startsWith('image/')) {
      setUrlError('Selecione apenas arquivos de imagem (PNG, JPG, JPEG, GIF).');
      return;
    }

    try {
      setIsUploading(true);
      setUrlError(null);
      // Usando limites otimizados de compressão para garantir persistência ultrarrápida no Firestore
      const base64 = await compressImageToBase64(file, 800, 800, 0.55);
      await onChange(base64);
    } catch (error: any) {
      console.error('Failed to process/upload image:', error);
      setUrlError('Erro ao enviar imagem. Tente novamente.');
    } finally {
      setIsUploading(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await processFile(file);
  };

  const handleDrag = (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragenter' || e.type === 'dragover') {
      setDragActive(true);
    } else if (e.type === 'dragleave') {
      setDragActive(false);
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setDragActive(false);

    if (e.dataTransfer.files && e.dataTransfer.files[0]) {
      await processFile(e.dataTransfer.files[0]);
    }
  };

  const renderLightbox = () => {
    if (!lightboxOpen || !isBase64Image || typeof document === 'undefined') return null;
    return createPortal(
      <div
        className="fixed inset-0 z-[100] bg-slate-950/85 backdrop-blur-xs flex items-center justify-center p-4"
        onClick={() => setLightboxOpen(false)}
      >
        <div
          className="relative max-w-[95vw] max-h-[92vh] flex flex-col items-center"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => setLightboxOpen(false)}
            className="absolute -top-3 -right-3 w-8 h-8 rounded-full bg-white text-slate-800 hover:bg-rose-50 hover:text-rose-600 shadow-lg flex items-center justify-center cursor-pointer transition-colors"
            title="Fechar visualização"
          >
            <X className="w-4 h-4" />
          </button>
          <img
            src={value}
            alt="Anexo"
            className="max-w-[92vw] max-h-[88vh] object-contain rounded-xl border border-white/15 shadow-2xl bg-slate-900"
          />
        </div>
      </div>,
      document.body
    );
  };

  // Se já temos um link ou imagem definida (value), no modo compacto mostramos um chip clicável com 1 clique
  if (value && compact) {
    return (
      <>
        <div className="flex items-center gap-1 bg-indigo-50/80 border border-indigo-200 rounded-lg pl-2 pr-1 py-0.5 h-7 max-w-[220px]">
          {isBase64Image ? (
            <button
              type="button"
              onClick={() => setLightboxOpen(true)}
              className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer group"
              title="Abrir imagem em tela cheia"
            >
              <img
                src={value}
                alt="Preview"
                className="w-5 h-5 rounded object-cover border border-indigo-200 shrink-0"
              />
              <span className="text-[10px] font-bold text-indigo-900 group-hover:underline truncate">
                Mapa Anexado
              </span>
              <ExternalLink className="w-3 h-3 text-indigo-600 shrink-0" />
            </button>
          ) : safeExternalUrl ? (
            <a
              href={safeExternalUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer group no-underline"
              title={`Abrir link em nova aba: ${safeExternalUrl}`}
            >
              <LinkIcon className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
              <span className="text-[10px] font-bold text-indigo-900 group-hover:text-blue-700 group-hover:underline truncate max-w-[125px]">
                {getCompactLinkLabel(safeExternalUrl)}
              </span>
              <ExternalLink className="w-3 h-3 text-indigo-600 group-hover:text-blue-700 shrink-0" />
            </a>
          ) : (
            <div className="flex items-center gap-1.5 min-w-0 flex-1" title={`Link inválido salvo: ${value}`}>
              <LinkIcon className="w-3.5 h-3.5 text-rose-500 shrink-0" />
              <span className="text-[10px] font-bold text-rose-700 truncate max-w-[125px]">
                Link inválido
              </span>
            </div>
          )}

          {!readOnly && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void onChange('');
              }}
              className="p-0.5 text-rose-500 hover:text-rose-700 hover:bg-rose-100/70 rounded transition-colors shrink-0 cursor-pointer"
              title="Remover link / anexo"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
        {renderLightbox()}
      </>
    );
  }

  // Se já temos uma imagem definida (value) e allowUrl é falso (modo foto técnica compacto)
  if (value && !allowUrl) {
    return (
      <>
        <div className="relative group border border-slate-200 bg-slate-900 rounded-xl overflow-hidden aspect-video flex items-center justify-center shadow-xs">
          <img
            src={value}
            alt="Foto Anexa"
            className="w-full h-full object-cover cursor-pointer"
            onClick={() => {
              if (isBase64Image) setLightboxOpen(true);
            }}
          />
          {/* Overlay com botões no desktop */}
          <div className="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center gap-2">
            {isBase64Image ? (
              <button
                type="button"
                onClick={() => setLightboxOpen(true)}
                className="p-1.5 bg-white/90 hover:bg-white text-slate-800 rounded-lg shadow-sm transition-all cursor-pointer"
                title="Visualizar em tamanho real"
              >
                <ExternalLink className="w-3.5 h-3.5 text-blue-600" />
              </button>
            ) : safeExternalUrl ? (
              <a
                href={safeExternalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="p-1.5 bg-white/90 hover:bg-white text-slate-800 rounded-lg shadow-sm transition-all cursor-pointer"
                title="Abrir em nova aba"
              >
                <ExternalLink className="w-3.5 h-3.5 text-blue-600" />
              </a>
            ) : null}
            {!readOnly && (
              <button
                type="button"
                onClick={() => void onChange('')}
                className="p-1.5 bg-rose-600 hover:bg-rose-700 text-white rounded-lg shadow-sm transition-all cursor-pointer"
                title="Remover foto"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {/* Botão de remover no mobile (sempre acessível) */}
          {!readOnly && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void onChange('');
              }}
              className="absolute top-1.5 right-1.5 p-1 bg-black/60 hover:bg-rose-600 text-white rounded-full transition-all shadow-md sm:hidden cursor-pointer"
              title="Remover foto"
            >
              <X className="w-3 h-3" />
            </button>
          )}
          <span className="absolute bottom-1.5 left-1.5 text-[8px] font-black text-white bg-black/60 px-1.5 py-0.5 rounded backdrop-blur-xs uppercase tracking-wider">
            Anexada
          </span>
        </div>
        {renderLightbox()}
      </>
    );
  }

  // Se já temos uma imagem ou URL definida (value), no modo padrão mostramos prévia ou cartão de link
  if (value) {
    const showImagePreview = isBase64Image || (Boolean(safeExternalUrl) && !imagePreviewError);
    return (
      <>
        <div className="space-y-3">
          <div className="relative group border border-slate-200 bg-slate-900/5 rounded-xl overflow-hidden p-1.5 flex flex-col items-center justify-center transition-all hover:border-slate-300">
            {showImagePreview ? (
              <div className="w-full h-36 bg-slate-950 rounded-lg overflow-hidden flex items-center justify-center relative">
                <img
                  src={isBase64Image ? value : safeExternalUrl!}
                  alt="Preview do Mapa"
                  className="w-full h-full object-contain filter drop-shadow-md"
                  referrerPolicy="no-referrer"
                  onError={() => setImagePreviewError(true)}
                />
                <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/80 to-transparent p-2 flex items-center justify-between">
                  <span className="text-[9px] font-black tracking-widest text-white uppercase truncate max-w-[70%]">
                    {isBase64Image ? 'Imagem Carregada (Base64)' : 'Link Externo'}
                  </span>
                  <span className="text-[8px] font-bold text-slate-300 uppercase bg-slate-800/80 px-1.5 py-0.5 rounded-md backdrop-blur-xs">
                    {isBase64Image ? 'Compacta' : 'URL'}
                  </span>
                </div>
              </div>
            ) : (
              <div className="w-full py-5 px-3 bg-indigo-50/70 rounded-lg border border-indigo-100 flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-lg bg-white border border-indigo-200 flex items-center justify-center text-indigo-600 shrink-0">
                  <LinkIcon className="w-4 h-4" />
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-[10px] font-black uppercase tracking-wider text-indigo-900">
                    Link de Arquivo / Rota
                  </p>
                  <p className="text-[11px] font-medium text-indigo-700 truncate" title={safeExternalUrl || value}>
                    {safeExternalUrl || value}
                  </p>
                </div>
              </div>
            )}

            {/* Barra de Ações Rápidas */}
            <div className="w-full flex gap-2 mt-2 px-0.5">
              {isBase64Image ? (
                <button
                  type="button"
                  onClick={() => setLightboxOpen(true)}
                  className="flex-1 flex items-center justify-center gap-1.5 py-1.5 text-[9px] font-black rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 transition-all uppercase tracking-wider cursor-pointer"
                  title="Visualizar em tamanho real"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-blue-600" /> Abrir Mapa
                </button>
              ) : safeExternalUrl ? (
                <a
                  href={safeExternalUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex-1 flex items-center justify-center gap-1.5 py-1.5 text-[9px] font-black rounded-lg border border-slate-200 bg-white text-slate-700 hover:bg-blue-50 hover:text-blue-700 hover:border-blue-200 transition-all uppercase tracking-wider cursor-pointer no-underline"
                  title={`Abrir link em nova aba: ${safeExternalUrl}`}
                >
                  <ExternalLink className="w-3.5 h-3.5 text-blue-600" /> Abrir Link
                </a>
              ) : (
                <div className="flex-1 flex items-center justify-center py-1.5 text-[9px] font-bold text-rose-600 bg-rose-50 rounded-lg border border-rose-200">
                  Link inválido
                </div>
              )}
              {!readOnly && (
                <button
                  type="button"
                  onClick={() => void onChange('')}
                  className="flex items-center justify-center p-1.5 text-[9px] font-black rounded-lg border border-rose-100 bg-rose-50 text-rose-600 hover:bg-rose-100 transition-all uppercase tracking-wider w-10 cursor-pointer"
                  title="Remover e carregar outro anexo"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        </div>
        {renderLightbox()}
      </>
    );
  }

  // Se não temos imagem/link no modo compacto
  if (compact) {
    if (readOnly) {
      return (
        <span className="text-[10px] font-medium text-slate-400 px-2">Sem link</span>
      );
    }

    return (
      <div className="flex flex-col items-end">
        <div className="flex items-center gap-1">
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleFileChange}
          />
          {mode === 'link' ? (
            <div className="relative flex items-center flex-1 min-w-[145px]">
              <input
                type="text"
                value={urlDraft}
                onChange={(e) => {
                  setUrlDraft(e.target.value);
                  if (urlError) setUrlError(null);
                }}
                onPaste={handleUrlPaste}
                onBlur={() => {
                  if (urlDraft.trim()) commitUrlValue(urlDraft);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commitUrlValue(urlDraft);
                  } else if (e.key === 'Escape') {
                    setUrlDraft('');
                    setUrlError(null);
                  }
                }}
                className={cn(
                  "w-full pl-6 py-1 bg-white border rounded-lg text-xs font-semibold text-slate-700 placeholder:text-slate-400 focus:border-blue-500 outline-none h-7",
                  urlDraft.trim() ? "pr-6" : "pr-2",
                  urlError ? "border-rose-400" : "border-slate-200"
                )}
                placeholder="Cole o link do arquivo..."
              />
              <div className="absolute left-1.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none">
                <LinkIcon className="w-3 h-3" />
              </div>
              {urlDraft.trim() && (
                <button
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    commitUrlValue(urlDraft);
                  }}
                  className="absolute right-1 top-1/2 -translate-y-1/2 p-0.5 text-emerald-600 hover:bg-emerald-50 rounded cursor-pointer"
                  title="Salvar link"
                >
                  <Check className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          ) : (
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={isUploading}
              className="flex-1 flex items-center justify-center gap-1 px-2.5 py-1 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 border border-indigo-200 rounded-lg text-xs font-bold transition-all h-7 cursor-pointer"
            >
              {isUploading ? (
                <>
                  <Loader2 className="w-3 h-3 animate-spin" />
                  <span className="text-[10px]">Enviando...</span>
                </>
              ) : (
                <>
                  <Upload className="w-3 h-3 text-indigo-600" />
                  <span className="text-[10px]">Upload Imagem</span>
                </>
              )}
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setUrlError(null);
              setMode(mode === 'link' ? 'upload' : 'link');
            }}
            className="px-2 py-1 bg-slate-100 hover:bg-slate-200 text-slate-600 rounded-lg text-[10px] font-black transition-all h-7 shrink-0 uppercase cursor-pointer"
            title={mode === 'link' ? 'Alternar para Upload de Imagem' : 'Alternar para Link (URL)'}
          >
            {mode === 'link' ? 'Upload' : 'URL'}
          </button>
        </div>
        {urlError && (
          <span className="text-[9.5px] font-semibold text-rose-600 mt-0.5">
            {urlError}
          </span>
        )}
      </div>
    );
  }

  // Se allowUrl for falso (modo de anexar fotos de O.S. do técnico): direto, compacto e sem opção de link
  if (!allowUrl) {
    return (
      <div
        className={cn(
          "border-2 border-dashed rounded-xl p-2.5 flex flex-col items-center justify-center transition-all cursor-pointer relative min-h-[76px] group",
          dragActive
            ? "border-blue-500 bg-blue-50/40"
            : "border-slate-200 bg-white hover:bg-blue-50/30 hover:border-blue-400",
          (isUploading || readOnly) && "pointer-events-none opacity-80"
        )}
        onClick={() => fileInputRef.current?.click()}
        onDragEnter={handleDrag}
        onDragOver={handleDrag}
        onDragLeave={handleDrag}
        onDrop={handleDrop}
      >
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={handleFileChange}
        />
        {isUploading ? (
          <div className="flex flex-col items-center gap-1.5 text-blue-600 py-1">
            <Loader2 className="w-5 h-5 animate-spin text-blue-500" />
            <span className="text-[9px] font-black uppercase tracking-wider text-blue-700 animate-pulse">Processando Foto...</span>
          </div>
        ) : (
          <div className="flex flex-col items-center text-center">
            <div className="w-7 h-7 bg-blue-50 text-blue-600 rounded-full flex items-center justify-center shadow-2xs mb-1 border border-blue-100 group-hover:bg-blue-600 group-hover:text-white transition-all">
              <Camera className="w-3.5 h-3.5" />
            </div>
            <span className="text-xs font-black text-slate-700 group-hover:text-blue-700 leading-tight">Anexar Foto</span>
            <span className="text-[8.5px] text-slate-400 mt-0.5 font-bold uppercase tracking-wider">Câmera / Arquivo</span>
          </div>
        )}
      </div>
    );
  }

  // Se não temos imagem, mostramos a interface de escolha de modo (para rotas/mapas com suporte a link)
  return (
    <div className="space-y-2.5">
      <div className="flex gap-1 p-1 bg-slate-100/80 rounded-xl border border-slate-200/40">
        <button
          type="button"
          onClick={() => {
            setUrlError(null);
            setMode('link');
          }}
          className={cn(
            "flex-1 flex items-center justify-center gap-1.5 py-1.5 text-[9px] font-black rounded-lg transition-all uppercase tracking-widest leading-none cursor-pointer",
            mode === 'link'
              ? "bg-white text-slate-800 shadow-xs border border-slate-200/20"
              : "text-slate-500 hover:text-slate-800 hover:bg-slate-200/50"
          )}
        >
          <LinkIcon className="w-3 h-3 text-blue-500" /> Link (URL)
        </button>
        <button
          type="button"
          onClick={() => {
            setUrlError(null);
            setMode('upload');
          }}
          className={cn(
            "flex-1 flex items-center justify-center gap-1.5 py-1.5 text-[9px] font-black rounded-lg transition-all uppercase tracking-widest leading-none cursor-pointer",
            mode === 'upload'
              ? "bg-white text-slate-800 shadow-xs border border-slate-200/20"
              : "text-slate-500 hover:text-slate-800 hover:bg-slate-200/50"
          )}
        >
          <ImageIcon className="w-3 h-3 text-indigo-500" /> Enviar
        </button>
      </div>

      {mode === 'link' ? (
        <div className="space-y-1">
          <div className="relative flex items-center">
            <input
              type="text"
              value={urlDraft}
              onChange={(e) => {
                setUrlDraft(e.target.value);
                if (urlError) setUrlError(null);
              }}
              onPaste={handleUrlPaste}
              onBlur={() => {
                if (urlDraft.trim()) commitUrlValue(urlDraft);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitUrlValue(urlDraft);
                }
              }}
              className={cn(
                "w-full pl-8 pr-8 py-2 bg-white border rounded-xl text-xs font-semibold text-slate-700 placeholder:text-slate-400 focus:ring-2 focus:ring-blue-500/10 focus:border-blue-500 outline-none transition-all shadow-2xs",
                urlError ? "border-rose-400" : "border-slate-200"
              )}
              placeholder="Cole o link do arquivo ou mapa (https://...)"
            />
            <div className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none">
              <LinkIcon className="w-3.5 h-3.5" />
            </div>
            {urlDraft.trim() && (
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  commitUrlValue(urlDraft);
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-1 text-emerald-600 hover:bg-emerald-50 rounded cursor-pointer"
                title="Salvar link"
              >
                <Check className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          {urlError && (
            <p className="text-[10px] font-semibold text-rose-600 pl-1">{urlError}</p>
          )}
        </div>
      ) : (
        <div
          className={cn(
            "border-2 border-dashed rounded-xl p-4 flex flex-col items-center justify-center transition-all cursor-pointer relative min-h-[96px]",
            dragActive
              ? "border-indigo-500 bg-indigo-50/40"
              : "border-slate-200 bg-slate-50/50 hover:bg-slate-50 hover:border-slate-300",
            isUploading && "pointer-events-none opacity-80"
          )}
          onClick={() => fileInputRef.current?.click()}
          onDragEnter={handleDrag}
          onDragOver={handleDrag}
          onDragLeave={handleDrag}
          onDrop={handleDrop}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={handleFileChange}
          />
          {isUploading ? (
            <div className="flex flex-col items-center gap-2 text-indigo-600 py-1">
              <Loader2 className="w-6 h-6 animate-spin text-indigo-500" />
              <span className="text-[9px] font-black uppercase tracking-widest text-indigo-700 animate-pulse">Processando Imagem...</span>
            </div>
          ) : (
            <div className="flex flex-col items-center text-center">
              <div className="w-8 h-8 bg-white rounded-full flex items-center justify-center shadow-xs mb-1.5 border border-slate-100">
                <Upload className="w-4 h-4 text-indigo-500" />
              </div>
              <span className="text-xs font-extrabold text-slate-700 leading-none">Arraste ou clique para enviar</span>
              <span className="text-[8px] text-slate-400 mt-1 font-bold uppercase tracking-widest">Formatos aceitos: JPG, PNG, GIF</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
