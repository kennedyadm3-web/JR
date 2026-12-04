// Motor local de telemetria de consumo do Firestore (custo zero no banco de dados).
// Persiste agregados diários em localStorage (até 30 dias) e mantém log detalhado da sessão em memória.

export type TelemetryOperation =
  | 'read_query'
  | 'read_doc'
  | 'read_count'
  | 'listener'
  | 'write_add'
  | 'write_set'
  | 'write_update'
  | 'write_batch'
  | 'delete'
  | 'cache_hit';

export interface CollectionUsageStats {
  collection: string;
  reads: number;            // Documentos faturados em leitura (servidor)
  writes: number;           // Documentos gravados (add/set/update/batch)
  deletes: number;          // Documentos excluídos
  queries: number;          // Total de requisições ao servidor
  cacheHits: number;        // Consultas atendidas sem ir ao servidor (RAM / sessionStorage / IndexedDB)
  docBytesRead: number;     // Bytes de dados estruturados lidos (sem imagens Base64)
  imageBytesRead: number;   // Bytes de imagens/assinaturas Base64 lidos
  docBytesWritten: number;  // Bytes de dados estruturados gravados
  imageBytesWritten: number;// Bytes de imagens/assinaturas Base64 gravados
  totalLatencyMs: number;
  latencySamples: number;
}

export interface HourlyUsageBucket {
  hour: number; // 0..23
  reads: number;
  writes: number;
  deletes: number;
  cacheHits: number;
  docBytes: number;
  imageBytes: number;
}

export interface DailyUsageRecord {
  date: string; // YYYY-MM-DD (fuso local)
  reads: number;
  writes: number;
  deletes: number;
  queries: number;
  cacheHits: number;
  docBytesRead: number;
  imageBytesRead: number;
  docBytesWritten: number;
  imageBytesWritten: number;
  totalLatencyMs: number;
  latencySamples: number;
  byCollection: Record<string, CollectionUsageStats>;
  byHour: Record<string, HourlyUsageBucket>;
}

export interface TelemetryEventEntry {
  id: string;
  timestamp: number;
  operation: TelemetryOperation;
  collection: string;
  source: 'server' | 'cache';
  docsCount: number;
  billedUnits: number;
  docBytes: number;
  imageBytes: number;
  latencyMs: number;
  detail?: string;
}

export interface QuotaReferenceLimits {
  dailyReads: number;
  dailyWrites: number;
  dailyDeletes: number;
  dailyTrafficMB: number;
}

interface StoredTelemetryState {
  version: 1;
  days: Record<string, DailyUsageRecord>;
  limits: QuotaReferenceLimits;
  updatedAt: number;
}

const STORAGE_KEY = 'lefrio_db_usage_telemetry_v1';
const MAX_DAYS_STORED = 30;
const MAX_SESSION_EVENTS = 120;

export const DEFAULT_QUOTA_LIMITS: QuotaReferenceLimits = {
  dailyReads: 50000,    // Referência diária Spark/Free Firestore
  dailyWrites: 20000,   // Referência diária Spark/Free Firestore
  dailyDeletes: 20000,  // Referência diária Spark/Free Firestore
  dailyTrafficMB: 340,  // ~10 GB/mês distribuídos em 30 dias
};

const COLLECTION_LABELS: Record<string, string> = {
  serviceOrders: 'Ordens de Serviço',
  'serviceOrders/media': 'Mídias de O.S. (Fotos/Assinaturas)',
  maintenanceRecords: 'Preventivas / Cronograma',
  equipments: 'Equipamentos',
  serviceCalls: 'Chamados / Reparos',
  publicCallsShares: 'Painel Externo de Chamados',
  addresses: 'Endereços / Unidades',
  clients: 'Clientes',
  technicians: 'Técnicos',
  technicalReports: 'Laudos Técnicos',
  travelCards: 'Rotas de Viagem',
  routeConfigurations: 'Configuração de Rotas',
  routePlannings: 'Planejamento de Rotas',
  routeExpenses: 'Despesas de Rotas',
  contractsPerformance: 'Contratos / Desempenho',
  jettingControl: 'Controle de Jateamento',
  editHistory: 'Histórico de Atividades',
  notifications: 'Notificações',
  tasks: 'Tarefas',
  muralPosts: 'Mural / Comunicados',
  inspections: 'Vistorias / Inspeções',
  adjustments: 'Ajustes',
  users: 'Usuários',
  serviceCatalog: 'Catálogo de Serviços',
  technicianConnections: 'Conexões de Técnicos',
  settings: 'Configurações',
  unknown: 'Outras Coleções',
};

