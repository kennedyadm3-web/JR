import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { format, parseISO } from 'date-fns';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export function formatDate(date: string | Date) {
  if (!date) return '';
  if (typeof date === 'string') {
    const match = date.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (match) {
      const [_, year, month, day] = match;
      return `${day}/${month}/${year}`;
    }
  }
  const d = new Date(date);
  return d.toLocaleDateString('pt-BR');
}

export function generateInitialOsNumber(): string {
  const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const l1 = letters.charAt(Math.floor(Math.random() * letters.length));
  const l2 = letters.charAt(Math.floor(Math.random() * letters.length));
  const nums = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
  return `${l1}${l2}${nums}`;
}

/**
 * Extrai com máxima precisão o timestamp (em ms) da data de criação original da Ordem de Serviço.
 * Garante que edições posteriores (updatedAt) nunca alterem a posição ou ordenação da O.S.
 */
export function getOrderCreationTimestamp(order: any): number {
  if (!order) return 0;

  // 1º: Campo explícito createdAt (Timestamp Firestore, string ISO, toDate, toMillis ou ms)
  const c = order.createdAt;
  if (c) {
    if (typeof c === 'number' && !isNaN(c) && c > 0) return c;
    if (typeof c === 'string') {
      const t = new Date(c).getTime();
      if (!isNaN(t) && t > 0) return t;
    }
    if (typeof c === 'object') {
      if (typeof c.toMillis === 'function') return c.toMillis();
      if (typeof c.toDate === 'function') return c.toDate().getTime();
      if (c.seconds !== undefined) return c.seconds * 1000 + (c.nanoseconds ? Math.floor(c.nanoseconds / 1000000) : 0);
      if (c._seconds !== undefined) return c._seconds * 1000;
    }
  }

  // 2º: Data de abertura original informada na criação (openedAt)
  const o = order.openedAt;
  if (o) {
    if (typeof o === 'number' && !isNaN(o) && o > 0) return o;
    if (typeof o === 'string') {
      const t = new Date(o).getTime();
      if (!isNaN(t) && t > 0) return t;
    }
    if (typeof o === 'object') {
      if (typeof o.toMillis === 'function') return o.toMillis();
      if (typeof o.toDate === 'function') return o.toDate().getTime();
      if (o.seconds !== undefined) return o.seconds * 1000;
      if (o._seconds !== undefined) return o._seconds * 1000;
    }
  }

  // 3º: Campo date genérico
  const d = order.date;
  if (d) {
    if (typeof d === 'number' && !isNaN(d) && d > 0) return d;
    if (typeof d === 'string') {
      const t = new Date(d).getTime();
      if (!isNaN(t) && t > 0) return t;
    }
  }

  // 4º: Se o ID contiver timestamp numérico de geração
  if (typeof order.id === 'string') {
    const match = order.id.match(/\d{10,13}/);
    if (match) {
      const parsed = parseInt(match[0], 10);
      if (!isNaN(parsed) && parsed > 1000000000) {
        return parsed < 10000000000 ? parsed * 1000 : parsed;
      }
    }
  }

  return 0;
}

/**
 * Normaliza texto removendo acentos, pontuação redundante e padronizando em maiúsculas ou minúsculas.
 */
export function normalizeText(str: string): string {
  return (str || '')
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\w\s]/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normaliza qualquer valor de técnico convertendo estritamente para MAIÚSCULAS
 * e removendo acentuações para padronização total na busca e indexação.
 */
export function normalizeToUpper(str: string | undefined | null): string {
  if (!str) return '';
  return normalizeText(String(str)).toUpperCase();
}

/**
 * Compara se um valor de técnico (campo string em registro ou OS) corresponde ao técnico-alvo.
 * Transforma todas as letras em MAIÚSCULAS e remove acentos para garantir busca sem falhas.
 */