export function getCollectionDisplayName(collectionName: string): string {
  if (!collectionName) return COLLECTION_LABELS.unknown;
  if (COLLECTION_LABELS[collectionName]) return COLLECTION_LABELS[collectionName];
  if (collectionName.includes('/media')) return 'Mídias de O.S. (Fotos/Assinaturas)';
  const root = collectionName.split('/')[0];
  return COLLECTION_LABELS[root] || collectionName;
}

export function getLocalDateKey(date: Date = new Date()): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

// Extrai o nome da coleção a partir de CollectionReference, DocumentReference ou Query do Firestore SDK v10-12
export function extractCollectionFromRef(refOrQuery: any, fallback = 'unknown'): string {
  if (!refOrQuery) return fallback;
  try {
    if (typeof refOrQuery === 'string') {
      return normalizeCollectionPath(refOrQuery);
    }
    if (typeof refOrQuery.path === 'string' && refOrQuery.path) {
      return normalizeCollectionPath(refOrQuery.path);
    }
    const qPath = refOrQuery._query?.path;
    if (qPath) {
      if (Array.isArray(qPath.segments) && qPath.segments.length > 0) {
        const offset = typeof qPath.offset === 'number' ? qPath.offset : 0;
        const len = typeof qPath.len === 'number' ? qPath.len : qPath.segments.length - offset;
        const segs = qPath.segments.slice(offset, offset + len);
        if (segs.length > 0) return normalizeCollectionPath(segs.join('/'));
      }
      if (typeof qPath.canonicalString === 'function') {
        const str = qPath.canonicalString();
        if (str) return normalizeCollectionPath(str);
      }
    }
    if (refOrQuery._path?.segments && Array.isArray(refOrQuery._path.segments)) {
      const offset = typeof refOrQuery._path.offset === 'number' ? refOrQuery._path.offset : 0;
      const len = typeof refOrQuery._path.len === 'number' ? refOrQuery._path.len : refOrQuery._path.segments.length - offset;
      const segs = refOrQuery._path.segments.slice(offset, offset + len);
      if (segs.length > 0) return normalizeCollectionPath(segs.join('/'));
    }
    if (refOrQuery.parent?.id) {
      return normalizeCollectionPath(refOrQuery.parent.id);
    }
    if (typeof refOrQuery.id === 'string' && refOrQuery.id) {
      return normalizeCollectionPath(refOrQuery.id);
    }
  } catch {
    // Fallback silencioso
  }
  return fallback;
}

function normalizeCollectionPath(rawPath: string): string {
  const clean = rawPath.replace(/^\/+|\/+$/g, '');
  if (!clean) return 'unknown';
  const parts = clean.split('/').filter(Boolean);
  if (parts.length === 0) return 'unknown';
  // Subcoleção de mídias de O.S. (serviceOrders/{id}/media[/attachments])
  if (parts[0] === 'serviceOrders' && parts.includes('media')) {
    return 'serviceOrders/media';
  }
  return parts[0];
}

// Estima o tamanho de payload de documentos separando dados estruturados (JSON) de imagens/assinaturas Base64
export function estimatePayloadBytes(value: any): { docBytes: number; imageBytes: number } {
  let docBytes = 0;
  let imageBytes = 0;

  const walk = (node: any, depth: number) => {
    if (node === null || node === undefined) {
      docBytes += 4;
      return;
    }
    const t = typeof node;
    if (t === 'string') {
      const len = node.length;
      if (
        len > 128 &&
        (node.startsWith('data:image/') ||
          node.startsWith('data:application/pdf') ||
          (len > 2048 && /^[A-Za-z0-9+/=\r\n]+$/.test(node.slice(0, 120))))
      ) {
        imageBytes += len;
      } else {
        docBytes += len + 2;
      }
      return;
    }
    if (t === 'number' || t === 'boolean') {
      docBytes += 8;
      return;
    }
    if (depth > 6) {
      docBytes += 32;
      return;
    }
    if (node instanceof Date) {
      docBytes += 24;
      return;
    }
    if (Array.isArray(node)) {
      docBytes += 4;
      // Limita iteração de arrays gigantes de números/strings simples sem perder precisão de fotos
      const maxInspect = node.length > 300 ? 100 : node.length;
      const beforeDoc = docBytes;
      const beforeImg = imageBytes;
      for (let i = 0; i < maxInspect; i++) {
        walk(node[i], depth + 1);
      }
      if (node.length > maxInspect && maxInspect > 0) {
        const scale = (node.length - maxInspect) / maxInspect;
        docBytes += Math.round((docBytes - beforeDoc) * scale);
        imageBytes += Math.round((imageBytes - beforeImg) * scale);
      }
      return;
    }
    if (t === 'object') {
      // Firestore Timestamp / FieldValue
      if (typeof node.seconds === 'number' && typeof node.nanoseconds === 'number') {
        docBytes += 24;
        return;
      }
      if (typeof node._methodName === 'string') {
        docBytes += 20;
        return;
      }
      const keys = Object.keys(node);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        docBytes += k.length + 4;
        walk(node[k], depth + 1);
      }
    }
  };

  try {
    walk(value, 0);
  } catch {
    // Proteção contra estruturas inesperadas
  }

  return { docBytes, imageBytes };
}

export function estimateSnapshotBytes(snapshot: any): { docsCount: number; docBytes: number; imageBytes: number } {
  if (!snapshot) return { docsCount: 0, docBytes: 0, imageBytes: 0 };
  try {
    if (Array.isArray(snapshot.docs)) {
      const docs = snapshot.docs;
      const count = docs.length;
      if (count === 0) return { docsCount: 0, docBytes: 64, imageBytes: 0 };

      // Para snapshots muito grandes (>250 docs), amostra 80 docs uniformemente e extrapola para manter custo de CPU < 2ms
      if (count > 250) {
        const sampleSize = 80;
        const step = count / sampleSize;
        let sampleDocBytes = 0;
        let sampleImgBytes = 0;
        for (let i = 0; i < sampleSize; i++) {
          const d = docs[Math.min(count - 1, Math.floor(i * step))];
          const est = estimatePayloadBytes(d?.data ? d.data() : d);
          sampleDocBytes += est.docBytes + 48;
          sampleImgBytes += est.imageBytes;
        }
        const factor = count / sampleSize;
        return {
          docsCount: count,
          docBytes: Math.round(sampleDocBytes * factor),
          imageBytes: Math.round(sampleImgBytes * factor),
        };
      }

      let totalDocBytes = 0;
      let totalImgBytes = 0;
      for (let i = 0; i < count; i++) {
        const d = docs[i];
        const est = estimatePayloadBytes(d?.data ? d.data() : d);
        totalDocBytes += est.docBytes + 48;
        totalImgBytes += est.imageBytes;
      }
      return { docsCount: count, docBytes: totalDocBytes, imageBytes: totalImgBytes };
    }

    // DocumentSnapshot individual
    if (typeof snapshot.exists === 'function') {
      if (!snapshot.exists()) return { docsCount: 0, docBytes: 48, imageBytes: 0 };
      const est = estimatePayloadBytes(snapshot.data());
      return { docsCount: 1, docBytes: est.docBytes + 48, imageBytes: est.imageBytes };
    }
  } catch {
    // Fallback silencioso
  }
  return { docsCount: 0, docBytes: 0, imageBytes: 0 };
}