export function matchesTechnician(
  techField: string | undefined | null,
  targetTechNameOrId: string | undefined | null,
  allTechs: { id?: string; name: string }[] = []
): boolean {
  if (!techField || !targetTechNameOrId) return false;
  const rawField = String(techField).trim().toUpperCase();
  const rawTarget = String(targetTechNameOrId).trim().toUpperCase();
  if (!rawField || !rawTarget) return false;

  // 1. Igualdade estrita em MAIÚSCULAS
  if (rawField === rawTarget) return true;

  // 2. Normalização sem acentos em MAIÚSCULAS
  const normField = normalizeToUpper(rawField);
  const normTarget = normalizeToUpper(rawTarget);
  if (normField && normTarget && normField === normTarget) return true;

  // 3. Resolução via lista de técnicos (ID -> Nome ou Nome -> ID em MAIÚSCULAS)
  const targetObj = allTechs.find(t => 
    (t.id && t.id.toUpperCase() === rawTarget) || 
    normalizeToUpper(t.name) === normTarget
  );

  if (targetObj) {
    if (targetObj.id && rawField === targetObj.id.toUpperCase()) return true;
    if (targetObj.name && normalizeToUpper(rawField) === normalizeToUpper(targetObj.name)) return true;
  }

  const fieldObj = allTechs.find(t => 
    (t.id && t.id.toUpperCase() === rawField) || 
    normalizeToUpper(t.name) === normField
  );

  if (fieldObj) {
    if (fieldObj.name && normalizeToUpper(fieldObj.name) === normTarget) return true;
    if (targetObj && fieldObj.id && targetObj.id && fieldObj.id.toUpperCase() === targetObj.id.toUpperCase()) return true;
  }

  return false;
}

/**
 * Ordena ordens de serviço estritamente pela data de criação original (da mais recente para a mais antiga).
 */
export function sortOrdersByCreationDateDesc<T extends { id?: string }>(ordersList: T[]): T[] {
  return [...ordersList].sort((a, b) => {
    const timeA = getOrderCreationTimestamp(a);
    const timeB = getOrderCreationTimestamp(b);
    if (timeB !== timeA) {
      return timeB - timeA; // Mais recente primeiro
    }
    return String(b.id || '').localeCompare(String(a.id || ''));
  });
}

/**
 * Normaliza uma string de rota para comparação insensível a maiúsculas/minúsculas, acentos e pontuações.
 */
export function normalizeRouteKey(rawRoute?: string): string {
  if (!rawRoute || !String(rawRoute).trim()) return 'sem rota';
  const clean = String(rawRoute)
    .replace(/^rota\s*:\s*/i, '')
    .replace(/^rota\s+/i, '')
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/g, "");
  return clean || 'sem rota';
}

/**
 * Normaliza e resolve o nome canônico de uma rota para agrupamento unificado.
 * Remove prefixos "ROTA:", "Rota:" e unifica chaves de rota por ID ou Nome.
 */
export function getCanonicalRouteName(rawRoute?: string, routeConfigs: any[] = []): string {
  if (!rawRoute || !String(rawRoute).trim()) return 'Sem Rota';

  const rawStr = String(rawRoute).trim();
  // Limpa prefixos redundantes como "ROTA:", "Rota:", "ROTA "
  const cleanStr = rawStr
    .replace(/^rota\s*:\s*/i, '')
    .replace(/^rota\s+/i, '')
    .trim();

  if (!cleanStr) return 'Sem Rota';

  const normTarget = normalizeRouteKey(cleanStr);

  if (Array.isArray(routeConfigs) && routeConfigs.length > 0) {
    const matched = routeConfigs.find(c => {
      if (!c) return false;
      if (c.id && (c.id === rawStr || c.id === cleanStr || normalizeRouteKey(c.id) === normTarget)) return true;
      if (c.routeName) {
        if (c.routeName === rawStr || c.routeName === cleanStr || normalizeRouteKey(c.routeName) === normTarget) return true;
      }
      return false;
    });

    if (matched && matched.routeName) {
      return matched.routeName
        .replace(/^rota\s*:\s*/i, '')
        .replace(/^rota\s+/i, '')
        .trim();
    }
  }

  return cleanStr;
}

/**
 * Faz parsing seguro de strings de data tanto no padrão brasileiro (dd/MM/yyyy [HH:mm[:ss]])
 * quanto no padrão ISO-8601 (yyyy-MM-dd[THH:mm:ss...]), evitando inversão dia/mês ou Invalid Date.
 */