export function mapCacheKeyToCollection(cacheKey: string): string {
  const k = String(cacheKey || '').toLowerCase();
  if (k.startsWith('service_order_media')) return 'serviceOrders/media';
  if (k.startsWith('service_orders') || k.startsWith('service_order')) return 'serviceOrders';
  if (k.startsWith('records')) return 'maintenanceRecords';
  if (k.startsWith('equipments')) return 'equipments';
  if (k.startsWith('service_calls')) return 'serviceCalls';
  if (k.startsWith('addresses')) return 'addresses';
  if (k.startsWith('clients')) return 'clients';
  if (k.startsWith('technicians')) return 'technicians';
  if (k.startsWith('technical_reports')) return 'technicalReports';
  if (k.startsWith('route_configs')) return 'routeConfigurations';
  if (k.startsWith('travelcards') || k.startsWith('travel_cards')) return 'travelCards';
  if (k.startsWith('service_catalog') || k.startsWith('servicecatalog')) return 'serviceCatalog';
  if (k.startsWith('notifications')) return 'notifications';
  if (k.startsWith('users')) return 'users';
  return 'unknown';
}

function createEmptyDay(dateKey: string): DailyUsageRecord {
  return {
    date: dateKey,
    reads: 0,
    writes: 0,
    deletes: 0,
    queries: 0,
    cacheHits: 0,
    docBytesRead: 0,
    imageBytesRead: 0,
    docBytesWritten: 0,
    imageBytesWritten: 0,
    totalLatencyMs: 0,
    latencySamples: 0,
    byCollection: {},
    byHour: {},
  };
}

function createEmptyCollectionStats(collectionName: string): CollectionUsageStats {
  return {
    collection: collectionName,
    reads: 0,
    writes: 0,
    deletes: 0,
    queries: 0,
    cacheHits: 0,
    docBytesRead: 0,
    imageBytesRead: 0,
    docBytesWritten: 0,
    imageBytesWritten: 0,
    totalLatencyMs: 0,
    latencySamples: 0,
  };
}

function createEmptyHourBucket(hour: number): HourlyUsageBucket {
  return {
    hour,
    reads: 0,
    writes: 0,
    deletes: 0,
    cacheHits: 0,
    docBytes: 0,
    imageBytes: 0,
  };
}

class UsageTelemetryStore {
  private state: StoredTelemetryState;
  private sessionEvents: TelemetryEventEntry[] = [];
  private listeners = new Set<() => void>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private eventSeq = 0;

  constructor() {
    this.state = this.loadFromStorage();
  }

  private loadFromStorage(): StoredTelemetryState {
    if (typeof window !== 'undefined' && window.localStorage) {
      try {
        const raw = window.localStorage.getItem(STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && parsed.version === 1 && typeof parsed.days === 'object') {
            return {
              version: 1,
              days: parsed.days || {},
              limits: {
                ...DEFAULT_QUOTA_LIMITS,
                ...(parsed.limits || {}),
              },
              updatedAt: parsed.updatedAt || Date.now(),
            };
          }
        }
      } catch {
        // Ignora dados corrompidos
      }
    }
    return {
      version: 1,
      days: {},
      limits: { ...DEFAULT_QUOTA_LIMITS },
      updatedAt: Date.now(),
    };
  }

  private schedulePersist() {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistNow();
    }, 600);
  }

  private persistNow() {
    if (typeof window === 'undefined' || !window.localStorage) return;
    try {
      // Mantém apenas os últimos 30 dias para manter o localStorage leve
      const sortedDates = Object.keys(this.state.days).sort();
      if (sortedDates.length > MAX_DAYS_STORED) {
        const toDelete = sortedDates.slice(0, sortedDates.length - MAX_DAYS_STORED);
        for (const d of toDelete) {
          delete this.state.days[d];
        }
      }
      this.state.updatedAt = Date.now();
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      // Se o localStorage estiver cheio, remove dias mais antigos
      try {
        const sortedDates = Object.keys(this.state.days).sort();
        const keep = sortedDates.slice(-7);
        const trimmed: Record<string, DailyUsageRecord> = {};
        for (const d of keep) trimmed[d] = this.state.days[d];
        this.state.days = trimmed;
        window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
      } catch {}
    }
  }

  private notify() {
    this.listeners.forEach(fn => {
      try {
        fn();
      } catch {}
    });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private ensureToday(): { day: DailyUsageRecord; hourBucket: HourlyUsageBucket } {
    const now = new Date();
    const dateKey = getLocalDateKey(now);
    const hourKey = String(now.getHours());

    if (!this.state.days[dateKey]) {
      this.state.days[dateKey] = createEmptyDay(dateKey);
    }
    const day = this.state.days[dateKey];
    if (!day.byHour[hourKey]) {
      day.byHour[hourKey] = createEmptyHourBucket(now.getHours());
    }
    return { day, hourBucket: day.byHour[hourKey] };
  }

  private pushEvent(evt: Omit<TelemetryEventEntry, 'id' | 'timestamp'>) {
    this.eventSeq += 1;
    this.sessionEvents.unshift({
      ...evt,
      id: `${Date.now()}_${this.eventSeq}`,
      timestamp: Date.now(),
    });
    if (this.sessionEvents.length > MAX_SESSION_EVENTS) {
      this.sessionEvents.length = MAX_SESSION_EVENTS;
    }
  }

  recordRead(params: {
    collection: string;
    operation: 'read_query' | 'read_doc' | 'read_count' | 'listener';
    docsCount: number;
    billedReads: number;
    docBytes?: number;
    imageBytes?: number;
    latencyMs?: number;
    fromCache?: boolean;
    detail?: string;
  }) {
    const colName = normalizeCollectionPath(params.collection || 'unknown');
    const docBytes = Math.max(0, Math.round(params.docBytes || 0));
    const imageBytes = Math.max(0, Math.round(params.imageBytes || 0));
    const latencyMs = Math.max(0, Math.round(params.latencyMs || 0));
    const isCache = Boolean(params.fromCache);

    const { day, hourBucket } = this.ensureToday();
    if (!day.byCollection[colName]) {
      day.byCollection[colName] = createEmptyCollectionStats(colName);
    }
    const col = day.byCollection[colName];

    if (isCache) {
      day.cacheHits += 1;
      col.cacheHits += 1;
      hourBucket.cacheHits += 1;
    } else {
      const billed = Math.max(0, Math.round(params.billedReads));
      day.reads += billed;
      day.queries += 1;
      day.docBytesRead += docBytes;
      day.imageBytesRead += imageBytes;

      col.reads += billed;
      col.queries += 1;
      col.docBytesRead += docBytes;
      col.imageBytesRead += imageBytes;

      hourBucket.reads += billed;
      hourBucket.docBytes += docBytes;
      hourBucket.imageBytes += imageBytes;

      if (latencyMs > 0) {
        day.totalLatencyMs += latencyMs;
        day.latencySamples += 1;
        col.totalLatencyMs += latencyMs;
        col.latencySamples += 1;
      }
    }

    this.pushEvent({
      operation: isCache ? 'cache_hit' : params.operation,
      collection: colName,
      source: isCache ? 'cache' : 'server',
      docsCount: params.docsCount,
      billedUnits: isCache ? 0 : params.billedReads,
      docBytes,
      imageBytes,
      latencyMs,
      detail: params.detail,
    });

    this.schedulePersist();
    this.notify();
  }

  recordCacheHit(collection: string, docsCount = 0, detail?: string) {
    const colName = normalizeCollectionPath(collection || 'unknown');
    const { day, hourBucket } = this.ensureToday();
    if (!day.byCollection[colName]) {
      day.byCollection[colName] = createEmptyCollectionStats(colName);
    }
    const col = day.byCollection[colName];
    day.cacheHits += 1;
    col.cacheHits += 1;
    hourBucket.cacheHits += 1;

    this.pushEvent({
      operation: 'cache_hit',
      collection: colName,
      source: 'cache',
      docsCount,
      billedUnits: 0,
      docBytes: 0,
      imageBytes: 0,
      latencyMs: 0,
      detail,
    });

    this.schedulePersist();
    this.notify();
  }

  recordWrite(params: {
    collection: string;
    operation: 'write_add' | 'write_set' | 'write_update' | 'write_batch';
    docsCount?: number;
    docBytes?: number;
    imageBytes?: number;
    latencyMs?: number;
    detail?: string;
  }) {
    const colName = normalizeCollectionPath(params.collection || 'unknown');
    const count = Math.max(1, Math.round(params.docsCount || 1));
    const docBytes = Math.max(0, Math.round(params.docBytes || 0));
    const imageBytes = Math.max(0, Math.round(params.imageBytes || 0));
    const latencyMs = Math.max(0, Math.round(params.latencyMs || 0));

    const { day, hourBucket } = this.ensureToday();
    if (!day.byCollection[colName]) {
      day.byCollection[colName] = createEmptyCollectionStats(colName);
    }
    const col = day.byCollection[colName];

    day.writes += count;
    day.queries += 1;
    day.docBytesWritten += docBytes;
    day.imageBytesWritten += imageBytes;

    col.writes += count;
    col.queries += 1;
    col.docBytesWritten += docBytes;
    col.imageBytesWritten += imageBytes;

    hourBucket.writes += count;
    hourBucket.docBytes += docBytes;
    hourBucket.imageBytes += imageBytes;

    if (latencyMs > 0) {
      day.totalLatencyMs += latencyMs;
      day.latencySamples += 1;
      col.totalLatencyMs += latencyMs;
      col.latencySamples += 1;
    }

    this.pushEvent({
      operation: params.operation,
      collection: colName,
      source: 'server',
      docsCount: count,
      billedUnits: count,
      docBytes,
      imageBytes,
      latencyMs,
      detail: params.detail,
    });

    this.schedulePersist();
    this.notify();
  }

  recordDelete(params: {
    collection: string;
    docsCount?: number;
    latencyMs?: number;
    detail?: string;
  }) {
    const colName = normalizeCollectionPath(params.collection || 'unknown');
    const count = Math.max(1, Math.round(params.docsCount || 1));
    const latencyMs = Math.max(0, Math.round(params.latencyMs || 0));

    const { day, hourBucket } = this.ensureToday();
    if (!day.byCollection[colName]) {
      day.byCollection[colName] = createEmptyCollectionStats(colName);
    }
    const col = day.byCollection[colName];

    day.deletes += count;
    day.queries += 1;
    col.deletes += count;
    col.queries += 1;
    hourBucket.deletes += count;

    if (latencyMs > 0) {
      day.totalLatencyMs += latencyMs;
      day.latencySamples += 1;
      col.totalLatencyMs += latencyMs;
      col.latencySamples += 1;
    }

    this.pushEvent({
      operation: 'delete',
      collection: colName,
      source: 'server',
      docsCount: count,
      billedUnits: count,
      docBytes: 0,
      imageBytes: 0,
      latencyMs,
      detail: params.detail,
    });

    this.schedulePersist();
    this.notify();
  }

  getLimits(): QuotaReferenceLimits {
    return { ...this.state.limits };
  }

  updateLimits(nextLimits: Partial<QuotaReferenceLimits>) {
    this.state.limits = {
      dailyReads: Math.max(100, Math.round(nextLimits.dailyReads ?? this.state.limits.dailyReads)),
      dailyWrites: Math.max(100, Math.round(nextLimits.dailyWrites ?? this.state.limits.dailyWrites)),
      dailyDeletes: Math.max(100, Math.round(nextLimits.dailyDeletes ?? this.state.limits.dailyDeletes)),
      dailyTrafficMB: Math.max(10, Math.round(nextLimits.dailyTrafficMB ?? this.state.limits.dailyTrafficMB)),
    };
    this.persistNow();
    this.notify();
  }

  getTodayRecord(): DailyUsageRecord {
    const key = getLocalDateKey();
    return this.state.days[key] || createEmptyDay(key);
  }

  getTodayCompactSummary() {
    const today = this.getTodayRecord();
    let topCollection = '';
    let topWeight = -1;

    for (const col of Object.values(today.byCollection || {})) {
      const weight = col.reads + col.writes + col.deletes;
      if (weight > topWeight) {
        topWeight = weight;
        topCollection = col.collection;
      }
    }

    const avgLatencyMs =
      today.latencySamples > 0 ? Math.round(today.totalLatencyMs / today.latencySamples) : 0;

    return {
      date: today.date,
      reads: Math.max(0, Math.round(today.reads)),
      writes: Math.max(0, Math.round(today.writes)),
      deletes: Math.max(0, Math.round(today.deletes)),
      queries: Math.max(0, Math.round(today.queries)),
      cacheHits: Math.max(0, Math.round(today.cacheHits)),
      docBytes: Math.max(0, Math.round(today.docBytesRead + today.docBytesWritten)),
      imageBytes: Math.max(0, Math.round(today.imageBytesRead + today.imageBytesWritten)),
      avgLatencyMs: Math.max(0, avgLatencyMs),
      topCollection: (topCollection || 'unknown').slice(0, 64),
      reportedAt: new Date().toISOString(),
    };
  }

  getDaysInRange(daysCount: 1 | 7 | 30): DailyUsageRecord[] {
    const result: DailyUsageRecord[] = [];
    const now = new Date();
    for (let i = daysCount - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
      const key = getLocalDateKey(d);
      result.push(this.state.days[key] || createEmptyDay(key));
    }
    return result;
  }

  getAggregatedRange(daysCount: 1 | 7 | 30) {
    const days = this.getDaysInRange(daysCount);
    const byCollection: Record<string, CollectionUsageStats> = {};
    let reads = 0;
    let writes = 0;
    let deletes = 0;
    let queries = 0;
    let cacheHits = 0;
    let docBytesRead = 0;
    let imageBytesRead = 0;
    let docBytesWritten = 0;
    let imageBytesWritten = 0;
    let totalLatencyMs = 0;
    let latencySamples = 0;

    for (const day of days) {
      reads += day.reads;
      writes += day.writes;
      deletes += day.deletes;
      queries += day.queries;
      cacheHits += day.cacheHits;
      docBytesRead += day.docBytesRead;
      imageBytesRead += day.imageBytesRead;
      docBytesWritten += day.docBytesWritten;
      imageBytesWritten += day.imageBytesWritten;
      totalLatencyMs += day.totalLatencyMs;
      latencySamples += day.latencySamples;

      for (const [colName, colStats] of Object.entries(day.byCollection || {})) {
        if (!byCollection[colName]) {
          byCollection[colName] = createEmptyCollectionStats(colName);
        }
        const target = byCollection[colName];
        target.reads += colStats.reads;
        target.writes += colStats.writes;
        target.deletes += colStats.deletes;
        target.queries += colStats.queries;
        target.cacheHits += colStats.cacheHits;
        target.docBytesRead += colStats.docBytesRead;
        target.imageBytesRead += colStats.imageBytesRead;
        target.docBytesWritten += colStats.docBytesWritten;
        target.imageBytesWritten += colStats.imageBytesWritten;
        target.totalLatencyMs += colStats.totalLatencyMs;
        target.latencySamples += colStats.latencySamples;
      }
    }

    const totalDocBytes = docBytesRead + docBytesWritten;
    const totalImageBytes = imageBytesRead + imageBytesWritten;
    const totalBytes = totalDocBytes + totalImageBytes;
    const totalRequests = queries + cacheHits;
    const cacheHitRate = totalRequests > 0 ? (cacheHits / totalRequests) * 100 : 0;
    const avgLatencyMs = latencySamples > 0 ? Math.round(totalLatencyMs / latencySamples) : 0;

    return {
      days,
      reads,
      writes,
      deletes,
      queries,
      cacheHits,
      cacheHitRate,
      docBytesRead,
      imageBytesRead,
      docBytesWritten,
      imageBytesWritten,
      totalDocBytes,
      totalImageBytes,
      totalBytes,
      avgLatencyMs,
      collections: Object.values(byCollection),
    };
  }

  getSessionEvents(): TelemetryEventEntry[] {
    return [...this.sessionEvents];
  }

  clearAll() {
    this.state = {
      version: 1,
      days: {},
      limits: { ...this.state.limits },
      updatedAt: Date.now(),
    };
    this.sessionEvents = [];
    this.persistNow();
    this.notify();
  }

  buildCsvExport(
    daysCount: 1 | 7 | 30,
    externalDevices?: {
      technicianName: string;
      date: string;
      queries: number;
      reads: number;
      writes: number;
      deletes: number;
      cacheHits: number;
      docBytes: number;
      imageBytes: number;
      avgLatencyMs: number;
    }[]
  ): string {
    const agg = this.getAggregatedRange(daysCount);
    const lines: string[] = [];
    lines.push('SECAO;DATA_OU_COLECAO;CONSULTAS_SERVIDOR;DOCS_LIDOS;ESCRITAS;EXCLUSOES;CACHE_HITS;TRAFEGO_DOCS_KB;TRAFEGO_IMAGENS_KB;TRAFEGO_TOTAL_KB;LATENCIA_MEDIA_MS');

    for (const day of agg.days) {
      const docKB = ((day.docBytesRead + day.docBytesWritten) / 1024).toFixed(2);
      const imgKB = ((day.imageBytesRead + day.imageBytesWritten) / 1024).toFixed(2);
      const totKB = ((day.docBytesRead + day.docBytesWritten + day.imageBytesRead + day.imageBytesWritten) / 1024).toFixed(2);
      const avgMs = day.latencySamples > 0 ? Math.round(day.totalLatencyMs / day.latencySamples) : 0;
      lines.push(
        `RESUMO_DIARIO;${day.date};${day.queries};${day.reads};${day.writes};${day.deletes};${day.cacheHits};${docKB};${imgKB};${totKB};${avgMs}`
      );
    }

    const sortedCols = [...agg.collections].sort((a, b) => (b.reads + b.writes) - (a.reads + a.writes));
    for (const col of sortedCols) {
      const docKB = ((col.docBytesRead + col.docBytesWritten) / 1024).toFixed(2);
      const imgKB = ((col.imageBytesRead + col.imageBytesWritten) / 1024).toFixed(2);
      const totKB = ((col.docBytesRead + col.docBytesWritten + col.imageBytesRead + col.imageBytesWritten) / 1024).toFixed(2);
      const avgMs = col.latencySamples > 0 ? Math.round(col.totalLatencyMs / col.latencySamples) : 0;
      const label = `${getCollectionDisplayName(col.collection)} (${col.collection})`;
      lines.push(
        `POR_COLECAO;"${label.replace(/"/g, '""')}";${col.queries};${col.reads};${col.writes};${col.deletes};${col.cacheHits};${docKB};${imgKB};${totKB};${avgMs}`
      );
    }

    if (Array.isArray(externalDevices) && externalDevices.length > 0) {
      for (const dev of externalDevices) {
        const docKB = (dev.docBytes / 1024).toFixed(2);
        const imgKB = (dev.imageBytes / 1024).toFixed(2);
        const totKB = ((dev.docBytes + dev.imageBytes) / 1024).toFixed(2);
        const label = `${dev.technicianName} (${dev.date})`;
        lines.push(
          `DISPOSITIVO_EXTERNO;"${label.replace(/"/g, '""')}";${dev.queries};${dev.reads};${dev.writes};${dev.deletes};${dev.cacheHits};${docKB};${imgKB};${totKB};${dev.avgLatencyMs}`
        );
      }
    }

    return '\uFEFF' + lines.join('\n');
  }
}

export const usageTelemetry = new UsageTelemetryStore();