export function parseFlexibleDate(dateStr: string | null | undefined): Date | null {
  if (!dateStr || typeof dateStr !== 'string') return null;
  const trimmed = dateStr.trim();
  if (!trimmed) return null;

  // 1. Formato brasileiro: dd/MM/yyyy ou dd/MM/yyyy HH:mm[:ss] (também aceita "às")
  const brMatch = trimmed.match(
    /^(\d{2})\/(\d{2})\/(\d{4})(?:[\sT]+(?:às\s+)?(\d{2}):(\d{2})(?::(\d{2}))?)?$/i
  );
  if (brMatch) {
    const day = parseInt(brMatch[1], 10);
    const month = parseInt(brMatch[2], 10);
    const year = parseInt(brMatch[3], 10);
    const hour = brMatch[4] ? parseInt(brMatch[4], 10) : 0;
    const minute = brMatch[5] ? parseInt(brMatch[5], 10) : 0;
    const second = brMatch[6] ? parseInt(brMatch[6], 10) : 0;
    const d = new Date(year, month - 1, day, hour, minute, second);
    if (
      !isNaN(d.getTime()) &&
      d.getFullYear() === year &&
      d.getMonth() === month - 1 &&
      d.getDate() === day
    ) {
      return d;
    }
    return null;
  }

  // 2. Formato ISO somente data (yyyy-MM-dd) — evita deslocamento de fuso UTC
  const isoDateOnly = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoDateOnly) {
    const year = parseInt(isoDateOnly[1], 10);
    const month = parseInt(isoDateOnly[2], 10);
    const day = parseInt(isoDateOnly[3], 10);
    const d = new Date(year, month - 1, day);
    if (
      !isNaN(d.getTime()) &&
      d.getFullYear() === year &&
      d.getMonth() === month - 1 &&
      d.getDate() === day
    ) {
      return d;
    }
    return null;
  }

  // 3. ISO completo ou outros formatos reconhecidos
  try {
    const parsed = parseISO(trimmed);
    if (!isNaN(parsed.getTime())) return parsed;
  } catch {
    // continua para fallback
  }

  const fallback = new Date(trimmed);
  return isNaN(fallback.getTime()) ? null : fallback;
}

/**
 * Formata datas em padrão brasileiro ou ISO de forma segura.
 * Se solicitar horário (HH/mm/ss) e a string não tiver hora, retorna string vazia.
 */
export function formatDateFlexible(
  dateStr: string | null | undefined,
  formatStr: string = 'dd/MM/yyyy'
): string {
  if (!dateStr || typeof dateStr !== 'string') return '';
  const trimmed = dateStr.trim();
  if (!trimmed) return '';

  const requestsTime =
    formatStr.includes('HH') || formatStr.includes('mm') || formatStr.includes('ss');
  if (requestsTime && !trimmed.includes(':')) {
    return '';
  }

  const parsed = parseFlexibleDate(trimmed);
  if (!parsed) {
    return requestsTime ? '' : trimmed;
  }

  try {
    return format(parsed, formatStr);
  } catch {
    return requestsTime ? '' : trimmed;
  }
}

/**
 * Retorna SEMPRE uma única data formatada (dd/MM/yyyy) representando o atendimento/autenticação
 * da equipe técnica no relatório PMOC (nunca concatena múltiplas datas/horários).
 */
export function getSingleRecordAuthDate(
  record:
    | {
        completionDate?: string;
        executionDate?: string;
        clientSignatureDate?: string;
        checklist?: Array<{ checked?: boolean; skipped?: boolean; checkedAt?: string }>;
        month?: string;
      }
    | null
    | undefined,
  fallback: string = ''
): string {
  if (!record) return fallback;

  // 1. Prioriza a data mais recente dos itens atendidos (ou marcados) do checklist
  let latestChecklistDate: Date | null = null;
  let latestAnyChecklistDate: Date | null = null;

  if (Array.isArray(record.checklist)) {
    for (const item of record.checklist) {
      if (!item || !item.checkedAt) continue;
      const d = parseFlexibleDate(item.checkedAt);
      if (!d) continue;

      if (!latestAnyChecklistDate || d.getTime() > latestAnyChecklistDate.getTime()) {
        latestAnyChecklistDate = d;
      }
      if (item.checked && !item.skipped) {
        if (!latestChecklistDate || d.getTime() > latestChecklistDate.getTime()) {
          latestChecklistDate = d;
        }
      }
    }
  }

  const chosenFromChecklist = latestChecklistDate || latestAnyChecklistDate;
  if (chosenFromChecklist) {
    return format(chosenFromChecklist, 'dd/MM/yyyy');
  }

  // 2. Fallbacks em ordem de prioridade: completionDate -> executionDate -> clientSignatureDate
  const candidates = [record.completionDate, record.executionDate, record.clientSignatureDate];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const d = parseFlexibleDate(candidate);
    if (d) return format(d, 'dd/MM/yyyy');
  }

  return fallback;
}



