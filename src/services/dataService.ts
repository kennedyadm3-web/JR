import { 
  collection, 
  getDocs as firestoreGetDocs, 
  getDoc as firestoreGetDoc, 
  addDoc as firestoreAddDoc, 
  updateDoc as firestoreUpdateDoc, 
  deleteDoc as firestoreDeleteDoc, 
  deleteField,
  doc, 
  query, 
  where, 
  orderBy, 
  limit,
  startAfter,
  setDoc as firestoreSetDoc, 
  Timestamp, 
  serverTimestamp, 
  writeBatch as firestoreWriteBatch,
  getDocsFromCache,
  getDocsFromServer,
  getDocFromCache,
  getDocFromServer,
  getCountFromServer as firestoreGetCountFromServer,
  onSnapshot as firestoreOnSnapshot
} from 'firebase/firestore';
import {
  usageTelemetry,
  extractCollectionFromRef,
  estimatePayloadBytes,
  estimateSnapshotBytes,
  mapCacheKeyToCollection,
} from './usageTelemetry';

// Wrappers resilientes para funcionamento offline sem internet e proteção contra carregamento infinito
const fetchWithTimeout = <T>(promise: Promise<T>, ms: number = 25000, errorMsg = 'Timeout'): Promise<T> => {
  let timer: any;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${errorMsg} (${ms}ms)`)), ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => {
    if (timer) clearTimeout(timer);
  });
};

const isClientOffline = (): boolean => {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
};

const isRetryableFirestoreError = (error: any): boolean => {
  const msg = String(error?.message || error || '').toLowerCase();
  const code = String(error?.code || '').toLowerCase();
  if (code === 'permission-denied' || msg.includes('permission') || msg.includes('insufficient')) {
    return false;
  }
  if (code === 'resource-exhausted' || msg.includes('quota')) {
    return false;
  }
  return (
    msg.includes('timeout') ||
    msg.includes('unavailable') ||
    msg.includes('deadline') ||
    msg.includes('network') ||
    msg.includes('offline') ||
    code === 'unavailable' ||
    code === 'deadline-exceeded'
  );
};

const trackSnapshotRead = (
  refOrQuery: any,
  snapshot: any,
  operation: 'read_query' | 'read_doc',
  latencyMs: number,
  forcedCache = false
) => {
  try {
    const colName = extractCollectionFromRef(refOrQuery);
    const est = estimateSnapshotBytes(snapshot);
    const fromCache = forcedCache || Boolean(snapshot?.metadata?.fromCache);
    usageTelemetry.recordRead({
      collection: colName,
      operation,
      docsCount: est.docsCount,
      billedReads: fromCache ? 0 : Math.max(1, est.docsCount),
      docBytes: est.docBytes,
      imageBytes: est.imageBytes,
      latencyMs,
      fromCache,
    });
  } catch {}
};

const getDocs = async (q: any, timeoutMs: number = 25000, preferServer: boolean = false): Promise<any> => {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const getElapsed = () => Math.max(0, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt));

  const attemptFetch = async (ms: number) =>
    fetchWithTimeout(
      preferServer ? getDocsFromServer(q) : firestoreGetDocs(q),
      ms,
      'Firestore getDocs timeout'
    );

  try {
    if (isClientOffline()) {
      const snap = await getDocsFromCache(q);
      trackSnapshotRead(q, snap, 'read_query', getElapsed(), true);
      return snap;
    }
    const snap = await attemptFetch(timeoutMs);
    trackSnapshotRead(q, snap, 'read_query', getElapsed(), false);
    return snap;
  } catch (firstError) {
    // Tenta 1 reconexão automática para falhas transitórias / lentidão momentânea de rede
    if (!isClientOffline() && isRetryableFirestoreError(firstError)) {
      console.warn('[Firestore] Tentativa 1 falhou/expirou em getDocs. Tentando novamente...', firstError);
      try {
        await new Promise(resolve => setTimeout(resolve, 600));
        const retrySnap = await attemptFetch(Math.max(timeoutMs, 30000));
        trackSnapshotRead(q, retrySnap, 'read_query', getElapsed(), false);
        return retrySnap;
      } catch (retryError) {
        firstError = retryError;
      }
    }

    console.warn('[Offline Mode/Timeout] Falha ao obter dados do servidor. Verificando cache local...', firstError);
    try {
      const cacheSnap = await getDocsFromCache(q);
      // CRÍTICO: Só usa o cache local se realmente existirem documentos em cache OU se o dispositivo estiver offline.
      // Nunca devolve snapshot vazio silenciosamente quando o usuário está online e ocorreu erro/timeout de rede!
      if (!cacheSnap.empty || isClientOffline()) {
        trackSnapshotRead(q, cacheSnap, 'read_query', getElapsed(), true);
        return cacheSnap;
      }
      throw firstError;
    } catch (cacheErr) {
      if (cacheErr !== firstError) {
        console.error('[Offline Mode] Falha ao ler do cache local:', cacheErr);
      }
      throw firstError;
    }
  }
};

const getDoc = async (docRef: any, timeoutMs: number = 15000): Promise<any> => {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const getElapsed = () => Math.max(0, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt));

  try {
    if (isClientOffline()) {
      const snap = await getDocFromCache(docRef);
      trackSnapshotRead(docRef, snap, 'read_doc', getElapsed(), true);
      return snap;
    }
    const snap = await fetchWithTimeout(firestoreGetDoc(docRef), timeoutMs, 'Firestore getDoc timeout');
    trackSnapshotRead(docRef, snap, 'read_doc', getElapsed(), false);
    return snap;
  } catch (error) {
    console.warn('[Offline Mode/Timeout] Falha ao obter documento do servidor. Verificando cache local...', error);
    try {
      const cacheSnap = await getDocFromCache(docRef);
      if (cacheSnap.exists() || isClientOffline()) {
        trackSnapshotRead(docRef, cacheSnap, 'read_doc', getElapsed(), true);
        return cacheSnap;
      }
      throw error;
    } catch (cacheErr) {
      if (cacheErr !== error) {
        console.error('[Offline Mode] Falha crítica ao ler documento do cache local:', cacheErr);
      }
      throw error;
    }
  }
};

const addDoc = async (ref: any, data: any) => {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const res = await firestoreAddDoc(ref, data);
  try {
    const latencyMs = Math.max(0, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt));
    const est = estimatePayloadBytes(data);
    usageTelemetry.recordWrite({
      collection: extractCollectionFromRef(ref),
      operation: 'write_add',
      docsCount: 1,
      docBytes: est.docBytes,
      imageBytes: est.imageBytes,
      latencyMs,
    });
  } catch {}
  return res;
};

const setDoc = async (ref: any, data: any, options?: any) => {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const res = options !== undefined ? await firestoreSetDoc(ref, data, options) : await firestoreSetDoc(ref, data);
  try {
    const latencyMs = Math.max(0, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt));
    const est = estimatePayloadBytes(data);
    usageTelemetry.recordWrite({
      collection: extractCollectionFromRef(ref),
      operation: 'write_set',
      docsCount: 1,
      docBytes: est.docBytes,
      imageBytes: est.imageBytes,
      latencyMs,
    });
  } catch {}
  return res;
};

const updateDoc = async (ref: any, ...args: any[]) => {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const res = await (firestoreUpdateDoc as any)(ref, ...args);
  try {
    const latencyMs = Math.max(0, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt));
    const est = estimatePayloadBytes(args.length === 1 ? args[0] : args);
    usageTelemetry.recordWrite({
      collection: extractCollectionFromRef(ref),
      operation: 'write_update',
      docsCount: 1,
      docBytes: est.docBytes,
      imageBytes: est.imageBytes,
      latencyMs,
    });
  } catch {}
  return res;
};

const deleteDoc = async (ref: any) => {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const res = await firestoreDeleteDoc(ref);
  try {
    const latencyMs = Math.max(0, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt));
    usageTelemetry.recordDelete({
      collection: extractCollectionFromRef(ref),
      docsCount: 1,
      latencyMs,
    });
  } catch {}
  return res;
};

const writeBatch = (database: any) => {
  const batch = firestoreWriteBatch(database);
  const ops: { type: 'write' | 'delete'; collection: string; docBytes: number; imageBytes: number }[] = [];

  const wrapped: any = {
    set(ref: any, data: any, options?: any) {
      try {
        const est = estimatePayloadBytes(data);
        ops.push({ type: 'write', collection: extractCollectionFromRef(ref), docBytes: est.docBytes, imageBytes: est.imageBytes });
      } catch {}
      return options !== undefined ? batch.set(ref, data, options) : batch.set(ref, data);
    },
    update(ref: any, ...args: any[]) {
      try {
        const est = estimatePayloadBytes(args.length === 1 ? args[0] : args);
        ops.push({ type: 'write', collection: extractCollectionFromRef(ref), docBytes: est.docBytes, imageBytes: est.imageBytes });
      } catch {}
      return (batch.update as any)(ref, ...args);
    },
    delete(ref: any) {
      try {
        ops.push({ type: 'delete', collection: extractCollectionFromRef(ref), docBytes: 0, imageBytes: 0 });
      } catch {}
      return batch.delete(ref);
    },
    async commit() {
      const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const res = await batch.commit();
      try {
        const latencyMs = Math.max(0, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt));
        const grouped: Record<string, { writes: number; deletes: number; docBytes: number; imageBytes: number }> = {};
        for (const op of ops) {
          if (!grouped[op.collection]) {
            grouped[op.collection] = { writes: 0, deletes: 0, docBytes: 0, imageBytes: 0 };
          }
          if (op.type === 'write') {
            grouped[op.collection].writes += 1;
            grouped[op.collection].docBytes += op.docBytes;
            grouped[op.collection].imageBytes += op.imageBytes;
          } else {
            grouped[op.collection].deletes += 1;
          }
        }
        for (const [col, stats] of Object.entries(grouped)) {
          if (stats.writes > 0) {
            usageTelemetry.recordWrite({
              collection: col,
              operation: 'write_batch',
              docsCount: stats.writes,
              docBytes: stats.docBytes,
              imageBytes: stats.imageBytes,
              latencyMs,
            });
          }
          if (stats.deletes > 0) {
            usageTelemetry.recordDelete({
              collection: col,
              docsCount: stats.deletes,
              latencyMs,
            });
          }
        }
      } catch {}
      return res;
    },
  };
  return wrapped;
};

const getCountFromServer = async (q: any) => {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const res = await firestoreGetCountFromServer(q);
  try {
    const latencyMs = Math.max(0, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt));
    const countVal = Number(res?.data?.()?.count || 0);
    // Regra oficial do Firestore para agregação count(): 1 leitura a cada 1.000 índices lidos (mínimo 1)
    const billedReads = Math.max(1, Math.ceil(countVal / 1000));
    usageTelemetry.recordRead({
      collection: extractCollectionFromRef(q),
      operation: 'read_count',
      docsCount: countVal,
      billedReads,
      docBytes: 64,
      imageBytes: 0,
      latencyMs,
      fromCache: false,
      detail: `Contagem agregada (${countVal} docs)`,
    });
  } catch {}
  return res;
};

const onSnapshot: typeof firestoreOnSnapshot = ((refOrQuery: any, ...args: any[]) => {
  const colName = extractCollectionFromRef(refOrQuery);
  let hasReceivedServerSnapshot = false;

  const wrapNext = (nextFn: (snap: any) => void) => (snapshot: any) => {
    try {
      const fromCache = Boolean(snapshot?.metadata?.fromCache);
      if (Array.isArray(snapshot?.docs)) {
        if (fromCache) {
          usageTelemetry.recordRead({
            collection: colName,
            operation: 'listener',
            docsCount: snapshot.docs.length,
            billedReads: 0,
            docBytes: 0,
            imageBytes: 0,
            fromCache: true,
            detail: 'Listener (cache local)',
          });
        } else if (!hasReceivedServerSnapshot) {
          hasReceivedServerSnapshot = true;
          const est = estimateSnapshotBytes(snapshot);
          usageTelemetry.recordRead({
            collection: colName,
            operation: 'listener',
            docsCount: est.docsCount,
            billedReads: Math.max(1, est.docsCount),
            docBytes: est.docBytes,
            imageBytes: est.imageBytes,
            fromCache: false,
            detail: 'Listener (carga inicial)',
          });
        } else {
          const changes = typeof snapshot.docChanges === 'function' ? snapshot.docChanges() : [];
          const activeChanges = changes.filter((c: any) => c.type !== 'removed');
          if (activeChanges.length > 0) {
            let docBytes = 0;
            let imageBytes = 0;
            for (const ch of activeChanges) {
              const est = estimatePayloadBytes(ch.doc?.data ? ch.doc.data() : {});
              docBytes += est.docBytes + 48;
              imageBytes += est.imageBytes;
            }
            usageTelemetry.recordRead({
              collection: colName,
              operation: 'listener',
              docsCount: activeChanges.length,
              billedReads: activeChanges.length,
              docBytes,
              imageBytes,
              fromCache: false,
              detail: 'Listener (atualização em tempo real)',
            });
          }
        }
      } else if (typeof snapshot?.exists === 'function') {
        const est = estimateSnapshotBytes(snapshot);
        usageTelemetry.recordRead({
          collection: colName,
          operation: 'listener',
          docsCount: est.docsCount,
          billedReads: fromCache ? 0 : 1,
          docBytes: est.docBytes,
          imageBytes: est.imageBytes,
          fromCache,
          detail: 'Listener de documento',
        });
      }
    } catch {}
    nextFn(snapshot);
  };

  if (typeof args[0] === 'function') {
    args[0] = wrapNext(args[0]);
  } else if (args[0] && typeof args[0] === 'object' && typeof args[1] === 'function') {
    args[1] = wrapNext(args[1]);
  } else if (args[0] && typeof args[0] === 'object' && typeof args[0].next === 'function') {
    args[0] = { ...args[0], next: wrapNext(args[0].next) };
  }

  return (firestoreOnSnapshot as any)(refOrQuery, ...args);
}) as any;
import { db, auth } from '../lib/firebase';
import { handleFirestoreError } from '../lib/firestore-utils';
import { Client, Address, MaintenanceRecord, MaintenanceStatus, OperationType, Technician, ServiceCall, ServiceCallStatus, ServiceCallPriority, PublicCallsShareBoard, PublicServiceCallItem, RouteConfiguration, RouteType, Adjustment, UserProfile, NotificationItem, Task, TaskStatus, TaskPriority, MuralPost, Inspection, TravelCard, ContractPerformance, Equipment, DeviceSettings, UserRole, JettingControl, RouteMonthlyPlanning, ServiceOrder, ServiceOrderItem, ServiceOrderSettings, ServiceCompanyConfig, ServiceCatalogItem, ClientPriceOverride, RouteExpense, RouteExpenseStatus, TechnicalReport, TechnicalReportPhoto, isOSRecord } from '../types';
import { historyService } from './historyService';
import { format } from 'date-fns';
import { sortOrdersByCreationDateDesc, getCanonicalRouteName, normalizeRouteKey } from '../lib/utils';

const COLLECTIONS = {
  CLIENTS: 'clients',
  ADDRESSES: 'addresses',
  RECORDS: 'maintenanceRecords',
  TECHNICIANS: 'technicians',
  HISTORY: 'editHistory',
  SERVICE_CALLS: 'serviceCalls',
  PUBLIC_CALLS_SHARES: 'publicCallsShares',
  ROUTE_CONFIGS: 'routeConfigurations',
  ADJUSTMENTS: 'adjustments',
  USERS: 'users',
  NOTIFICATIONS: 'notifications',
  TASKS: 'tasks',
  MURAL_POSTS: 'muralPosts',
  INSPECTIONS: 'inspections',
  TRAVEL_CARDS: 'travelCards',
  CONTRACT_PERFORMANCE: 'contractsPerformance',
  EQUIPMENTS: 'equipments',
  JETTING_CONTROL: 'jettingControl',
  ROUTE_PLANNINGS: 'routePlannings',
  SERVICE_ORDERS: 'serviceOrders',
  SERVICE_CATALOG: 'serviceCatalog',
  ROUTE_EXPENSES: 'routeExpenses',
  TECHNICIAN_CONNECTIONS: 'technicianConnections',
  TECHNICAL_REPORTS: 'technicalReports'
};

const generateSecureShareToken = (length: number = 36): string => {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = new Uint8Array(length);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let token = '';
  for (let i = 0; i < length; i++) {
    token += alphabet[bytes[i] % alphabet.length];
  }
  return token;
};

const toIsoTimestamp = (raw: any): string => {
  if (!raw) return '';
  try {
    let d: Date | null = null;
    if (typeof raw?.toDate === 'function') d = raw.toDate();
    else if (typeof raw?.seconds === 'number') d = new Date(raw.seconds * 1000);
    else if (typeof raw?._seconds === 'number') d = new Date(raw._seconds * 1000);
    else if (raw instanceof Date) d = raw;
    else if (typeof raw === 'number' || typeof raw === 'string') {
      const parsed = new Date(raw);
      if (!Number.isNaN(parsed.getTime())) d = parsed;
    }
    if (!d || Number.isNaN(d.getTime())) return '';
    return d.toISOString();
  } catch {
    return '';
  }
};

const truncateSafe = (val: unknown, maxLen: number): string => {
  const str = String(val ?? '').trim();
  if (str.length <= maxLen) return str;
  return str.slice(0, Math.max(0, maxLen - 1)).trimEnd() + '…';
};

const buildPublicCallsShareDocument = (
  calls: ServiceCall[],
  addresses: Address[],
  clients: Client[],
  routeConfigs: RouteConfiguration[],
  options: { enabled: boolean; title?: string; updatedByName?: string }
) => {
  const addressMap = new Map(addresses.map(a => [a.id, a]));
  const clientMap = new Map(clients.map(c => [c.id, c]));

  const resolveRouteInfo = (address?: Address) => {
    if (!address?.route) {
      return { routeName: 'Sem Rota', routeNumber: 'Sem Rota' };
    }
    const normalized = normalizeRouteKey(address.route);
    const matchedConfig = routeConfigs.find(
      rc =>
        rc.id === address.route ||
        rc.routeName === address.route ||
        normalizeRouteKey(rc.routeName || rc.id) === normalized
    );
    const canonicalRoute = (getCanonicalRouteName(address.route, routeConfigs) || address.route).trim() || 'Sem Rota';
    let routeNumber = matchedConfig?.routeNumber?.trim() || '';
    if (!routeNumber) {
      const match = canonicalRoute.match(/^(\d+)\s*[-–]/) || canonicalRoute.match(/^ROTA\s*(\d+)/i);
      routeNumber = match?.[1] || canonicalRoute;
    }
    return {
      routeName: truncateSafe(canonicalRoute, 140),
      routeNumber: truncateSafe(routeNumber, 48)
    };
  };

  let openCount = 0;
  let inProgressCount = 0;
  let resolvedCount = 0;
  let cancelledCount = 0;
  let highPriorityCount = 0;
  let workshopCount = 0;

  const normalizedCalls = [...calls].sort((a, b) => {
    const isActive = (st?: string) => st === ServiceCallStatus.OPEN || st === ServiceCallStatus.IN_PROGRESS;
    const activeDiff = Number(isActive(b.status)) - Number(isActive(a.status));
    if (calls.length > 500 && activeDiff !== 0) return activeDiff;
    const tA = Date.parse(toIsoTimestamp(a.createdAt)) || 0;
    const tB = Date.parse(toIsoTimestamp(b.createdAt)) || 0;
    return tB - tA;
  });

  for (const c of normalizedCalls) {
    if (c.status === ServiceCallStatus.RESOLVED) resolvedCount++;
    else if (c.status === ServiceCallStatus.IN_PROGRESS) inProgressCount++;
    else if (c.status === ServiceCallStatus.CANCELLED) cancelledCount++;
    else openCount++;

    const isOpenOrActive = c.status !== ServiceCallStatus.RESOLVED && c.status !== ServiceCallStatus.CANCELLED;
    if (isOpenOrActive && c.priority === ServiceCallPriority.HIGH) highPriorityCount++;
    if (isOpenOrActive && c.isWorkshop) workshopCount++;
  }

  const items: PublicServiceCallItem[] = normalizedCalls.slice(0, 500).map(call => {
    const addr = addressMap.get(call.addressId);
    const clientName = truncateSafe(call.clientName || clientMap.get(call.clientId)?.name || 'Cliente não informado', 140);
    const fallbackAddr = addr
      ? [
          addr.street,
          addr.number ? `Nº ${addr.number}` : '',
          addr.complement || '',
          addr.neighborhood || '',
          addr.city || ''
        ]
          .filter(Boolean)
          .join(' - ')
      : '';
    const addressLabel = truncateSafe(call.addressLabel || fallbackAddr || 'Endereço não informado', 220);
    const { routeName, routeNumber } = resolveRouteInfo(addr);
    const comments = Array.isArray(call.comments) ? call.comments : [];
    const recentUpdates = comments.slice(-5).map(cm => ({
      authorName: truncateSafe(cm.authorName || 'Equipe', 80),
      content: truncateSafe(cm.content || '', 400),
      createdAtIso: toIsoTimestamp(cm.createdAt)
    })).filter(u => Boolean(u.content));

    const item: PublicServiceCallItem = {
      id: truncateSafe(call.id, 128),
      clientName,
      addressLabel,
      routeName,
      routeNumber,
      description: truncateSafe(call.description || '', 1200),
      status: call.status || ServiceCallStatus.OPEN,
      priority: call.priority || ServiceCallPriority.MEDIUM,
      createdAtIso: toIsoTimestamp(call.createdAt),
      commentsCount: comments.length
    };
    if (call.isWorkshop) item.isWorkshop = true;
    if (call.linkedOsNumber) item.linkedOsNumber = truncateSafe(call.linkedOsNumber, 48);
    if (call.forecastDate) item.forecastDate = truncateSafe(call.forecastDate, 32);
    const resolvedIso = toIsoTimestamp(call.resolvedAt);
    if (resolvedIso) item.resolvedAtIso = resolvedIso;
    if (call.resolutionNotes?.trim()) item.resolutionNotes = truncateSafe(call.resolutionNotes, 1200);
    if (recentUpdates.length > 0) item.recentUpdates = recentUpdates;
    return item;
  });

  const payload: Record<string, any> = {
    enabled: Boolean(options.enabled),
    title: truncateSafe(options.title || 'Painel de Chamados - Le Frio', 160),
    updatedAt: serverTimestamp(),
    updatedAtIso: new Date().toISOString(),
    totalCalls: calls.length,
    openCount,
    inProgressCount,
    resolvedCount,
    cancelledCount,
    highPriorityCount,
    workshopCount,
    items
  };

  if (options.updatedByName?.trim()) {
    payload.updatedByName = truncateSafe(options.updatedByName, 120);
  }

  return payload;
};

const clean = (obj: any): any => {
  if (obj === null || obj === undefined) {
    return undefined;
  }
  
  if (Array.isArray(obj)) {
    return obj.map(item => clean(item)).filter(item => item !== undefined);
  }
  
  if (typeof obj === 'object') {
    const proto = Object.getPrototypeOf(obj);
    if (proto !== null && proto !== Object.prototype) {
      return obj;
    }
    
    const result: any = {};
    Object.keys(obj).forEach(key => {
      const val = clean(obj[key]);
      if (val !== undefined) {
        result[key] = val;
      }
    });
    return result;
  }
  
  return obj;
};

export const deduplicateRecordsList = (records: MaintenanceRecord[]): { deduplicated: MaintenanceRecord[]; duplicateIds: string[] } => {
  const map = new Map<string, MaintenanceRecord>();
  const duplicateIds: string[] = [];

  for (const r of records) {
    if (!r) continue;
    // Registros gerados para O.S. não pertencem ao cronograma de preventivas; não inclui no mapa
    if (isOSRecord(r)) {
      continue;
    }
    const normR = normalizeMaintenanceRecordStatus(r);
    const isTemp = normR.isTemporaryRoute;
    const key = isTemp
      ? `temp_${normR.month || ''}_${(normR.temporaryRouteName || '').trim()}_${(normR.temporaryStreet || normR.temporaryClient || normR.id).trim()}`
      : `${normR.month || ''}_${normR.addressId}`;

    const canonicalId = (!isTemp && normR.month && normR.addressId) ? `${normR.month}_${normR.addressId}` : null;
    const isCanonical = canonicalId && normR.id === canonicalId;

    if (!map.has(key)) {
      const initial: MaintenanceRecord = { ...normR };
      // REGRA MANDATÓRIA: Cada endereço possui estritamente UMA ÚNICA data prevista
      if (initial.plannedDate) {
        initial.plannedDates = undefined;
        initial.returnDate = undefined;
      }
      map.set(key, initial);
    } else {
      const existing = map.get(key)!;
      const existingIsCanonical = canonicalId && existing.id === canonicalId;

      // If document IDs differ, mark non-canonical as duplicate
      if (normR.id && normR.id !== existing.id) {
        if (isCanonical && !existingIsCanonical) {
          duplicateIds.push(existing.id);
        } else {
          duplicateIds.push(normR.id);
        }
      }

      // Se o novo registro for o canônico (salvo pelo cronograma oficial), seus dados de agendamento têm prioridade
      if (isCanonical && !existingIsCanonical) {
        existing.id = canonicalId;
        if (normR.plannedDate) existing.plannedDate = normR.plannedDate;
        if (normR.technician1) existing.technician1 = normR.technician1;
        if (normR.technician2) existing.technician2 = normR.technician2;
        if (normR.scheduledWeek) existing.scheduledWeek = normR.scheduledWeek;
      }

      // REGRA CRÍTICA DE HOMOLOGAÇÃO:
      // O erro de desvio do fluxo de aprovação ocorreu somente a partir de ontem (28/09/2026).
      // Atendimentos com data anterior a 28/09/2026 já foram aprovados pelo administrativo!
      const normExisting = normalizeMaintenanceRecordStatus(existing);
      const isRApproved = Boolean(normR.adminApproved || normR.approvedAt || normR.approvedBy);
      const isExistingApproved = Boolean(normExisting.adminApproved || normExisting.approvedAt || normExisting.approvedBy);
      
      const rDate = normR.completionDate || normR.clientSignatureDate || normR.executionDate || normR.plannedDate || '';
      const rDateStr = typeof rDate === 'string' ? rDate.slice(0, 10) : '';
      const isRecentR = !rDateStr || rDateStr >= '2026-09-28';

      const existingDate = normExisting.completionDate || normExisting.clientSignatureDate || normExisting.executionDate || normExisting.plannedDate || '';
      const existingDateStr = typeof existingDate === 'string' ? existingDate.slice(0, 10) : '';
      const isRecentExisting = !existingDateStr || existingDateStr >= '2026-09-28';

      // REGRA INVIOLÁVEL: É impossível ter uma folha de atendimento finalizada pelo técnico sem assinatura.
      // O sistema só aceita finalizar o atendimento se tiver preenchido nome do cliente, matrícula e assinatura.
      const hasSigR = Boolean(normR.clientSignature && typeof normR.clientSignature === 'string' && normR.clientSignature.trim().length > 10);
      const hasNameR = Boolean(normR.clientSigneeName && typeof normR.clientSigneeName === 'string' && normR.clientSigneeName.trim().length >= 3);
      const hasRegR = Boolean(normR.clientSigneeRegistration && typeof normR.clientSigneeRegistration === 'string' && normR.clientSigneeRegistration.trim().length >= 3);
      const isFieldFinalizedR = hasSigR && hasNameR && hasRegR;

      const hasSigEx = Boolean(normExisting.clientSignature && typeof normExisting.clientSignature === 'string' && normExisting.clientSignature.trim().length > 10);
      const hasNameEx = Boolean(normExisting.clientSigneeName && typeof normExisting.clientSigneeName === 'string' && normExisting.clientSigneeName.trim().length >= 3);
      const hasRegEx = Boolean(normExisting.clientSigneeRegistration && typeof normExisting.clientSigneeRegistration === 'string' && normExisting.clientSigneeRegistration.trim().length >= 3);
      const isFieldFinalizedEx = hasSigEx && hasNameEx && hasRegEx;

      // Se algum dos registros foi devolvido para rascunho pelo administrativo (status === PENDING), ele DEVE permanecer PENDING
      const isReturnedDraft = (normR.status === MaintenanceStatus.PENDING || normExisting.status === MaintenanceStatus.PENDING) && !isRApproved && !isExistingApproved;

      const rAwaitingApproval = normR.status === MaintenanceStatus.PRE_COMPLETED && isFieldFinalizedR && !isRApproved && isRecentR;
      const existingAwaitingApproval = normExisting.status === MaintenanceStatus.PRE_COMPLETED && isFieldFinalizedEx && !isExistingApproved && isRecentExisting;

      if (isReturnedDraft) {
        existing.status = MaintenanceStatus.PENDING;
        existing.routeStatus = MaintenanceStatus.PENDING;
      } else if (rAwaitingApproval || existingAwaitingApproval) {
        existing.status = MaintenanceStatus.PRE_COMPLETED;
        existing.routeStatus = MaintenanceStatus.PRE_COMPLETED;
      } else {
        // Status priority: COMPLETED > PRE_COMPLETED > PARTIAL > PENDING
        const statusWeight: Record<string, number> = {
          [MaintenanceStatus.COMPLETED]: 4,
          [MaintenanceStatus.PRE_COMPLETED]: 3,
          [MaintenanceStatus.PARTIAL]: 2,
          [MaintenanceStatus.PENDING]: 1,
        };
        if ((statusWeight[normR.status] || 0) > (statusWeight[existing.status] || 0)) {
          existing.status = normR.status;
        }
      }

      if (normR.adminApproved) existing.adminApproved = normR.adminApproved;
      if (normR.approvedAt) existing.approvedAt = normR.approvedAt;
      if (normR.approvedBy) existing.approvedBy = normR.approvedBy;
      if (normR.isPriority !== undefined && (existing.isPriority === undefined || isCanonical)) {
        existing.isPriority = normR.isPriority;
      }
      if (normR.prioritySyncedAt && (!existing.prioritySyncedAt || isCanonical)) {
        existing.prioritySyncedAt = normR.prioritySyncedAt;
      }

      // Technicians: prefer filled value or canonical value
      if (normR.technician1) {
        if (!existing.technician1 || isCanonical) existing.technician1 = normR.technician1;
      }
      if (normR.technician2) {
        if (!existing.technician2 || isCanonical) existing.technician2 = normR.technician2;
      }

      // Execution details
      if (normR.executionDate && !existing.executionDate) existing.executionDate = normR.executionDate;
      if (normR.executedQuantity && !existing.executedQuantity) existing.executedQuantity = normR.executedQuantity;
      if (normR.checklist && (!existing.checklist || existing.checklist.length === 0)) existing.checklist = normR.checklist;
      if (normR.clientSignature && !existing.clientSignature) {
        existing.clientSignature = normR.clientSignature;
        existing.clientSignatureDate = normR.clientSignatureDate;
        existing.clientSigneeName = normR.clientSigneeName;
        existing.clientSigneeRegistration = normR.clientSigneeRegistration;
        if (normR.clientSigneeRole) existing.clientSigneeRole = normR.clientSigneeRole;
        if (normR.clientSigneeContact) existing.clientSigneeContact = normR.clientSigneeContact;
      } else {
        if (normR.clientSigneeRole && !existing.clientSigneeRole) existing.clientSigneeRole = normR.clientSigneeRole;
        if (normR.clientSigneeContact && !existing.clientSigneeContact) existing.clientSigneeContact = normR.clientSigneeContact;
      }
      if (normR.techSignature && !existing.techSignature) existing.techSignature = normR.techSignature;

      // REGRA MANDATÓRIA: Endereços NÃO podem ter múltiplas datas agendadas.
      // A data mais recente definida sobrescreve qualquer data anterior.
      if (normR.plannedDate && (isCanonical || !existing.plannedDate || normR.plannedDate !== existing.plannedDate)) {
        existing.plannedDate = normR.plannedDate;
      }
      existing.plannedDates = undefined;
      existing.returnDate = undefined;

      // Preserve enriched relations (address, client) if present
      if ((normR as any).address && !(existing as any).address) {
        (existing as any).address = (normR as any).address;
      }
      if ((normR as any).client && !(existing as any).client) {
        (existing as any).client = (normR as any).client;
      }

      // Notes
      if (normR.notes && normR.notes !== existing.notes && !existing.notes?.includes(normR.notes)) {
        existing.notes = existing.notes ? `${existing.notes} | ${normR.notes}` : normR.notes;
      }
      if (normR.routeNotes && normR.routeNotes !== existing.routeNotes && !existing.routeNotes?.includes(normR.routeNotes)) {
        existing.routeNotes = existing.routeNotes ? `${existing.routeNotes} | ${normR.routeNotes}` : normR.routeNotes;
      }
    }
  }

  // REGRA MANDATÓRIA: Endereços têm estritamente UMA ÚNICA data prevista ativa
  // Se um endereço possui registros múltiplos em meses diferentes, garante que apenas o mais recente/agendado mantém plannedDate
  const byAddressId = new Map<string, MaintenanceRecord[]>();
  for (const item of map.values()) {
    if (!item.addressId || item.isTemporaryRoute) continue;
    if (!byAddressId.has(item.addressId)) byAddressId.set(item.addressId, []);
    byAddressId.get(item.addressId)!.push(item);
  }

  for (const [_, list] of byAddressId.entries()) {
    if (list.length <= 1) continue;
    const withPlannedDate = list.filter(it => Boolean(it.plannedDate));
    if (withPlannedDate.length > 1) {
      withPlannedDate.sort((a, b) => {
        const score = (rec: any) => {
          let pts = 0;
          const nowMonthStr = new Date().toISOString().slice(0, 7);
          const recMonth = rec.month || (rec.plannedDate ? String(rec.plannedDate).slice(0, 7) : '');
          if (recMonth >= nowMonthStr) pts += 100; // Prioriza o mês atual ou futuro sobre meses anteriores
          if (rec.status === MaintenanceStatus.PENDING) pts += 60; // Pauta ativa agendada
          if (rec.status === MaintenanceStatus.PRE_COMPLETED) pts += 50;
          if (rec.executionDate) pts += 40;
          if (rec.checklist && Array.isArray(rec.checklist) && rec.checklist.some((it: any) => it?.checked)) pts += 30;
          if (rec.status === MaintenanceStatus.COMPLETED) pts += 20;
          if (rec.technician1) pts += 10;
          return pts;
        };
        const sDiff = score(b) - score(a);
        if (sDiff !== 0) return sDiff;
        const mb = b.month || '';
        const ma = a.month || '';
        const mDiff = mb.localeCompare(ma);
        if (mDiff !== 0) return mDiff;
        const da = a.plannedDate || '';
        const db = b.plannedDate || '';
        return db.localeCompare(da);
      });
      // REGRA MANDATÓRIA: Registros ativos pendentes/parciais preservam sua data agendada para não sumir do roteiro do técnico
      for (const loser of withPlannedDate.slice(1)) {
        if (loser.status !== MaintenanceStatus.PENDING && loser.status !== MaintenanceStatus.PARTIAL && (loser as any).status !== 'in_progress') {
          loser.plannedDate = undefined;
          loser.plannedDates = undefined;
          loser.returnDate = undefined;
        }
      }
    }
  }

  return { deduplicated: Array.from(map.values()), duplicateIds };
};

// Cache avançado multinível (Memória + SessionStorage) para cortar consumo de leituras do Firestore
interface CacheEntry {
  data: any;
  timestamp: number;
}

const memoryCache: Record<string, CacheEntry> = {};
const inFlightRequests: Record<string, Promise<any>> = {};

// TTLs customizados por tipo de coleção para manter a operação em custo mínimo (em milissegundos)
const TTL_CONFIG: Record<string, number> = {
  // Cadastros e configurações estáticas: 25 minutos
  clients: 25 * 60 * 1000,
  technicians: 25 * 60 * 1000,
  route_configs: 25 * 60 * 1000,
  serviceCatalog: 25 * 60 * 1000,
  service_catalog: 25 * 60 * 1000,
  service_order_settings: 25 * 60 * 1000,
  addresses: 15 * 60 * 1000,
  travelCards: 15 * 60 * 1000,
  
  // Equipamentos por endereço: 15 minutos
  equipments_address: 15 * 60 * 1000,
  equipments_all: 20 * 60 * 1000,
  
  // Histórico de manutenções homologadas: 10 minutos
  records_approved: 10 * 60 * 1000,
  records_pre_completed: 15 * 1000,
  
  // Registros agendados e por data: 2 minutos (alta fidelidade para técnicos em campo)
  records_plannedDate: 2 * 60 * 1000,
  records_month: 2 * 60 * 1000,

  // Ordens de Serviço: 3 minutos (invalidado imediatamente em criações/edições/cancelamentos)
  service_orders: 3 * 60 * 1000,
  
  // Padrão geral: 60 segundos (em vez de 10s anteriores)
  default: 60 * 1000
};

const getCachedData = async (key: string, fetchFn: () => Promise<any>, customTtl?: number): Promise<any> => {
  const now = Date.now();
  
  let ttl = customTtl;
  if (!ttl) {
    ttl = TTL_CONFIG.default;
    for (const [prefix, configTtl] of Object.entries(TTL_CONFIG)) {
      if (key.startsWith(prefix)) {
        ttl = configTtl;
        break;
      }
    }
  }

  // 1. Checa memória RAM primeiro
  const cached = memoryCache[key];
  if (cached && (now - cached.timestamp < ttl)) {
    usageTelemetry.recordCacheHit(
      mapCacheKeyToCollection(key),
      Array.isArray(cached.data) ? cached.data.length : 1,
      `RAM (${key})`
    );
    return cached.data;
  }

  // 2. Se for coleção de dados estáticos, checa sessionStorage (sobrevive a F5 e navegação entre abas sem consultar Firestore)
  const isStatic = key.startsWith('clients') || 
                   key.startsWith('technicians') || 
                   key.startsWith('route_configs') || 
                   key.startsWith('addresses') || 
                   key.startsWith('serviceCatalog') || 
                   key.startsWith('service_catalog') || 
                   key.startsWith('service_order_settings');

  if (isStatic && typeof window !== 'undefined' && window.sessionStorage) {
    try {
      const stored = window.sessionStorage.getItem(`lefrio_cache_${key}`);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (parsed && parsed.timestamp && (now - parsed.timestamp < ttl)) {
          memoryCache[key] = parsed;
          usageTelemetry.recordCacheHit(
            mapCacheKeyToCollection(key),
            Array.isArray(parsed.data) ? parsed.data.length : 1,
            `SessionStorage (${key})`
          );
          return parsed.data;
        }
      }
    } catch {}
  }

  // 3. Deduplicação de requisições simultâneas (evita sobrecarga de banda e timeouts por chamadas duplicadas)
  if (inFlightRequests[key]) {
    return inFlightRequests[key];
  }

  // 4. Busca fresca
  const requestPromise = (async () => {
    try {
      const freshData = await fetchFn();
      const entry = { data: freshData, timestamp: Date.now() };
      memoryCache[key] = entry;

      // Persiste no sessionStorage para dados estáticos
      if (isStatic && typeof window !== 'undefined' && window.sessionStorage) {
        try {
          window.sessionStorage.setItem(`lefrio_cache_${key}`, JSON.stringify(entry));
        } catch {}
      }

      return freshData;
    } finally {
      delete inFlightRequests[key];
    }
  })();

  inFlightRequests[key] = requestPromise;
  return requestPromise;
};

const clearCache = (prefix?: string) => {
  if (prefix) {
    Object.keys(memoryCache).forEach(key => {
      if (key.startsWith(prefix)) {
        delete memoryCache[key];
      }
    });

    if (typeof window !== 'undefined' && window.sessionStorage) {
      try {
        for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
          const k = window.sessionStorage.key(i);
          if (k && k.startsWith(`lefrio_cache_${prefix}`)) {
            window.sessionStorage.removeItem(k);
          }
        }
      } catch {}
    }

    if (prefix.startsWith('equipments')) {
      fetch('/api/equipments/cache-clear', { method: 'POST' }).catch(() => {});
    }
  } else {
    Object.keys(memoryCache).forEach(key => {
      delete memoryCache[key];
    });

    if (typeof window !== 'undefined' && window.sessionStorage) {
      try {
        for (let i = window.sessionStorage.length - 1; i >= 0; i--) {
          const k = window.sessionStorage.key(i);
          if (k && k.startsWith('lefrio_cache_')) {
            window.sessionStorage.removeItem(k);
          }
        }
      } catch {}
    }

    fetch('/api/equipments/cache-clear', { method: 'POST' }).catch(() => {});
  }
};

export function isStaffName(name: string | undefined | null): boolean {
  if (!name) return true;
  const cleanName = String(name).trim().toUpperCase();
  if (!cleanName) return true;

  const staffTerms = [
    'ADMIN', 'ADMINISTRADOR', 'ADMINISTRATIVO', 'ESCRITORIO', 'ESCRITÓRIO',
    'SISTEMA', 'LEFRIO', 'ALCLIMA', 'KENNEDY', 'KENNEDY2026', 'SUPPORT', 'SUPORTE',
    'GABRIELA', 'ATENDIMENTO', 'GESTOR'
  ];

  return staffTerms.some(term => cleanName === term || cleanName.startsWith(term));
}

// Função auxiliar para garantir a regra absoluta de negócios da Le Frio:
// Somente o sistema administrativo tem autonomia para finalizar uma O.S.
// O técnico ao finalizar o atendimento no aplicativo envia a O.S. com status 'aberta' para o ADM.
// Caso alguma O.S. chegue ou tenha sido gravada como 'finalizada' sem a aprovação administrativa (adminFinalized === true),
// ela deve ser imediatamente tratada com status 'aberta' (Em aberto), preservando techFinalized: true.
function normalizeServiceOrderStatus(order: ServiceOrder): ServiceOrder {
  if (!order) return order;
  const normalized: ServiceOrder = { ...order };

  // Normaliza status de forma defensiva (suporta variações legadas / maiúsculas / espaços / ausência de status)
  const rawStatus = String(normalized.status || '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\s-]+/g, '_');

  if (!rawStatus || rawStatus === 'aberta' || rawStatus === 'aberto' || rawStatus === 'em_aberto') {
    normalized.status = 'aberta';
  } else if (rawStatus === 'em_andamento' || rawStatus === 'andamento') {
    normalized.status = 'em_andamento';
  } else if (rawStatus === 'pre_finalizada' || rawStatus === 'prefinalizada') {
    normalized.status = 'pre_finalizada';
  } else if (rawStatus === 'finalizada' || rawStatus === 'finalizado' || rawStatus === 'concluida' || rawStatus === 'concluido') {
    normalized.status = 'finalizada';
  } else if (rawStatus === 'cancelada' || rawStatus === 'cancelado') {
    normalized.status = 'cancelada';
  } else {
    normalized.status = 'aberta';
  }

  if (!normalized.adminFinalized && normalized.status === 'finalizada') {
    normalized.status = 'aberta';
    normalized.techFinalized = true;
  }

  // Garante integridade de arrays e valores numéricos para evitar crashes (tela branca) ao renderizar O.S. legadas ou do app mobile
  const safeServices = Array.isArray(normalized.services)
    ? normalized.services.map((s: any) => ({
        ...s,
        quantity: Number(s?.quantity) || 0,
        unitValue: Number(s?.unitValue) || 0,
        discountPercent: Number(s?.discountPercent) || 0,
        totalValue: Number(s?.totalValue) || 0
      }))
    : [];
  const safeProducts = Array.isArray(normalized.products)
    ? normalized.products.map((p: any) => ({
        ...p,
        quantity: Number(p?.quantity) || 0,
        unitValue: Number(p?.unitValue) || 0,
        discountPercent: Number(p?.discountPercent) || 0,
        totalValue: Number(p?.totalValue) || 0
      }))
    : [];
  normalized.services = safeServices;
  normalized.products = safeProducts;

  const parsedTotal = typeof normalized.totalValue === 'number'
    ? normalized.totalValue
    : Number(String(normalized.totalValue ?? '').replace(',', '.'));
  if (Number.isFinite(parsedTotal)) {
    normalized.totalValue = parsedTotal;
  } else {
    const computedServices = safeServices.reduce((sum, item) => sum + (Number(item.totalValue) || 0), 0);
    const computedProducts = safeProducts.reduce((sum, item) => sum + (Number(item.totalValue) || 0), 0);
    normalized.totalValue = Number((computedServices + computedProducts).toFixed(2)) || 0;
  }

  // Garantia de integridade do técnico titular (technicianId):
  // NUNCA atribui technicianId para administradores, escritórios ou usuários não-técnicos
  if (!normalized.technicianId) {
    if (normalized.openedBy && !isStaffName(normalized.openedBy)) {
      normalized.technicianId = normalized.openedBy;
    } else if (normalized.authenticatedTeam) {
      const match = String(normalized.authenticatedTeam).match(/Técnico:\s*([^/]+)/i);
      if (match && match[1] && !isStaffName(match[1])) {
        normalized.technicianId = match[1].trim();
      }
    }
  }

  return normalized;
}

// REGRA ABSOLUTA DE NEGÓCIOS DA LE FRIO (PREVENTIVAS):
// É IMPOSSÍVEL ter uma folha de atendimento finalizada pelo técnico sem assinatura.
// O sistema só aceita finalizar o atendimento se tiver preenchido: nome do cliente, matrícula e assinatura digital.
// Caso contrário, o atendimento NÃO foi finalizado e continua como PENDING na rota do técnico.
export function normalizeMaintenanceRecordStatus(record: MaintenanceRecord): MaintenanceRecord {
  if (!record) return record;
  const hasSignature = Boolean(record.clientSignature && typeof record.clientSignature === 'string' && record.clientSignature.trim().length > 10);
  const hasSignee = Boolean(record.clientSigneeName && typeof record.clientSigneeName === 'string' && record.clientSigneeName.trim().length >= 3);
  const hasRegistration = Boolean(record.clientSigneeRegistration && typeof record.clientSigneeRegistration === 'string' && record.clientSigneeRegistration.trim().length >= 3);

  // REGRA ABSOLUTA DE NEGÓCIOS DA LE FRIO (PREVENTIVAS):
  // NENHUM atendimento preventivo pode ser finalizado ou enviado com status PRE_COMPLETED ou COMPLETED se houver qualquer máquina em branco/desmarcada.
  // Todas as máquinas ativas precisam estar 100% marcadas (checked: true), justificadas (skipped: true com motivo >= 3 caracteres) ou com solicitação de remoção (requestedRemoval: true).
  const checklist = Array.isArray(record.checklist) ? record.checklist : [];
  const hasUnprocessedMachines = checklist.length === 0 || checklist.some(item => {
    if (!item) return true;
    if (item.requestedRemoval) return false; // Isento
    if (item.checked) return false; // Atendido e marcado
    if (item.skipped && item.justification && item.justification.trim().length >= 3) return false; // Justificado
    return true; // Máquina em branco / desmarcada!
  });

  const isFieldFinalized = hasSignature && hasSignee && hasRegistration && !hasUnprocessedMachines;

  const isFormallyApproved = Boolean(record.adminApproved || record.approvedAt || record.approvedBy);

  // Se um registro está com status PRE_COMPLETED mas NÃO foi homologado pelo ADM e NÃO atende os requisitos completos,
  // permanece ou retorna para PENDING!
  if (!isFormallyApproved && record.status === MaintenanceStatus.PRE_COMPLETED && !isFieldFinalized) {
    return {
      ...record,
      status: MaintenanceStatus.PENDING,
      routeStatus: MaintenanceStatus.PENDING,
      completionDate: undefined
    };
  }

  const recordDate = record.completionDate || record.clientSignatureDate || record.executionDate || record.plannedDate || '';
  const dateStr = typeof recordDate === 'string' ? recordDate.slice(0, 10) : '';
  const isRecentOrFuture = !dateStr || dateStr >= '2026-09-28';

  if (isFieldFinalized && !isFormallyApproved && record.status === MaintenanceStatus.COMPLETED && isRecentOrFuture) {
    return {
      ...record,
      status: MaintenanceStatus.PRE_COMPLETED,
      routeStatus: MaintenanceStatus.PRE_COMPLETED
    };
  }
  return record;
}

export function normalizeAddressText(str: string): string {
  return (str || '')
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "") // remove acentos
    .replace(/[^\w\s]/gi, " ") // remove pontuação
    .replace(/\s+/g, " ")
    .trim();
}

export const dataService = {
  // Route Configurations
  async getRouteConfigs(): Promise<RouteConfiguration[]> {
    return getCachedData('route_configs', async () => {
      try {
        const snapshot = await getDocs(collection(db, COLLECTIONS.ROUTE_CONFIGS));
        return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as RouteConfiguration));
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.ROUTE_CONFIGS);
        return [];
      }
    });
  },

  async upsertRouteConfig(config: RouteConfiguration) {
    try {
      const { id, ...data } = config;
      await setDoc(doc(db, COLLECTIONS.ROUTE_CONFIGS, id), clean({
        createdAt: (data as any).createdAt || serverTimestamp(),
        ...data,
        updatedAt: serverTimestamp()
      }), { merge: true });
      await historyService.log(id, 'RouteConfiguration', 'Upsert', data);
      clearCache('route_configs');
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, COLLECTIONS.ROUTE_CONFIGS);
    }
  },

  async syncRouteTechnicians(month: string, routeName: string, tech1?: string, tech2?: string) {
    try {
      // 1. Get all addresses for this route
      const addresses = await dataService.getAddresses();
      const routeAddressIds = addresses.filter(a => a.route === routeName).map(a => a.id);
      
      if (routeAddressIds.length === 0) return;

      // 2. Get records for this month and route
      const records = await dataService.getRecords(month);
      const recordsToUpdate = records.filter(r => routeAddressIds.includes(r.addressId));

      // 3. Update them
      const promises = recordsToUpdate.map(r => 
        dataService.upsertRecord({
          ...r,
          technician1: tech1 || r.technician1,
          technician2: tech2 || r.technician2
        })
      );
      await Promise.all(promises);
    } catch (e) {
      console.error('Error syncing route technicians:', e);
    }
  },

  async deleteRouteConfig(id: string) {
    try {
      await deleteDoc(doc(db, COLLECTIONS.ROUTE_CONFIGS, id));
      await historyService.log(id, 'RouteConfiguration', 'Delete', { message: 'Configuração de rota removida' });
      clearCache('route_configs');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `${COLLECTIONS.ROUTE_CONFIGS}/${id}`);
    }
  },

  async checkRouteNumberExists(routeNumber: string, excludeRouteId?: string): Promise<{ exists: boolean; existingRouteName?: string }> {
    try {
      const cleanInput = routeNumber.trim().toUpperCase().replace(/^ROTA\s*/i, '');
      if (!cleanInput) return { exists: false };

      const [configs, addresses] = await Promise.all([
        dataService.getRouteConfigs(),
        dataService.getAddresses()
      ]);

      const allKnownRoutes = new Map<string, RouteConfiguration | undefined>();
      configs.forEach(c => allKnownRoutes.set(c.id, c));
      addresses.forEach(a => {
        if (a.route && !allKnownRoutes.has(a.route)) {
          allKnownRoutes.set(a.route, undefined);
        }
      });

      for (const [routeName, config] of allKnownRoutes.entries()) {
        if (excludeRouteId && (routeName === excludeRouteId || config?.id === excludeRouteId)) {
          continue;
        }

        let existingNum = '';
        if (config?.routeNumber && config.routeNumber.trim()) {
          existingNum = config.routeNumber.trim().toUpperCase().replace(/^ROTA\s*/i, '');
        } else if (routeName.includes('-')) {
          existingNum = routeName.split('-')[0].trim().toUpperCase().replace(/^ROTA\s*/i, '');
        } else {
          const match = routeName.match(/^(?:ROTA\s*)?([0-9A-Za-z]+)/i);
          existingNum = match ? match[1].trim().toUpperCase() : routeName.trim().toUpperCase();
        }

        if (!existingNum) continue;

        const isExactMatch = existingNum === cleanInput;
        const isNumericMatch = !isNaN(Number(existingNum)) && !isNaN(Number(cleanInput)) && Number(existingNum) === Number(cleanInput);

        if (isExactMatch || isNumericMatch) {
          return { exists: true, existingRouteName: routeName };
        }
      }

      return { exists: false };
    } catch (e) {
      console.error('Erro ao verificar unicidade do número da rota:', e);
      return { exists: false };
    }
  },

  async getRoutePlannings(month: string): Promise<RouteMonthlyPlanning[]> {
    return getCachedData(`route_plannings_${month}`, async () => {
      try {
        const q = query(
          collection(db, COLLECTIONS.ROUTE_PLANNINGS),
          where('month', '==', month)
        );
        const snapshot = await getDocs(q);
        return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as RouteMonthlyPlanning));
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.ROUTE_PLANNINGS);
        return [];
      }
    });
  },

  async upsertRoutePlanning(planning: Partial<RouteMonthlyPlanning> & { month: string, routeName: string }) {
    try {
      const safeRouteName = planning.routeName ? planning.routeName.replace(/\//g, '_slash_') : 'default';
      const docId = `${planning.month}_${safeRouteName}`;
      const docRef = doc(db, COLLECTIONS.ROUTE_PLANNINGS, docId);
      await setDoc(docRef, clean({
        createdAt: (planning as any).createdAt || serverTimestamp(),
        ...planning,
        updatedAt: serverTimestamp()
      }), { merge: true });
      await historyService.log(docId, 'RouteMonthlyPlanning', 'Upsert', planning);
      clearCache('route_plannings_');
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, COLLECTIONS.ROUTE_PLANNINGS);
    }
  },

  async deleteRoutePlanning(month: string, routeName: string) {
    try {
      const safeRouteName = routeName ? routeName.replace(/\//g, '_slash_') : 'default';
      const docId = `${month}_${safeRouteName}`;
      const docRef = doc(db, COLLECTIONS.ROUTE_PLANNINGS, docId);
      await deleteDoc(docRef);
      await historyService.log(docId, 'RouteMonthlyPlanning', 'Delete', { month, routeName });
      clearCache('route_plannings_');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `${COLLECTIONS.ROUTE_PLANNINGS}/${month}_${routeName}`);
    }
  },

  async deleteRoute(routeName: string) {
    try {
      const batch = writeBatch(db);

      // 1. Unassign from all addresses
      const addresses = await dataService.getAddresses();
      const addressesToUpdate = addresses.filter(a => a.route === routeName);
      
      addressesToUpdate.forEach(addr => {
        batch.update(doc(db, COLLECTIONS.ADDRESSES, addr.id), { route: '' });
      });

      // 2. Unassign or delete temporary records associated with this route name
      // Registros manuais temporários são excluídos; endereços reais apenas têm assignedRoute desatribuído para voltarem à rota original!
      const processedRecordIds = new Set<string>();

      const recordsQuery = query(
        collection(db, COLLECTIONS.RECORDS),
        where('temporaryRouteName', '==', routeName)
      );
      const recordsSnap = await getDocs(recordsQuery);
      recordsSnap.docs.forEach(docSnap => {
        processedRecordIds.add(docSnap.id);
        const data = docSnap.data();
        const isDummyTemp = !data.addressId || String(data.addressId).startsWith('TEMP_ADDR_');
        if (isDummyTemp) {
          batch.delete(docSnap.ref);
        } else {
          batch.update(docSnap.ref, {
            assignedRoute: null,
            temporaryRouteName: null,
            isTemporaryRoute: false,
            originalRoute: null
          });
        }
      });

      const assignedQuery = query(
        collection(db, COLLECTIONS.RECORDS),
        where('assignedRoute', '==', routeName)
      );
      const assignedSnap = await getDocs(assignedQuery);
      assignedSnap.docs.forEach(docSnap => {
        if (!processedRecordIds.has(docSnap.id)) {
          const data = docSnap.data();
          const isDummyTemp = !data.addressId || String(data.addressId).startsWith('TEMP_ADDR_');
          if (isDummyTemp) {
            batch.delete(docSnap.ref);
          } else {
            batch.update(docSnap.ref, {
              assignedRoute: null,
              temporaryRouteName: null,
              isTemporaryRoute: false,
              originalRoute: null
            });
          }
        }
      });

      // 3. Delete Route Configuration
      batch.delete(doc(db, COLLECTIONS.ROUTE_CONFIGS, routeName));
      
      // 4. Delete Route Plannings
      const planningsQuery = query(
        collection(db, COLLECTIONS.ROUTE_PLANNINGS),
        where('routeName', '==', routeName)
      );
      const planningsSnap = await getDocs(planningsQuery);
      planningsSnap.docs.forEach(docSnap => {
        batch.delete(docSnap.ref);
      });

      await batch.commit();
      await historyService.log(routeName, 'Route', 'Delete', { message: `Rota ${routeName} removida por completo`, count: addressesToUpdate.length });
      
      clearCache('route_configs');
      clearCache('addresses_');
      clearCache('records_');
    } catch (e) {
      console.error('Error deleting route:', e);
      throw e;
    }
  },

  async renameRoute(oldName: string, newName: string, newRouteNameStr?: string) {
    try {
      const batch = writeBatch(db);

      // 1. Update all addresses
      const addresses = await dataService.getAddresses();
      const addressesToUpdate = addresses.filter(a => a.route === oldName);
      
      addressesToUpdate.forEach(addr => {
        batch.update(doc(db, COLLECTIONS.ADDRESSES, addr.id), { route: newName });
      });

      // 2. Move Route Configuration (Delete old, set new)
      const configs = await dataService.getRouteConfigs();
      const oldConfig = configs.find(c => c.id === oldName);
      
      if (oldConfig) {
        batch.delete(doc(db, COLLECTIONS.ROUTE_CONFIGS, oldName));
        batch.set(doc(db, COLLECTIONS.ROUTE_CONFIGS, newName), clean({
          ...oldConfig,
          id: newName,
          routeNumber: newName,
          routeName: newRouteNameStr || newName,
          updatedAt: serverTimestamp()
        }));
      }

      // 3. Update Route Plannings
      const planningsQuery = query(
        collection(db, COLLECTIONS.ROUTE_PLANNINGS),
        where('routeName', '==', oldName)
      );
      const planningsSnap = await getDocs(planningsQuery);
      planningsSnap.docs.forEach(docSnap => {
        const data = docSnap.data();
        batch.delete(docSnap.ref);
        const newDocId = `${data.month}_${newName}`;
        batch.set(doc(db, COLLECTIONS.ROUTE_PLANNINGS, newDocId), clean({
          ...data,
          id: newDocId,
          routeName: newName,
          updatedAt: serverTimestamp()
        }));
      });

      // 4. Update Records
      const recordsQuery = query(
        collection(db, COLLECTIONS.RECORDS),
        where('assignedRoute', '==', oldName)
      );
      const recordsSnap = await getDocs(recordsQuery);
      recordsSnap.docs.forEach(docSnap => {
        batch.update(docSnap.ref, { assignedRoute: newName });
      });
      
      const tempRecordsQuery = query(
        collection(db, COLLECTIONS.RECORDS),
        where('temporaryRouteName', '==', oldName)
      );
      const tempRecordsSnap = await getDocs(tempRecordsQuery);
      tempRecordsSnap.docs.forEach(docSnap => {
        batch.update(docSnap.ref, { temporaryRouteName: newName });
      });

      await batch.commit();
      await historyService.log(oldName, 'Route', 'Rename', { from: oldName, to: newName, count: addressesToUpdate.length });
      
      clearCache('route_configs');
      clearCache('addresses_');
      clearCache('records_');
    } catch (e) {
      console.error('Error renaming route:', e);
      throw e;
    }
  },

  // Clients
  async performClientsCleanup() {
    try {
      const q = query(collection(db, COLLECTIONS.CLIENTS), where('status', '==', 'inactive'));
      const snapshot = await getDocs(q);
      const now = Date.now();
      const fortyEightHoursInMillis = 48 * 60 * 60 * 1000;
      
      const deletePromises = snapshot.docs.map(async (docSnap) => {
        const data = docSnap.data();
        let deletedAtMillis = 0;
        if (data.deletedAt) {
          if (data.deletedAt.toMillis) {
            deletedAtMillis = data.deletedAt.toMillis();
          } else if (data.deletedAt.seconds) {
            deletedAtMillis = data.deletedAt.seconds * 1000;
          } else if (typeof data.deletedAt === 'string') {
            deletedAtMillis = new Date(data.deletedAt).getTime();
          } else if (data.deletedAt instanceof Date) {
            deletedAtMillis = data.deletedAt.getTime();
          }
        }
        
        if (deletedAtMillis && (now - deletedAtMillis > fortyEightHoursInMillis)) {
          // Permanently delete the client
          await deleteDoc(doc(db, COLLECTIONS.CLIENTS, docSnap.id));
          // Log permanent deletion
          await historyService.log(docSnap.id, 'Client', 'DeletePermanentAuto', { message: 'Cliente excluído permanentemente após 48 horas de inatividade automática' });
          
          // Also let's delete addresses associated with this client to keep DB clean!
          const addrQuery = query(collection(db, COLLECTIONS.ADDRESSES), where('clientId', '==', docSnap.id));
          const addrSnap = await getDocs(addrQuery);
          const addrDeletePromises = addrSnap.docs.map(addrDoc => deleteDoc(doc(db, COLLECTIONS.ADDRESSES, addrDoc.id)));
          await Promise.all(addrDeletePromises);
        }
      });
      await Promise.all(deletePromises);
    } catch (e) {
      console.error('Error performing inactive clients cleanup:', e);
    }
  },

  async getClients(clientId?: string): Promise<Client[]> {
    const cacheKey = clientId ? `client_${clientId}` : 'clients_all';
    return getCachedData(cacheKey, async () => {
      try {
        // Executa a limpeza de forma assíncrona (não-bloqueante)
        dataService.performClientsCleanup().catch(err => console.error('Erro de limpeza:', err));

        if (clientId) {
          const docRef = doc(db, COLLECTIONS.CLIENTS, clientId);
          const docSnap = await getDoc(docRef);
          if (docSnap.exists()) {
            const client = { id: docSnap.id, ...docSnap.data() } as Client;
            if (client.status === 'inactive') {
              return [];
            }
            return [client];
          }
          return [];
        }
        const q = query(collection(db, COLLECTIONS.CLIENTS));
        const snapshot = await getDocs(q);
        const items = snapshot.docs
          .map(doc => ({ id: doc.id, ...doc.data() } as Client))
          .filter(c => c.status !== 'inactive');

        return items.sort((a, b) => {
          const timeA = a.createdAt?.seconds || 0;
          const timeB = b.createdAt?.seconds || 0;
          return timeB - timeA;
        });
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.CLIENTS);
        return [];
      }
    });
  },

  async getInactiveClients(): Promise<Client[]> {
    return getCachedData('clients_inactive', async () => {
      try {
        const q = query(collection(db, COLLECTIONS.CLIENTS), where('status', '==', 'inactive'));
        const snapshot = await getDocs(q);
        const items = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Client));
        return items.sort((a, b) => {
          const timeA = a.deletedAt?.seconds || 0;
          const timeB = b.deletedAt?.seconds || 0;
          return timeB - timeA;
        });
      } catch (e) {
        console.error('Error fetching inactive clients:', e);
        return [];
      }
    });
  },

  async restoreClient(id: string) {
    try {
      await updateDoc(doc(db, COLLECTIONS.CLIENTS, id), {
        status: 'active',
        deletedAt: null
      });
      await historyService.log(id, 'Client', 'Restore', { message: 'Cliente recuperado da lixeira antes do prazo de 48 horas' });
      clearCache('client_');
      clearCache('clients_all');
      clearCache('clients_inactive');
      clearCache('addresses_');
    } catch (e) {
      console.error('Error restoring client:', e);
      throw e;
    }
  },

  async addClient(client: Omit<Client, 'id'>) {
    try {
      const docRef = await addDoc(collection(db, COLLECTIONS.CLIENTS), {
        ...clean(client),
        status: 'active',
        createdAt: serverTimestamp()
      });
      await historyService.log(docRef.id, 'Client', 'Create', client);
      clearCache('client_');
      clearCache('clients_all');
      clearCache('clients_inactive');
      clearCache('addresses_');
      return docRef;
    } catch (e) {
      handleFirestoreError(e, OperationType.CREATE, COLLECTIONS.CLIENTS);
    }
  },

  async updateClient(id: string, data: Partial<Client>) {
    try {
      await updateDoc(doc(db, COLLECTIONS.CLIENTS, id), clean(data));
      await historyService.log(id, 'Client', 'Update', data);
      clearCache('client_');
      clearCache('clients_all');
      clearCache('clients_inactive');
      clearCache('addresses_');
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.CLIENTS}/${id}`);
    }
  },

  async startContractCycleFromNow(clientId: string, updates: Partial<Client>, targetMonth?: string) {
    try {
      // 1. Atualizar o cliente no Firestore
      await dataService.updateClient(clientId, updates);

      // 2. Se houver mês especificado (ou cycleMonth configurado), atualiza os registros do cronograma desse cliente
      const monthToSync = targetMonth || updates.cycleMonth;
      if (monthToSync) {
        const addresses = await dataService.getAddresses(clientId, true);
        const addressIds = new Set(addresses.map(a => a.id));
        const records = await dataService.getRecords(monthToSync);
        const matchingRecords = records.filter(r => addressIds.has(r.addressId));

        if (matchingRecords.length > 0) {
          const batch = writeBatch(db);
          matchingRecords.forEach(rec => {
            const recRef = doc(db, COLLECTIONS.RECORDS, rec.id);
            const recUpdates: any = {};
            if (updates.contractCycle !== undefined) {
              recUpdates.cycle = updates.contractCycle;
            }
            if (updates.billingMonth !== undefined) {
              recUpdates.billingMonth = updates.billingMonth;
            }
            batch.update(recRef, clean(recUpdates));
          });
          await batch.commit();
          clearCache(`records_${monthToSync}`);
        }
      }
    } catch (e) {
      console.error('Error in startContractCycleFromNow:', e);
      throw e;
    }
  },

  async deleteClient(id: string) {
    try {
      await updateDoc(doc(db, COLLECTIONS.CLIENTS, id), {
        status: 'inactive',
        deletedAt: serverTimestamp()
      });
      await historyService.log(id, 'Client', 'DeleteLogical', { message: 'Cliente movido para a lixeira por 48 horas' });
      clearCache('client_');
      clearCache('clients_all');
      clearCache('clients_inactive');
      clearCache('addresses_');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `${COLLECTIONS.CLIENTS}/${id}`);
    }
  },

  // Addresses
  async getAddresses(clientId?: string, includeInactive: boolean = false): Promise<Address[]> {
    const cacheKey = clientId 
      ? `addresses_client_${clientId}_${includeInactive ? 'all' : 'active'}` 
      : `addresses_all_${includeInactive ? 'all' : 'active'}`;
    return getCachedData(cacheKey, async () => {
      try {
        let q;
        if (clientId) {
          q = query(collection(db, COLLECTIONS.ADDRESSES), where('clientId', '==', clientId));
        } else {
          q = collection(db, COLLECTIONS.ADDRESSES);
        }
        const snapshot = await getDocs(q);
        const items = snapshot.docs.map(doc => ({ id: doc.id, ...(doc.data() as any) } as Address));
        
        // Garante que todos os endereços cadastrados sejam retornados,
        // filtrando apenas se o próprio endereço foi explicitamente desativado (quando includeInactive for false)
        const filtered = items.filter(a => {
          if (!includeInactive) {
            if (a.status === 'inactive' || a.active === false || a.isInactive === true) {
              return false;
            }
          }
          return true;
        });

        return filtered.sort((a, b) => {
          const timeA = a.createdAt?.seconds || 0;
          const timeB = b.createdAt?.seconds || 0;
          return timeB - timeA;
        });
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.ADDRESSES);
        return [];
      }
    });
  },

  async getAllAddresses(clientId?: string): Promise<Address[]> {
    return dataService.getAddresses(clientId, true);
  },

  async getAddressById(id: string): Promise<Address | null> {
    try {
      const docRef = doc(db, COLLECTIONS.ADDRESSES, id);
      const snap = await getDoc(docRef);
      if (snap.exists()) {
        return { id: snap.id, ...(snap.data() as any) } as Address;
      }
      return null;
    } catch (e) {
      console.error('Erro ao buscar endereço por ID:', e);
      return null;
    }
  },

  async toggleAddressStatus(id: string, active: boolean, reason?: string, deactivatedBy?: string) {
    try {
      const now = new Date().toISOString();
      const updates = active ? {
        status: 'active',
        active: true,
        isInactive: false,
        reactivatedAt: now,
        deactivatedAt: null,
        deactivatedReason: null
      } : {
        status: 'inactive',
        active: false,
        isInactive: true,
        deactivatedAt: now,
        deactivatedReason: reason || 'Endereço desabilitado no sistema',
        deactivatedBy: deactivatedBy || 'Administrador'
      };

      await updateDoc(doc(db, COLLECTIONS.ADDRESSES, id), clean(updates));
      await historyService.log(id, 'Address', active ? 'Reactivate' : 'Deactivate', updates);
      clearCache('addresses_');
      return true;
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.ADDRESSES}/${id}`);
      return false;
    }
  },

  async deactivateAddress(id: string, reason?: string, deactivatedBy?: string) {
    return dataService.toggleAddressStatus(id, false, reason, deactivatedBy);
  },

  async reactivateAddress(id: string) {
    return dataService.toggleAddressStatus(id, true);
  },

  async addAddress(address: Omit<Address, 'id'>) {
    try {
      // VALIDAÇÃO ESTRITA CONTRA DUPLICATAS:
      // Verifica se já existe um endereço idêntico ou equivalente para o mesmo cliente
      const existingAddresses = await dataService.getAddresses();
      const normStreet = normalizeAddressText(address.street || '');
      const normNumber = normalizeAddressText(address.number || '');

      const duplicate = existingAddresses.find(a => {
        if (a.clientId !== address.clientId) return false;
        if (a.status === 'inactive' || a.active === false || a.isInactive === true) return false;
        const existingNormStreet = normalizeAddressText(a.street || '');
        const existingNormNumber = normalizeAddressText(a.number || '');
        return existingNormStreet === normStreet && existingNormNumber === normNumber;
      });

      if (duplicate) {
        throw new Error(`Este endereço já está cadastrado para este cliente: "${duplicate.street}". Para evitar duplicidades no cronograma, não é permitido cadastrar o mesmo endereço duas vezes.`);
      }

      const docRef = await addDoc(collection(db, COLLECTIONS.ADDRESSES), {
        ...clean(address),
        status: address.status || 'active',
        active: address.active !== false,
        isInactive: false,
        createdAt: serverTimestamp()
      });
      await historyService.log(docRef.id, 'Address', 'Create', address);
      
      clearCache('addresses_');

      // Auto-create record for current month
      const currentMonth = format(new Date(), 'yyyy-MM');
      const routeConfigs = await dataService.getRouteConfigs();
      const config = routeConfigs.find(c => c.id === address.route && (c.type === RouteType.FIXED || c.type === RouteType.TEMPORARY));

      await dataService.upsertRecord({
        month: currentMonth,
        addressId: docRef.id,
        status: MaintenanceStatus.PENDING,
        scheduledWeek: 1, // Default to first week
        technician1: config?.technician1 || '',
        technician2: config?.technician2 || '',
        notes: ''
      } as MaintenanceRecord);

      return docRef;
    } catch (e) {
      handleFirestoreError(e, OperationType.CREATE, COLLECTIONS.ADDRESSES);
    }
  },

  async updateAddress(id: string, data: Partial<Address>) {
    try {
      if (data.street || data.clientId) {
        const existingAddresses = await dataService.getAddresses();
        const currentAddr = existingAddresses.find(a => a.id === id);
        const targetClientId = data.clientId || currentAddr?.clientId;
        const normStreet = normalizeAddressText(data.street || currentAddr?.street || '');
        const normNumber = normalizeAddressText(data.number !== undefined ? data.number : (currentAddr?.number || ''));

        const duplicate = existingAddresses.find(a => {
          if (a.id === id) return false;
          if (a.clientId !== targetClientId) return false;
          if (a.status === 'inactive' || a.active === false || a.isInactive === true) return false;
          const existingNormStreet = normalizeAddressText(a.street || '');
          const existingNormNumber = normalizeAddressText(a.number || '');
          return existingNormStreet === normStreet && existingNormNumber === normNumber;
        });

        if (duplicate) {
          throw new Error(`Já existe outro endereço cadastrado para este cliente com esta descrição/rua: "${duplicate.street}". Operação cancelada para evitar duplicidades no cronograma.`);
        }
      }

      await updateDoc(doc(db, COLLECTIONS.ADDRESSES, id), clean(data));
      await historyService.log(id, 'Address', 'Update', data);
      clearCache('addresses_');
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.ADDRESSES}/${id}`);
    }
  },

  async deleteAddress(id: string) {
    try {
      await deleteDoc(doc(db, COLLECTIONS.ADDRESSES, id));
      await historyService.log(id, 'Address', 'Delete', { message: 'Endereço removido' });
      clearCache('addresses_');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `${COLLECTIONS.ADDRESSES}/${id}`);
    }
  },

  async deduplicateAndMergeAddresses(): Promise<any> {
    try {
      const res = await fetch('/api/maintenance/deduplicate-and-merge-addresses?dryRun=false', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await res.json();
      clearCache('addresses_');
      clearCache('records_');
      clearCache('equipments_');
      return data;
    } catch (e) {
      console.error('Erro ao chamar deduplicação de endereços:', e);
      throw e;
    }
  },

  deduplicateRecordsList(records: MaintenanceRecord[]): { deduplicated: MaintenanceRecord[]; duplicateIds: string[] } {
    return deduplicateRecordsList(records);
  },

  // Maintenance Records
  async getRecordsByYear(year: string): Promise<MaintenanceRecord[]> {
    try {
      const q = query(
        collection(db, COLLECTIONS.RECORDS), 
        where('month', '>=', `${year}-01`),
        where('month', '<=', `${year}-12`)
      );
      const snapshot = await getDocs(q);
      const rawList = snapshot.docs.map(doc => {
        const data = doc.data() as any;
        if (Array.isArray(data.checklist)) {
          data.checklist = data.checklist.map((item: any) => ({
            ...item,
            photos: [] // Higieniza fotos para não sobrecarregar memória na visão anual
          }));
        }
        return { id: doc.id, ...data } as MaintenanceRecord;
      });
      const { deduplicated, duplicateIds } = deduplicateRecordsList(rawList);
      if (duplicateIds.length > 0) {
        dataService.cleanupDuplicateRecordsAsync(duplicateIds);
      }
      return deduplicated;
    } catch (e) {
      console.error('Error fetching records by year:', e);
      return [];
    }
  },

  // Consulta leve sob demanda para a visão Macro Trimestral:
  // Busca registros apenas dos endereços de uma rota específica (chunks de 30 no 'in') e filtra pelos meses desejados
  async getRecordsForAddressesInMonths(
    addressIds: string[],
    months: string[],
    options?: { forceRefresh?: boolean }
  ): Promise<MaintenanceRecord[]> {
    const uniqueAddressIds = Array.from(
      new Set(addressIds.map(id => String(id || '').trim()).filter(Boolean))
    ).sort();
    const uniqueMonths = Array.from(
      new Set(months.map(m => String(m || '').trim()).filter(Boolean))
    ).sort();

    if (uniqueAddressIds.length === 0 || uniqueMonths.length === 0) {
      return [];
    }

    const monthsSet = new Set(uniqueMonths);
    const forceRefresh = options?.forceRefresh ?? false;
    const cacheKey = `records_macro_${uniqueMonths.join('_')}_${uniqueAddressIds.length}_${uniqueAddressIds[0]}_${uniqueAddressIds[uniqueAddressIds.length - 1]}`;
    if (forceRefresh) {
      clearCache(cacheKey);
    }

    return getCachedData(
      cacheKey,
      async () => {
        try {
          const chunks: string[][] = [];
          for (let i = 0; i < uniqueAddressIds.length; i += 30) {
            chunks.push(uniqueAddressIds.slice(i, i + 30));
          }

          const settled = await Promise.allSettled(
            chunks.map(chunk =>
              getDocs(
                query(collection(db, COLLECTIONS.RECORDS), where('addressId', 'in', chunk)),
                25000,
                forceRefresh
              )
            )
          );

          const rawList: MaintenanceRecord[] = [];
          for (const res of settled) {
            if (res.status !== 'fulfilled' || !res.value?.docs) continue;
            for (const docSnap of res.value.docs) {
              const data = docSnap.data() as any;
              if (!data || !monthsSet.has(data.month)) continue;
              const rec = {
                id: docSnap.id,
                ...data,
                checklist: Array.isArray(data.checklist)
                  ? data.checklist.map((item: any) => ({ ...item, photos: [] }))
                  : undefined
              } as MaintenanceRecord;
              if (!isOSRecord(rec)) {
                rawList.push(rec);
              }
            }
          }

          const { deduplicated } = deduplicateRecordsList(rawList);
          return deduplicated;
        } catch (e) {
          handleFirestoreError(e, OperationType.LIST, COLLECTIONS.RECORDS);
          return [];
        }
      },
      2 * 60 * 1000
    );
  },

  async getRecords(month: string, options?: { lightweight?: boolean; forceServer?: boolean }): Promise<MaintenanceRecord[]> {
    const isLight = options?.lightweight ?? false;
    const forceServer = options?.forceServer ?? false;
    const cacheKey = isLight ? `records_light_${month}` : `records_${month}`;
    if (forceServer) {
      clearCache(cacheKey);
    }
    return getCachedData(cacheKey, async () => {
      try {
        const q = query(collection(db, COLLECTIONS.RECORDS), where('month', '==', month));
        const snapshot = await getDocs(q, 25000, forceServer);
        const rawList = snapshot.docs.map(doc => {
          const data = doc.data() as any;
          if (isLight && Array.isArray(data.checklist)) {
            data.checklist = data.checklist.map((item: any) => ({
              ...item,
              photos: [] // Remove base64 pesadas para não estourar memória do cronograma
            }));
          }
          return { id: doc.id, ...data } as MaintenanceRecord;
        });
        const { deduplicated, duplicateIds } = deduplicateRecordsList(rawList);
        if (duplicateIds.length > 0) {
          dataService.cleanupDuplicateRecordsAsync(duplicateIds);
        }
        return deduplicated;
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.RECORDS);
        return [];
      }
    });
  },

  // Consulta leve para obter IDs de endereços que NÃO tiveram manutenção concluída em um mês de referência
  // (inclui tanto registros pendentes/parciais/pré-concluídos quanto endereços sem nenhum registro naquele mês)
  async getIncompleteAddressIds(month: string, activeAddresses?: Address[]): Promise<Set<string>> {
    try {
      const [records, addresses] = await Promise.all([
        dataService.getRecords(month, { lightweight: true }),
        activeAddresses ? Promise.resolve(activeAddresses) : dataService.getAddresses()
      ]);

      const completedIds = new Set<string>();
      const missing = new Set<string>();

      records.forEach(r => {
        if (!r.addressId) return;
        if (r.status === MaintenanceStatus.COMPLETED) {
          completedIds.add(r.addressId);
        } else {
          missing.add(r.addressId);
        }
      });

      addresses.forEach(addr => {
        if (!addr?.id) return;
        if (addr.status === 'inactive' || addr.active === false || addr.isInactive === true) return;
        if (!completedIds.has(addr.id)) {
          missing.add(addr.id);
        }
      });

      return missing;
    } catch (e) {
      console.warn('Erro ao carregar endereços pendentes do mês anterior:', e);
      return new Set<string>();
    }
  },

  // Sincronização MANUAL das prioridades (bolinha vermelha) de um mês com base no mês anterior.
  // Regra: todo endereço agendado no mês atual que NÃO teve manutenção CONCLUÍDA no mês anterior
  // (inclusive endereços que nunca tiveram manutenção ou não tinham registro no mês anterior)
  // recebe isPriority = true. Grava no Firestore apenas o diff (somente registros que mudaram).
  async syncMonthPriorities(
    currentMonth: string,
    prevMonth: string
  ): Promise<{ updated: number; priorityCount: number; clearedCount: number }> {
    try {
      const [currentRecords, prevRecords] = await Promise.all([
        dataService.getRecords(currentMonth, { lightweight: true, forceServer: true }),
        dataService.getRecords(prevMonth, { lightweight: true, forceServer: true })
      ]);

      const completedPrevIds = new Set<string>();
      prevRecords.forEach(r => {
        if (r.addressId && r.status === MaintenanceStatus.COMPLETED) {
          completedPrevIds.add(r.addressId);
        }
      });

      const updates: { docId: string; isPriority: boolean }[] = [];
      let priorityCount = 0;
      let clearedCount = 0;

      currentRecords.forEach(record => {
        if (!record?.id || !record.addressId) return;
        const isDummyTemp =
          record.addressId === 'TEMPORARY' ||
          String(record.addressId).startsWith('TEMP_ADDR_') ||
          Boolean(record.isTemporaryRoute);
        if (isDummyTemp) return;

        const shouldBePriority = !completedPrevIds.has(record.addressId);
        if (shouldBePriority) {
          priorityCount++;
        }

        const currentFlag = Boolean(record.isPriority);
        if (currentFlag !== shouldBePriority || record.isPriority === undefined) {
          updates.push({ docId: record.id, isPriority: shouldBePriority });
          if (!shouldBePriority && currentFlag) {
            clearedCount++;
          }
        }
      });

      if (updates.length > 0) {
        const { writeBatch, doc } = await import('firebase/firestore');
        const syncedAt = new Date().toISOString();
        const BATCH_SIZE = 450;
        for (let i = 0; i < updates.length; i += BATCH_SIZE) {
          const chunk = updates.slice(i, i + BATCH_SIZE);
          const batchOp = writeBatch(db);
          chunk.forEach(u => {
            const docRef = doc(db, COLLECTIONS.RECORDS, u.docId);
            batchOp.set(docRef, { isPriority: u.isPriority, prioritySyncedAt: syncedAt }, { merge: true });
          });
          await batchOp.commit();
        }
        clearCache(`records_light_${currentMonth}`);
        clearCache(`records_${currentMonth}`);
      }

      return {
        updated: updates.length,
        priorityCount,
        clearedCount
      };
    } catch (e) {
      console.error('Erro ao sincronizar prioridades do mês:', e);
      throw e;
    }
  },

  async getRecordsByPlannedDate(plannedDate: string): Promise<MaintenanceRecord[]> {
    const targetDate = plannedDate.split('T')[0];
    const targetYearMonth = targetDate.slice(0, 7);

    const cacheKey = `records_plannedDate_${targetDate}`;
    return getCachedData(cacheKey, async () => {
      try {
        // OTIMIZAÇÃO CRÍTICA FIRESTORE: Busca direta por plannedDate (lê apenas 2 a 15 documentos em vez de 3.000+ de 3 meses!)
        const snapExact = await getDocs(query(collection(db, COLLECTIONS.RECORDS), where('plannedDate', '==', targetDate)));
        const map = new Map<string, any>();
        
        const processDoc = (docSnap: any) => {
          if (!map.has(docSnap.id)) {
            const data = docSnap.data() as any;
            const docDate = (data.plannedDate || '').split('T')[0];
            if (docDate === targetDate) {
              if (Array.isArray(data.checklist)) {
                data.checklist = data.checklist.map((item: any) => ({
                  ...item,
                  photos: [] // Higieniza fotos para tráfego leve no roteiro diário do técnico
                }));
              }
              map.set(docSnap.id, { id: docSnap.id, ...data });
            }
          }
        };

        snapExact.docs.forEach(processDoc);

        // Fallback seguro: se não encontrou pela query exata de plannedDate, busca apenas no mês vigente (e não em 3 meses inteiros!)
        if (map.size === 0) {
          const snapMonth = await getDocs(query(collection(db, COLLECTIONS.RECORDS), where('month', '==', targetYearMonth)));
          snapMonth.docs.forEach(processDoc);
        }

        const rawList = Array.from(map.values()) as MaintenanceRecord[];
        const { deduplicated, duplicateIds } = deduplicateRecordsList(rawList);
        if (duplicateIds.length > 0) {
          dataService.cleanupDuplicateRecordsAsync(duplicateIds);
        }
        return deduplicated;
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.RECORDS);
        return [];
      }
    });
  },

  subscribeRecordsByPlannedDate(plannedDate: string, callback: (records: MaintenanceRecord[]) => void): () => void {
    if (!plannedDate) return () => {};
    const targetDate = plannedDate.split('T')[0];

    try {
      // OTIMIZAÇÃO FIRESTORE: Escuta em tempo real apenas os documentos agendados para a data específica (5 a 20 docs) em vez de 2 meses inteiros (~1.000 docs)
      const qDate = query(collection(db, COLLECTIONS.RECORDS), where('plannedDate', '==', targetDate));

      const unsub = onSnapshot(qDate, (snapshot) => {
        const list = snapshot.docs
          .map(docSnap => ({ id: docSnap.id, ...docSnap.data() } as MaintenanceRecord))
          .filter(r => (r.plannedDate || '').split('T')[0] === targetDate)
          .map(r => {
            if (Array.isArray(r.checklist)) {
              r.checklist = r.checklist.map((item: any) => ({
                ...item,
                photos: []
              }));
            }
            return r;
          });
        const { deduplicated } = deduplicateRecordsList(list);
        callback(deduplicated);
      }, (err) => {
        console.warn('[Realtime Listener] Erro em subscribeRecordsByPlannedDate:', err);
      });

      return () => {
        unsub();
      };
    } catch (e) {
      console.warn('[Realtime Listener Setup] Falha:', e);
      return () => {};
    }
  },

  clearCache(prefix?: string) {
    clearCache(prefix);
  },

  async getPreCompletedRecords(options?: { forceServer?: boolean }): Promise<MaintenanceRecord[]> {
    const forceServer = options?.forceServer ?? false;
    if (forceServer) {
      clearCache('records_pre_completed');
    }
    return getCachedData('records_pre_completed', async () => {
      try {
        // OTIMIZAÇÃO FIRESTORE: Busca apenas documentos com status PRE_COMPLETED diretamente do servidor quando online
        const q = query(collection(db, COLLECTIONS.RECORDS), where('status', '==', MaintenanceStatus.PRE_COMPLETED));
        const snapshot = await getDocs(q, 25000, forceServer || !isClientOffline());
        const rawList = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as MaintenanceRecord));

        const { deduplicated } = deduplicateRecordsList(rawList);

        // Apenas registros que realmente aguardam aprovação:
        // REGRA INVIOLÁVEL: OBRIGATÓRIO ter nome, matrícula e assinatura digital para constar em aprovação!
        return deduplicated.filter(r => {
          const rawDate = r.completionDate || r.clientSignatureDate || r.executionDate || r.plannedDate || '';
          const d = typeof rawDate === 'string' ? rawDate.slice(0, 10) : '';
          const isRecent = !d || d >= '2026-09-28';
          if (!isRecent) return false;

          const isApproved = Boolean(r.adminApproved || r.approvedAt || r.approvedBy);
          if (isApproved) return false;

          const hasSignature = Boolean(r.clientSignature && typeof r.clientSignature === 'string' && r.clientSignature.trim().length > 10);
          const hasSignee = Boolean(r.clientSigneeName && typeof r.clientSigneeName === 'string' && r.clientSigneeName.trim().length >= 3);
          const hasRegistration = Boolean(r.clientSigneeRegistration && typeof r.clientSigneeRegistration === 'string' && r.clientSigneeRegistration.trim().length >= 3);
          const isFieldFinalized = hasSignature && hasSignee && hasRegistration;

          // Sem assinatura completa, NUNCA entra na fila de aprovação
          if (!isFieldFinalized) return false;

          if (r.status !== MaintenanceStatus.PRE_COMPLETED) return false;

          return true;
        });
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.RECORDS);
        return [];
      }
    }, forceServer ? 1 : 15 * 1000);
  },

  subscribePreCompletedRecords(
    callback: (records: MaintenanceRecord[], meta?: { fromCache: boolean; hasPendingWrites?: boolean }) => void
  ): () => void {
    try {
      const q = query(
        collection(db, COLLECTIONS.RECORDS),
        where('status', '==', MaintenanceStatus.PRE_COMPLETED)
      );

      const unsub = onSnapshot(q, { includeMetadataChanges: true }, (snapshot) => {
        if (!snapshot.metadata.fromCache) {
          clearCache('records_pre_completed');
        }
        const rawList = snapshot.docs.map(docSnap => ({ id: docSnap.id, ...docSnap.data() } as MaintenanceRecord));
        const { deduplicated } = deduplicateRecordsList(rawList);

        const validPending = deduplicated.filter(r => {
          const rawDate = r.completionDate || r.clientSignatureDate || r.executionDate || r.plannedDate || '';
          const d = typeof rawDate === 'string' ? rawDate.slice(0, 10) : '';
          const isRecent = !d || d >= '2026-09-28';
          if (!isRecent) return false;

          const isApproved = Boolean(r.adminApproved || r.approvedAt || r.approvedBy);
          if (isApproved) return false;

          const hasSignature = Boolean(r.clientSignature && typeof r.clientSignature === 'string' && r.clientSignature.trim().length > 10);
          const hasSignee = Boolean(r.clientSigneeName && typeof r.clientSigneeName === 'string' && r.clientSigneeName.trim().length >= 3);
          const hasRegistration = Boolean(r.clientSigneeRegistration && typeof r.clientSigneeRegistration === 'string' && r.clientSigneeRegistration.trim().length >= 3);
          if (!hasSignature || !hasSignee || !hasRegistration) return false;

          return r.status === MaintenanceStatus.PRE_COMPLETED;
        });

        callback(validPending, {
          fromCache: snapshot.metadata.fromCache,
          hasPendingWrites: snapshot.metadata.hasPendingWrites
        });
      }, (err) => {
        console.warn('[Realtime Listener] Erro em subscribePreCompletedRecords:', err);
      });

      return () => unsub();
    } catch (e) {
      console.warn('[Realtime Listener Setup] Falha em subscribePreCompletedRecords:', e);
      return () => {};
    }
  },

  async getRecentApprovedRecords(limitCount: number = 30): Promise<MaintenanceRecord[]> {
    return getCachedData(`records_approved_recent_${limitCount}`, async () => {
      try {
        // OTIMIZAÇÃO FIRESTORE: Consulta apenas os 3 meses mais recentes em vez de baixar todo o histórico de anos de manutenções concluídas
        const now = new Date();
        const m0 = format(now, 'yyyy-MM');
        const m1 = format(new Date(now.getFullYear(), now.getMonth() - 1, 1), 'yyyy-MM');
        const m2 = format(new Date(now.getFullYear(), now.getMonth() - 2, 1), 'yyyy-MM');
        const recentMonths = Array.from(new Set([m0, m1, m2]));

        const q = query(
          collection(db, COLLECTIONS.RECORDS),
          where('month', 'in', recentMonths)
        );
        const snapshot = await getDocs(q);
        const rawList = snapshot.docs
          .map(doc => ({ id: doc.id, ...doc.data() } as MaintenanceRecord))
          .filter(r => r.status === MaintenanceStatus.COMPLETED);
        const { deduplicated } = deduplicateRecordsList(rawList);
        
        // Filtra os atendimentos homologados pelo administrativo.
        // Atendimentos anteriores a ontem já foram aprovados pelo administrativo!
        const records = deduplicated.filter(r => {
          if (r.status !== MaintenanceStatus.COMPLETED) return false;
          const rawDate = r.completionDate || r.clientSignatureDate || r.executionDate || r.plannedDate || '';
          const d = typeof rawDate === 'string' ? rawDate.slice(0, 10) : '';
          if (d && d < '2026-09-28') return true;

          const isFieldFinalized = Boolean(r.clientSignature || r.clientSigneeName || (r.completionDate && typeof r.completionDate === 'string' && r.completionDate.includes('T')));
          if (isFieldFinalized) {
            return Boolean(r.adminApproved || r.approvedAt || r.approvedBy);
          }
          return true;
        });
        
        // Ordenação precisa do mais recente para o mais antigo:
        records.sort((a, b) => {
          const timeA = a.completionDate || a.clientSignatureDate || a.executionDate || (a as any).updatedAt || a.plannedDate || a.month || '';
          const timeB = b.completionDate || b.clientSignatureDate || b.executionDate || (b as any).updatedAt || b.plannedDate || b.month || '';
          return String(timeB).localeCompare(String(timeA));
        });

        return records.slice(0, limitCount);
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.RECORDS);
        return [];
      }
    }, 10 * 60 * 1000);
  },

  async getAllRecords(): Promise<MaintenanceRecord[]> {
    return getCachedData('records_all', async () => {
      try {
        const snapshot = await getDocs(collection(db, COLLECTIONS.RECORDS));
        const rawList = snapshot.docs.map(doc => {
          const data = doc.data() as any;
          if (Array.isArray(data.checklist)) {
            data.checklist = data.checklist.map((item: any) => ({
              ...item,
              photos: [] // Remove fotos de checklist para economizar memória ao carregar histórico global
            }));
          }
          return { id: doc.id, ...data } as MaintenanceRecord;
        });
        const { deduplicated, duplicateIds } = deduplicateRecordsList(rawList);
        if (duplicateIds.length > 0) {
          dataService.cleanupDuplicateRecordsAsync(duplicateIds);
        }
        return deduplicated;
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.RECORDS);
        return [];
      }
    });
  },

  async getRecordById(id: string): Promise<MaintenanceRecord | null> {
    try {
      const docSnap = await getDoc(doc(db, COLLECTIONS.RECORDS, id));
      if (docSnap.exists()) {
        return { id: docSnap.id, ...docSnap.data() } as MaintenanceRecord;
      }
      return null;
    } catch (e) {
      console.error('Erro ao buscar registro por ID:', e);
      return null;
    }
  },

  async getRecordsByAddress(addressId: string): Promise<MaintenanceRecord[]> {
    return getCachedData(`records_address_${addressId}`, async () => {
      try {
        const q = query(collection(db, COLLECTIONS.RECORDS), where('addressId', '==', addressId));
        const snapshot = await getDocs(q);
        const rawList = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as MaintenanceRecord));
        const { deduplicated, duplicateIds } = deduplicateRecordsList(rawList);
        if (duplicateIds.length > 0) {
          dataService.cleanupDuplicateRecordsAsync(duplicateIds);
        }
        // Sort by month descending
        return deduplicated.sort((a,b) => b.month.localeCompare(a.month));
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.RECORDS);
        return [];
      }
    });
  },

  cleanupDuplicateRecordsAsync(duplicateIds: string[]) {
    if (!duplicateIds || duplicateIds.length === 0) return;
    Promise.all(
      duplicateIds.map(id => deleteDoc(doc(db, COLLECTIONS.RECORDS, id)).catch(() => {}))
    ).catch(() => {});
  },

  async sanitizeAllSchedules(): Promise<{ cleaned: number; duplicatesRemoved: number }> {
    try {
      const snap = await getDocs(collection(db, COLLECTIONS.RECORDS));
      const allDocs = snap.docs.map(d => ({ id: d.id, ...d.data() as any, ref: d.ref }));
      let cleaned = 0;
      let duplicatesRemoved = 0;

      for (const d of allDocs) {
        if (Array.isArray(d.plannedDates) || d.returnDate) {
          await updateDoc(d.ref, {
            plannedDates: deleteField(),
            returnDate: deleteField()
          }).catch(() => {});
          cleaned++;
        }
      }

      // Garante unicidade de agendamento por addressId
      const byAddress = new Map<string, typeof allDocs>();
      for (const d of allDocs) {
        if (!d.addressId || d.isTemporaryRoute) continue;
        if (!byAddress.has(d.addressId)) byAddress.set(d.addressId, []);
        byAddress.get(d.addressId)!.push(d);
      }

      for (const [addressId, list] of byAddress.entries()) {
        if (list.length <= 1) continue;
        list.sort((a, b) => {
          const score = (rec: any) => {
            let pts = 0;
            if (rec.status === MaintenanceStatus.COMPLETED) pts += 100;
            if (rec.status === MaintenanceStatus.PRE_COMPLETED) pts += 50;
            if (rec.executionDate) pts += 40;
            if (rec.plannedDate) pts += 20;
            if (rec.technician1) pts += 10;
            if (rec.id.startsWith((rec.month || '') + '_')) pts += 5;
            return pts;
          };
          return score(b) - score(a);
        });

        const best = list[0];
        const duplicates = list.slice(1);
        for (const dup of duplicates) {
          if (dup.status !== MaintenanceStatus.COMPLETED && dup.status !== MaintenanceStatus.PRE_COMPLETED) {
            await deleteDoc(dup.ref).catch(() => {});
            duplicatesRemoved++;
          } else if (dup.plannedDate && best.plannedDate && dup.plannedDate !== best.plannedDate) {
            await updateDoc(dup.ref, { plannedDate: deleteField(), plannedDates: deleteField(), returnDate: deleteField() }).catch(() => {});
            cleaned++;
          }
        }
      }

      clearCache('records_');
      return { cleaned, duplicatesRemoved };
    } catch (e) {
      console.warn('Erro ao higienizar agendamentos:', e);
      return { cleaned: 0, duplicatesRemoved: 0 };
    }
  },

  async upsertRecord(record: Omit<MaintenanceRecord, 'id'> & { id?: string }) {
    try {
      // PADRONIZAÇÃO UNIVERSAL:
      // Para qualquer endereço REAL (não temporário avulso dummy), o ID do documento no Firestore é SEMPRE ${month}_${addressId}.
      // Isso elimina duplicações no banco de dados, permitindo alocar em rota temporária e retornar à original sem duplicar registros.
      const isRealAddress = Boolean(record.addressId && !String(record.addressId).startsWith('TEMP_ADDR_'));
      let docId: string;
      if (isRealAddress && record.month) {
        docId = `${record.month}_${record.addressId}`;
      } else if (record.id) {
        docId = record.id;
      } else if (record.isTemporaryRoute) {
        docId = `temp_${record.month || ''}_${(record.temporaryRouteName || 'rota').trim()}_${(record.temporaryStreet || record.temporaryClient || Date.now()).toString().trim()}`.replace(/\//g, '_');
      } else {
        docId = `${record.month || 'default'}_${record.addressId || Date.now()}`;
      }

      const { id: _, ...data } = record;
      const cleanedData: any = clean({ ...data, id: docId });

      // Normaliza nomes de técnicos e enriquece campos de topo para sincronização rápida com o App Android
      if (typeof cleanedData.technician1 === 'string' && cleanedData.technician1.trim()) {
        cleanedData.technician1 = cleanedData.technician1.trim().toUpperCase();
      }
      if (typeof cleanedData.technician2 === 'string' && cleanedData.technician2.trim()) {
        cleanedData.technician2 = cleanedData.technician2.trim().toUpperCase();
      }
      const cachedAddressesList: Address[] = (memoryCache['addresses_all_active']?.data || memoryCache['addresses_all_all']?.data || []) as Address[];
      const cachedClientsList: Client[] = (memoryCache['clients_all']?.data || []) as Client[];
      const cachedAddr = record.addressId ? (cachedAddressesList.find(a => a.id === record.addressId) || (record as any).address) : (record as any).address;
      const resolvedClientId = cachedAddr?.clientId || (record as any).clientId || (record as any).client?.id || '';
      const cachedClient = resolvedClientId ? (cachedClientsList.find(c => c.id === resolvedClientId) || (record as any).client) : (record as any).client;
      if (resolvedClientId && !cleanedData.clientId) {
        cleanedData.clientId = resolvedClientId;
      }
      const resolvedClientName = cachedClient?.name || cachedClient?.fullName || (record as any).clientName || '';
      if (resolvedClientName && !cleanedData.clientName) {
        cleanedData.clientName = resolvedClientName;
      }
      if (cachedAddr?.street && !cleanedData.addressStreet) {
        const num = cachedAddr.number ? `, ${cachedAddr.number}` : '';
        const neigh = cachedAddr.neighborhood ? ` - ${cachedAddr.neighborhood}` : '';
        cleanedData.addressStreet = `${cachedAddr.street}${num}${neigh}`.trim();
      }
      if (cachedAddr?.city && !cleanedData.addressCity) {
        cleanedData.addressCity = cachedAddr.city;
      }
      
      // REGRA MANDATÓRIA: Endereços têm estritamente UMA ÚNICA data prevista.
      // Elimina qualquer resquício de múltiplas datas programadas (plannedDates) e returnDate.
      delete cleanedData.plannedDates;
      cleanedData.returnDate = null;
      cleanedData.plannedDates = deleteField();
      if ((data as any).itineraryOrder === null) {
        cleanedData.itineraryOrder = deleteField();
      }
      if ((data as any).assignedRoute === null || (data as any).assignedRoute === '') {
        cleanedData.assignedRoute = deleteField();
      }

      // REGRA ABSOLUTA DE NEGÓCIOS DA LE FRIO:
      // Somente o sistema administrativo tem autonomia para aprovar e finalizar formalmente um atendimento preventivo.
      // É IMPOSSÍVEL ter uma folha de atendimento finalizada pelo técnico sem assinatura e sem marcar 100% das máquinas do endereço.
      // O sistema só aceita finalizar se tiver preenchido nome do cliente, matrícula, assinatura E todas as máquinas estiverem atendidas/justificadas/remoção.
      const hasSignature = Boolean(cleanedData.clientSignature && typeof cleanedData.clientSignature === 'string' && cleanedData.clientSignature.trim().length > 10);
      const hasSignee = Boolean(cleanedData.clientSigneeName && typeof cleanedData.clientSigneeName === 'string' && cleanedData.clientSigneeName.trim().length >= 3);
      const hasRegistration = Boolean(cleanedData.clientSigneeRegistration && typeof cleanedData.clientSigneeRegistration === 'string' && cleanedData.clientSigneeRegistration.trim().length >= 3);

      const checklist = Array.isArray(cleanedData.checklist) ? cleanedData.checklist : [];
      const hasUnprocessedMachines = checklist.length === 0 || checklist.some(item => {
        if (!item) return true;
        if (item.requestedRemoval) return false; // Isento
        if (item.checked) return false; // Atendido
        if (item.skipped && item.justification && item.justification.trim().length >= 3) return false; // Justificado
        return true; // Máquina em branco / desmarcada!
      });

      const isFieldFinalized = hasSignature && hasSignee && hasRegistration && !hasUnprocessedMachines;

      const isFormallyApproved = Boolean(cleanedData.adminApproved || cleanedData.approvedAt || cleanedData.approvedBy);
      const recordDate = cleanedData.completionDate || cleanedData.clientSignatureDate || cleanedData.executionDate || cleanedData.plannedDate || '';
      const dateStr = typeof recordDate === 'string' ? recordDate.slice(0, 10) : '';
      const isRecentOrFuture = !dateStr || dateStr >= '2026-09-28';

      // Se o atendimento está com status PENDING (devolvido para rascunho pelo admin ou pendente pelo técnico),
      // limpa a data/horário de finalização do banco para reabrir a planilha no PWA/Android do técnico mantendo os checklists e assinaturas intactos.
      if (cleanedData.status === MaintenanceStatus.PENDING) {
        cleanedData.completionDate = deleteField();
        cleanedData.adminApproved = false;
        cleanedData.approvedAt = deleteField();
        cleanedData.approvedBy = deleteField();

        // Se o agendamento foi excluído (sem data prevista e sem técnico), limpa completamente os flags de finalização
        if (!cleanedData.plannedDate && !cleanedData.technician1) {
          cleanedData.routeStatus = MaintenanceStatus.PENDING;
          cleanedData.techFinalized = false;
          cleanedData.techFinalizedAt = deleteField();
          cleanedData.finishedAt = deleteField();
          cleanedData.clientSignatureDate = deleteField();
          await deleteDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, `PREV_${docId}`)).catch(() => {});
        }
      }

      if (isFieldFinalized && !isFormallyApproved && cleanedData.status === MaintenanceStatus.COMPLETED && isRecentOrFuture) {
        cleanedData.status = MaintenanceStatus.PRE_COMPLETED;
        cleanedData.routeStatus = MaintenanceStatus.PRE_COMPLETED;
      }

      const docRef = doc(db, COLLECTIONS.RECORDS, docId);
      await setDoc(docRef, cleanedData, { merge: true });
      await historyService.log(docId, 'MaintenanceRecord', 'Upsert', data);

      // Se o registro possuía anteriormente um ID gerado aleatoriamente e diferente do ID determinístico, remove o legado
      if (record.id && record.id !== docId) {
        await deleteDoc(doc(db, COLLECTIONS.RECORDS, record.id)).catch(() => {});
        await deleteDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, `PREV_${record.id}`)).catch(() => {});
      }

      // REGRA MANDATÓRIA: Endereços têm estritamente UMA ÚNICA data prevista.
      // Se o endereço tinha uma data anterior agendada e daí recebeu um novo agendamento,
      // ele sai totalmente do agendamento anterior e passa a ficar somente neste novo agendamento.
      if (!record.isTemporaryRoute && record.addressId && cleanedData.plannedDate) {
        try {
          const snap = await getDocs(query(
            collection(db, COLLECTIONS.RECORDS),
            where('addressId', '==', record.addressId)
          ));
          const cleanupPromises = snap.docs.map(async (d: any) => {
            if (d.id !== docId) {
              const dData = d.data() as any;
              // Se é outro registro pendente (agendamento anterior), remove para não haver datas múltiplas nem técnicos concorrentes
              if (dData.status !== MaintenanceStatus.COMPLETED && dData.status !== MaintenanceStatus.PRE_COMPLETED) {
                await deleteDoc(d.ref).catch(() => {});
              } else if (dData.plannedDate) {
                // Se é histórico concluído mas ainda tinha plannedDate preenchida, limpa a plannedDate do histórico
                await updateDoc(d.ref, {
                  plannedDate: deleteField(),
                  plannedDates: deleteField(),
                  returnDate: deleteField()
                }).catch(() => {});
              }
            }
          });
          await Promise.all(cleanupPromises);
        } catch (cleanErr) {
          console.warn("[upsertRecord] Aviso ao limpar agendamentos anteriores do endereço:", cleanErr);
        }
      }

      clearCache('records_');
      return docId;
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, COLLECTIONS.RECORDS);
      return null;
    }
  },

  async deleteRecord(id: string) {
    try {
      await deleteDoc(doc(db, COLLECTIONS.RECORDS, id));
      await deleteDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, `PREV_${id}`)).catch(() => {});
      await historyService.log(id, 'MaintenanceRecord', 'Delete', { message: 'Registro de manutenção removido' });
      clearCache('records_');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `${COLLECTIONS.RECORDS}/${id}`);
    }
  },

  // Technicians
  async getTechnicians(): Promise<Technician[]> {
    return getCachedData('technicians', async () => {
      try {
        const snapshot = await getDocs(collection(db, COLLECTIONS.TECHNICIANS));
        const items = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Technician));
        return items.sort((a, b) => {
          const timeA = a.createdAt?.seconds || 0;
          const timeB = b.createdAt?.seconds || 0;
          return timeB - timeA;
        });
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.TECHNICIANS);
        return [];
      }
    });
  },

  async addTechnician(name: string, pin?: string, details?: { fullName?: string; phone?: string; cpf?: string; role?: string }) {
    try {
      const payload = clean({ 
         name, 
         fullName: details?.fullName || '',
         phone: details?.phone || '',
         cpf: details?.cpf || '',
         role: details?.role || '',
         pin: pin || '', 
         createdAt: serverTimestamp() 
      });
      const docRef = await addDoc(collection(db, COLLECTIONS.TECHNICIANS), payload);
      await historyService.log(docRef.id, 'Technician', 'Create', { name, pin, ...details });
      clearCache('technicians');
    } catch (e) {
      handleFirestoreError(e, OperationType.CREATE, COLLECTIONS.TECHNICIANS);
    }
  },

  async updateTechnician(id: string, name: string, pin?: string, details?: { fullName?: string; phone?: string; cpf?: string; role?: string }) {
    try {
      const payload = clean({ 
        name,
        fullName: details?.fullName || '',
        phone: details?.phone || '',
        cpf: details?.cpf || '',
        role: details?.role || '',
        pin: pin || ''
      });
      await updateDoc(doc(db, COLLECTIONS.TECHNICIANS, id), payload);
      await historyService.log(id, 'Technician', 'Update', { name, pin, ...details });
      clearCache('technicians');
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.TECHNICIANS}/${id}`);
    }
  },

  async updateTechnicianPrice(id: string, pricePerMachine: number) {
    try {
      await updateDoc(doc(db, COLLECTIONS.TECHNICIANS, id), { pricePerMachine });
      await historyService.log(id, 'Technician', 'UpdatePrice', { pricePerMachine });
      clearCache('technicians');
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.TECHNICIANS}/${id}`);
    }
  },

  async updateTechnicianPrices(id: string, prices: { pricePerMachine?: number; serviceOrderPrices?: Record<string, number>; pricePerCorrectiveOS?: number; pricePerJettingOS?: number }) {
    try {
      const updateData: any = {};
      if (prices.pricePerMachine !== undefined) updateData.pricePerMachine = prices.pricePerMachine;
      if (prices.serviceOrderPrices !== undefined) updateData.serviceOrderPrices = prices.serviceOrderPrices;
      if (prices.pricePerCorrectiveOS !== undefined) updateData.pricePerCorrectiveOS = prices.pricePerCorrectiveOS;
      if (prices.pricePerJettingOS !== undefined) updateData.pricePerJettingOS = prices.pricePerJettingOS;

      await updateDoc(doc(db, COLLECTIONS.TECHNICIANS, id), updateData);
      await historyService.log(id, 'Technician', 'UpdatePrices', updateData);
      clearCache('technicians');
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.TECHNICIANS}/${id}`);
    }
  },

  async deleteTechnician(id: string) {
    try {
      await deleteDoc(doc(db, COLLECTIONS.TECHNICIANS, id));
      await historyService.log(id, 'Technician', 'Delete', { message: 'Técnico removido' });
      clearCache('technicians');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `${COLLECTIONS.TECHNICIANS}/${id}`);
    }
  },

  // Telemetria de Conexão de Rede + Resumo Diário de Consumo dos Técnicos (custo zero de escritas extras)
  async sendTechnicianConnectionHeartbeat(statusData: Partial<import('../types').TechnicianConnectionStatus> & { technicianId: string; technicianPin?: string }): Promise<void> {
    if (!statusData || !statusData.technicianId) return;
    try {
      const primaryId = String(statusData.technicianId).trim().toUpperCase();
      const dailyUsage = statusData.dailyUsage || usageTelemetry.getTodayCompactSummary();
      const payload = clean({
        ...statusData,
        technicianId: primaryId,
        technicianName: statusData.technicianName || primaryId,
        lastSeenAt: statusData.lastSeenAt || new Date().toISOString(),
        dailyUsage,
        updatedAt: serverTimestamp()
      });

      const primaryRef = doc(db, COLLECTIONS.TECHNICIAN_CONNECTIONS, primaryId);
      await setDoc(primaryRef, payload, { merge: true });

      // Se houver um PIN informado, salva réplica no PIN para garantir cruzamento de dados de busca
      if (statusData.technicianPin && statusData.technicianPin.trim().toUpperCase() !== primaryId) {
        const pinRef = doc(db, COLLECTIONS.TECHNICIAN_CONNECTIONS, statusData.technicianPin.trim().toUpperCase());
        await setDoc(pinRef, payload, { merge: true });
      }
    } catch (e) {
      console.warn('Erro ao atualizar telemetria de conexão do técnico:', e);
    }
  },

  async getTechnicianConnectionStatuses(forceRefresh = false): Promise<import('../types').TechnicianConnectionStatus[]> {
    const cacheKey = 'technician_connections_all';
    if (forceRefresh) {
      delete memoryCache[cacheKey];
    }
    try {
      return await getCachedData(cacheKey, async () => {
        const snapshot = await getDocs(collection(db, COLLECTIONS.TECHNICIAN_CONNECTIONS));
        return snapshot.docs.map(d => ({ technicianId: d.id, ...d.data() } as any));
      }, 2 * 60 * 1000);
    } catch (e) {
      console.warn('Erro ao buscar estados de conexão dos técnicos:', e);
      return [];
    }
  },

  subscribeTechnicianConnectionStatuses(callback: (statuses: import('../types').TechnicianConnectionStatus[]) => void): () => void {
    try {
      const q = collection(db, COLLECTIONS.TECHNICIAN_CONNECTIONS);
      return onSnapshot(q, (snapshot) => {
        const items = snapshot.docs.map(doc => ({ technicianId: doc.id, ...doc.data() } as any));
        callback(items);
      }, (error) => {
        console.warn('Erro ao assinar telemetria de conexão dos técnicos:', error);
      });
    } catch (err) {
      console.error('Falha ao inicializar listener de conexões:', err);
      return () => {};
    }
  },

  async requestTechnicianPing(technicianId: string, secondaryKeys?: string[]): Promise<string> {
    const pingTime = new Date().toISOString();
    if (!technicianId) return pingTime;
    try {
      const keysToPing = new Set<string>();
      const primary = String(technicianId).trim().toUpperCase();
      if (primary) keysToPing.add(primary);
      if (Array.isArray(secondaryKeys)) {
        secondaryKeys.forEach(k => {
          if (k && k.trim()) keysToPing.add(k.trim().toUpperCase());
        });
      }

      const promises = Array.from(keysToPing).map(key => {
        const docRef = doc(db, COLLECTIONS.TECHNICIAN_CONNECTIONS, key);
        return setDoc(docRef, {
          pingRequestedAt: pingTime,
          updatedAt: serverTimestamp()
        }, { merge: true });
      });

      await Promise.all(promises);
    } catch (e) {
      console.error('Erro ao enviar solicitação de teste de ping para o técnico:', e);
    }
    return pingTime;
  },

  // Logistics: Generate Monthly Schedule + Manual Priority Sync
  async generateMonthSchedule(
    month: string,
    prevMonth?: string
  ): Promise<{ created: number; priorityUpdated: number; priorityCount: number }> {
    try {
      // 1. Get all active addresses and clients
      const [addresses, clients] = await Promise.all([
        dataService.getAddresses(),
        dataService.getClients()
      ]);
      if (addresses.length === 0) {
        throw new Error('Nenhum endereço cadastrado. Cadastre endereços antes de gerar o cronograma.');
      }

      // 2. Get existing records for this month and completed addresses from prevMonth (fresh from server)
      const [existing, prevRecords, routeConfigs] = await Promise.all([
        dataService.getRecords(month, { lightweight: true, forceServer: true }),
        prevMonth ? dataService.getRecords(prevMonth, { lightweight: true, forceServer: true }) : Promise.resolve([]),
        dataService.getRouteConfigs()
      ]);

      const existingAddressIds = new Set(existing.map(r => r.addressId));
      const completedPrevIds = new Set<string>();
      prevRecords.forEach(r => {
        if (r.addressId && r.status === MaintenanceStatus.COMPLETED) {
          completedPrevIds.add(r.addressId);
        }
      });

      const syncedAt = new Date().toISOString();
      const newRecordsBatch: any[] = [];
      for (const addr of addresses) {
        if (!addr?.id || addr.status === 'inactive' || addr.active === false || addr.isInactive === true) continue;
        if (!existingAddressIds.has(addr.id)) {
          const config = routeConfigs.find(c => c.id === addr.route && (c.type === RouteType.FIXED || c.type === RouteType.TEMPORARY));
          const client = clients.find(c => c.id === addr.clientId);
          const shouldBePriority = prevMonth ? !completedPrevIds.has(addr.id) : false;

          newRecordsBatch.push({
            month,
            addressId: addr.id,
            scheduledWeek: 1,
            status: MaintenanceStatus.PENDING,
            technician1: config?.technician1 || '',
            technician2: config?.technician2 || '',
            notes: addr.notes || '',
            cycle: client?.contractCycle || 1,
            isPriority: shouldBePriority,
            prioritySyncedAt: syncedAt
          });
        }
      }

      // 3. Atualiza em diff o marcador isPriority nos registros já existentes deste mês
      // (qualquer endereço sem manutenção CONCLUÍDA no mês anterior — inclusive nunca realizados — fica isPriority = true)
      const priorityUpdates: { docId: string; isPriority: boolean }[] = [];
      let priorityCount = newRecordsBatch.filter(item => item.isPriority).length;

      if (prevMonth) {
        existing.forEach(record => {
          if (!record?.id || !record.addressId) return;
          const isDummyTemp =
            record.addressId === 'TEMPORARY' ||
            String(record.addressId).startsWith('TEMP_ADDR_') ||
            Boolean(record.isTemporaryRoute);
          if (isDummyTemp) return;

          const shouldBePriority = !completedPrevIds.has(record.addressId);
          if (shouldBePriority) priorityCount++;

          if (Boolean(record.isPriority) !== shouldBePriority || record.isPriority === undefined) {
            priorityUpdates.push({ docId: record.id, isPriority: shouldBePriority });
          }
        });
      }

      const { writeBatch, doc } = await import('firebase/firestore');
      const BATCH_SIZE = 450;

      // PADRONIZAÇÃO UNIVERSAL:
      // Grava novos agendamentos em lotes com o ID determinístico ${month}_${addressId}
      for (let i = 0; i < newRecordsBatch.length; i += BATCH_SIZE) {
        const chunk = newRecordsBatch.slice(i, i + BATCH_SIZE);
        const writeBatchOp = writeBatch(db);
        chunk.forEach(item => {
          const docId = `${item.month}_${item.addressId}`;
          const docRef = doc(db, COLLECTIONS.RECORDS, docId);
          writeBatchOp.set(docRef, clean({ ...item, id: docId }), { merge: true });
        });
        await writeBatchOp.commit();
      }

      // Grava atualizações de prioridade em lotes (somente registros que mudaram)
      for (let i = 0; i < priorityUpdates.length; i += BATCH_SIZE) {
        const chunk = priorityUpdates.slice(i, i + BATCH_SIZE);
        const writeBatchOp = writeBatch(db);
        chunk.forEach(u => {
          const docRef = doc(db, COLLECTIONS.RECORDS, u.docId);
          writeBatchOp.set(docRef, { isPriority: u.isPriority, prioritySyncedAt: syncedAt }, { merge: true });
        });
        await writeBatchOp.commit();
      }

      if (newRecordsBatch.length > 0 || priorityUpdates.length > 0) {
        clearCache('records_');
      }

      return {
        created: newRecordsBatch.length,
        priorityUpdated: priorityUpdates.length,
        priorityCount
      };
    } catch (e: any) {
      console.error('Error generating schedule:', e);
      throw e;
    }
  },

  async duplicateSchedule(fromMonth: string, toMonth: string, options: { keepTechnicians: boolean, keepWeeks: boolean }) {
    try {
      const { writeBatch, doc, collection } = await import('firebase/firestore');
      
      const [sourceRecords, existingRecords, activeClients, addresses] = await Promise.all([
        dataService.getRecords(fromMonth),
        dataService.getRecords(toMonth),
        dataService.getClients(),
        dataService.getAddresses()
      ]);

      const existingAddressIds = new Set(existingRecords.map(r => r.addressId));
      const completedFromIds = new Set(
        sourceRecords
          .filter(r => r.addressId && r.status === MaintenanceStatus.COMPLETED)
          .map(r => r.addressId)
      );
      const prioritySyncedAt = new Date().toISOString();
      const seenSourceAddressIds = new Set<string>();
      const recordsToCreate: MaintenanceRecord[] = [];

      for (const src of sourceRecords) {
        if (!src.addressId) continue;
        // Endereços manuais avulsos que NÃO estão em rota alguma são ignorados.
        // Se estiverem atribuídos a uma rota (assignedRoute / temporaryRouteName / isTemporaryRoute), SÃO PRESERVADOS no novo mês para blindagem total das rotas!
        const isDummyTemp = String(src.addressId).startsWith('TEMP_ADDR_');
        if (isDummyTemp && !src.assignedRoute && !src.temporaryRouteName && !src.isTemporaryRoute) continue;
        if (existingAddressIds.has(src.addressId) || seenSourceAddressIds.has(src.addressId)) continue;
        seenSourceAddressIds.add(src.addressId);
        recordsToCreate.push(src);
      }

      // REGRA: Garante que 100% dos endereços cadastrados sejam programados para o novo mês,
      // mesmo que o endereço não estivesse agendado no mês anterior
      for (const addr of addresses) {
        if (!addr || addr.status === 'inactive' || addr.active === false || addr.isInactive === true) continue;
        if (existingAddressIds.has(addr.id) || seenSourceAddressIds.has(addr.id)) continue;
        seenSourceAddressIds.add(addr.id);
        recordsToCreate.push({
          month: toMonth,
          addressId: addr.id,
          scheduledWeek: 1,
          technician1: '',
          technician2: '',
          status: MaintenanceStatus.PENDING,
          notes: addr.notes || ''
        } as any);
      }
      
      if (recordsToCreate.length === 0) return 0;

      // Firestore batches are limited to 500 operations
      const BATCH_SIZE = 450; 
      let totalCreated = 0;

      for (let i = 0; i < recordsToCreate.length; i += BATCH_SIZE) {
        const chunk = recordsToCreate.slice(i, i + BATCH_SIZE);
        const batch = writeBatch(db);

        chunk.forEach(src => {
          const isDummyTemp = String(src.addressId).startsWith('TEMP_ADDR_');
          const addr = addresses.find(a => a.id === src.addressId);
          
          if (!isDummyTemp && (!addr || addr.status === 'inactive' || addr.active === false || addr.isInactive === true)) {
            return;
          }
          
          const docId = isDummyTemp ? `${toMonth}_${src.id || src.addressId}` : `${toMonth}_${src.addressId}`;
          const newRecordRef = doc(db, COLLECTIONS.RECORDS, docId);
          const client = addr ? activeClients.find(c => c.id === addr.clientId) : undefined;
          // O ciclo para o novo mês duplicado será o ciclo atual + 1
          const clientCycle = client ? (client.contractCycle || 1) + 1 : 1;

          const newRecord = {
            id: docId,
            month: toMonth,
            addressId: src.addressId,
            scheduledWeek: options.keepWeeks ? src.scheduledWeek : 1,
            technician1: options.keepTechnicians ? (src.technician1 || '') : '',
            technician2: options.keepTechnicians ? (src.technician2 || '') : '',
            status: MaintenanceStatus.PENDING,
            isPriority: !isDummyTemp && !completedFromIds.has(src.addressId),
            prioritySyncedAt,
            // Limpando campos de execução conforme pedido
            plannedDate: null,
            returnDate: null,
            executionDate: null,
            executedQuantity: 0,
            attachmentUrl: '',
            notes: addr?.notes || (src.notes && src.notes !== 'PRIORIDADE: Pendente do mês anterior' ? src.notes : ''),
            cycle: clientCycle,
            // BLINDAGEM DAS ROTAS DE VIAGEM: Preserva todas as atribuições de rotas e ordenações do mês anterior
            assignedRoute: src.assignedRoute || null,
            temporaryRouteName: src.temporaryRouteName || null,
            isTemporaryRoute: src.isTemporaryRoute || false,
            originalRoute: src.originalRoute || null,
            itineraryOrder: src.itineraryOrder !== undefined ? src.itineraryOrder : null,
            temporaryClient: src.temporaryClient || null,
            temporaryStreet: src.temporaryStreet || null,
            temporaryMachines: src.temporaryMachines || null,
            routeCardId: src.routeCardId || null,
            routeColor: src.routeColor || null,
            routeNotes: src.routeNotes || null
          };
          batch.set(newRecordRef, clean(newRecord), { merge: true });
        });

        await batch.commit();
        totalCreated += chunk.length;
      }

      // Preserva e replica também os planejamentos de rotas mensais (RouteMonthlyPlanning)
      try {
        const [srcPlannings, tgtPlannings] = await Promise.all([
          dataService.getRoutePlannings(fromMonth),
          dataService.getRoutePlannings(toMonth)
        ]);
        const tgtRouteSet = new Set(tgtPlannings.map(p => p.routeName));
        for (const plan of srcPlannings) {
          if (plan.routeName && !tgtRouteSet.has(plan.routeName)) {
            const { id: _oldId, createdAt: _oldCreated, updatedAt: _oldUpdated, ...restPlan } = plan as any;
            await dataService.upsertRoutePlanning({
              ...restPlan,
              month: toMonth,
              plannedDate: '',
              returnDate: '',
              routeStatus: MaintenanceStatus.PENDING,
              routeEstimatedCost: 0,
              routeActualCost: 0,
              routeCostItems: [],
              routeServiceOrdersCount: 0,
              routePreventiveCount: 0,
              routeServicesValue: 0,
              routeCardId: '',
              selectedAddressIds: []
            });
          }
        }
      } catch (pErr) {
        console.error('Error duplicating route monthly plannings:', pErr);
      }

      // Increment contract cycle and update cycle dates for all active clients
      try {
        if (activeClients.length > 0) {
          const clientBatch = writeBatch(db);
          activeClients.forEach(client => {
            const currentCycle = client.contractCycle || 1;
            const newCycle = currentCycle + 1;
            const clientRef = doc(collection(db, COLLECTIONS.CLIENTS), client.id);
            
            const updates: any = { contractCycle: newCycle };
            
            let monthsToAdd = 1;
            if (client.cyclePeriod === 'bimonthly') monthsToAdd = 2;
            else if (client.cyclePeriod === 'quarterly') monthsToAdd = 3;
            
            if (client.cycleMonth) {
              try {
                const parts = client.cycleMonth.split('-');
                if (parts.length === 2) {
                  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, 1);
                  d.setMonth(d.getMonth() + monthsToAdd);
                  const y = d.getFullYear();
                  const m = String(d.getMonth() + 1).padStart(2, '0');
                  updates.cycleMonth = `${y}-${m}`;
                }
              } catch (e) {
                console.error('Error auto-incrementing cycleMonth:', e);
              }
            }

            if (client.cycleStartDate) {
              try {
                const parts = client.cycleStartDate.split('-');
                if (parts.length === 3) {
                  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
                  d.setMonth(d.getMonth() + monthsToAdd);
                  const y = d.getFullYear();
                  const m = String(d.getMonth() + 1).padStart(2, '0');
                  const day = String(d.getDate()).padStart(2, '0');
                  updates.cycleStartDate = `${y}-${m}-${day}`;
                }
              } catch (e) {
                console.error('Error auto-incrementing cycleStartDate:', e);
              }
            }
            
            if (client.cycleEndDate) {
              try {
                const parts = client.cycleEndDate.split('-');
                if (parts.length === 3) {
                  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2]));
                  d.setMonth(d.getMonth() + monthsToAdd);
                  const y = d.getFullYear();
                  const m = String(d.getMonth() + 1).padStart(2, '0');
                  const day = String(d.getDate()).padStart(2, '0');
                  updates.cycleEndDate = `${y}-${m}-${day}`;
                }
              } catch (e) {
                console.error('Error auto-incrementing cycleEndDate:', e);
              }
            }

            if (client.billingMonth) {
              try {
                const parts = client.billingMonth.split('-');
                if (parts.length === 2) {
                  const d = new Date(Number(parts[0]), Number(parts[1]) - 1, 1);
                  d.setMonth(d.getMonth() + monthsToAdd);
                  const y = d.getFullYear();
                  const m = String(d.getMonth() + 1).padStart(2, '0');
                  updates.billingMonth = `${y}-${m}`;
                }
              } catch (e) {
                console.error('Error auto-incrementing billingMonth:', e);
              }
            }

            clientBatch.update(clientRef, updates);
          });
          await clientBatch.commit();
          console.log(`Incremented contract cycles and dates for ${activeClients.length} clients.`);
        }
      } catch (err) {
        console.error('Error incrementing client contract cycles on duplication:', err);
      }

      await historyService.log('batch-replication', 'MaintenanceRecord', 'Replicate', { 
        fromMonth, toMonth, count: totalCreated, options 
      });

      return totalCreated;
    } catch (e: any) {
      console.error('Error duplicating schedule:', e);
      throw e;
    }
  },

  // Service Calls
  async getServiceCalls(clientId?: string): Promise<ServiceCall[]> {
    const cacheKey = clientId ? `service_calls_client_${clientId}` : 'service_calls_all';
    return getCachedData(cacheKey, async () => {
      try {
        let snapshot;
        if (clientId) {
          const q = query(
            collection(db, COLLECTIONS.SERVICE_CALLS),
            where('clientId', '==', clientId)
          );
          snapshot = await getDocs(q);
        } else {
          snapshot = await getDocs(collection(db, COLLECTIONS.SERVICE_CALLS));
        }
        const items = snapshot.docs.map(doc => ({ id: doc.id, ...(doc.data() as any) } as ServiceCall));
        return items.sort((a, b) => {
          const getTime = (val: any) => {
            if (!val) return 0;
            if (typeof val === 'number') return val;
            if (val.seconds) return val.seconds * 1000;
            if (val instanceof Date) return val.getTime();
            if (typeof val === 'string') return new Date(val).getTime();
            return 0;
          };
          return getTime(b.createdAt) - getTime(a.createdAt);
        });
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.SERVICE_CALLS);
        return [];
      }
    });
  },

  subscribeServiceCalls(callback: (calls: ServiceCall[]) => void, clientId?: string): () => void {
    try {
      let q;
      if (clientId) {
        q = query(collection(db, COLLECTIONS.SERVICE_CALLS), where('clientId', '==', clientId));
      } else {
        q = query(collection(db, COLLECTIONS.SERVICE_CALLS));
      }

      return onSnapshot(q, (snapshot) => {
        const items = snapshot.docs.map(doc => ({ id: doc.id, ...(doc.data() as any) } as ServiceCall));
        items.sort((a, b) => {
          const getTime = (val: any) => {
            if (!val) return 0;
            if (typeof val === 'number') return val;
            if (val.seconds) return val.seconds * 1000;
            if (val instanceof Date) return val.getTime();
            if (typeof val === 'string') return new Date(val).getTime();
            return 0;
          };
          return getTime(b.createdAt) - getTime(a.createdAt);
        });
        clearCache('service_calls_');
        callback(items);
      }, (error) => {
        console.warn('Erro na assinatura em tempo real de chamados:', error);
      });
    } catch (err) {
      console.error('Falha ao inicializar listener de chamados:', err);
      return () => {};
    }
  },

  async addServiceCall(call: Omit<ServiceCall, 'id'>) {
    try {
      if (call.addressId && !call.linkedServiceOrderId) {
        const existingCalls = await dataService.getServiceCalls(call.clientId);
        const hasActiveOpenCall = existingCalls.some(c => {
          if (!c || !c.addressId) return false;
          // Chamados de oficina gerados automaticamente por uma O.S. não bloqueiam abertura de chamados comuns no mesmo endereço
          if (c.linkedServiceOrderId && c.isWorkshop) return false;
          if (String(c.addressId).trim() !== String(call.addressId).trim()) return false;
          const st = String(c.status || '').toLowerCase();
          const isResolved = st === 'resolved' || st === 'cancelled' || st === 'resolvido' || st === 'cancelado' || st === ServiceCallStatus.RESOLVED || st === ServiceCallStatus.CANCELLED;
          return !isResolved;
        });
        if (hasActiveOpenCall) {
          throw new Error('Este endereço já possui um chamado em aberto no sistema. Conclua o chamado existente antes de cadastrar um novo.');
        }
      }

      const docRef = await addDoc(collection(db, COLLECTIONS.SERVICE_CALLS), {
        ...call,
        createdAt: serverTimestamp()
      });
      await historyService.log(docRef.id, 'ServiceCall', 'Create', call);
      clearCache('service_calls_');
      void this.syncActivePublicCallsShareIfExists();
      return docRef;
    } catch (e) {
      handleFirestoreError(e, OperationType.CREATE, COLLECTIONS.SERVICE_CALLS);
    }
  },

  async updateServiceCall(id: string, data: Partial<ServiceCall>, options?: { skipWorkshopOrderSync?: boolean }) {
    try {
      const updateData: any = { ...data };
      if (data.status === 'resolved' && !data.resolvedAt) {
        updateData.resolvedAt = Timestamp.now();
      }
      await updateDoc(doc(db, COLLECTIONS.SERVICE_CALLS, id), updateData);
      await historyService.log(id, 'ServiceCall', 'Update', data);
      clearCache('service_calls_');

      // Sincronização em via dupla (Chamado -> O.S.):
      // Ao concluir/cancelar ou desmarcar OFICINA no chamado vinculado, desmarca OFICINA na O.S. correspondente.
      // Ao reabrir o chamado vinculado com OFICINA ativo, reativa OFICINA na O.S. correspondente.
      if (!options?.skipWorkshopOrderSync && (data.status !== undefined || data.isWorkshop !== undefined)) {
        try {
          const callSnap = await getDoc(doc(db, COLLECTIONS.SERVICE_CALLS, id));
          if (callSnap.exists()) {
            const callData = callSnap.data() as ServiceCall;
            if (callData?.linkedServiceOrderId) {
              const effStatus = String(data.status ?? callData.status ?? '').toLowerCase();
              const effIsWorkshop = data.isWorkshop !== undefined ? Boolean(data.isWorkshop) : Boolean(callData.isWorkshop);
              const isClosed =
                effStatus === 'resolved' ||
                effStatus === 'cancelled' ||
                effStatus === 'resolvido' ||
                effStatus === 'cancelado' ||
                effStatus === ServiceCallStatus.RESOLVED ||
                effStatus === ServiceCallStatus.CANCELLED;

              if (isClosed || !effIsWorkshop) {
                await this.updateServiceOrder(
                  callData.linkedServiceOrderId,
                  { isWorkshop: false },
                  { skipWorkshopSync: true }
                );
              } else {
                await this.updateServiceOrder(
                  callData.linkedServiceOrderId,
                  { isWorkshop: true },
                  { skipWorkshopSync: true }
                );
              }
            }
          }
        } catch (syncErr) {
          console.warn(`[updateServiceCall] Falha ao sincronizar status OFICINA na O.S. vinculada ao chamado ${id}:`, syncErr);
        }
      }
      void this.syncActivePublicCallsShareIfExists();
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.SERVICE_CALLS}/${id}`);
    }
  },

  async deleteServiceCall(id: string) {
    try {
      // Se o chamado excluído estava vinculado a uma O.S. de oficina, limpa o vínculo e desmarca isWorkshop na O.S.
      try {
        const callSnap = await getDoc(doc(db, COLLECTIONS.SERVICE_CALLS, id));
        if (callSnap.exists()) {
          const callData = callSnap.data() as ServiceCall;
          if (callData?.linkedServiceOrderId) {
            await updateDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, callData.linkedServiceOrderId), {
              isWorkshop: false,
              linkedWorkshopCallId: deleteField(),
              updatedAt: serverTimestamp()
            });
            clearCache('service_orders_');
          }
        }
      } catch (unlinkErr) {
        console.warn(`[deleteServiceCall] Não foi possível desvincular O.S. do chamado ${id}:`, unlinkErr);
      }

      await deleteDoc(doc(db, COLLECTIONS.SERVICE_CALLS, id));
      await historyService.log(id, 'ServiceCall', 'Delete', { message: 'Chamado removido' });
      clearCache('service_calls_');
      void this.syncActivePublicCallsShareIfExists();
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `${COLLECTIONS.SERVICE_CALLS}/${id}`);
    }
  },

  // Vincula ou desvincula manualmente um Chamado a uma O.S. existente (sincronizando os dois lados)
  async linkServiceCallToOrder(
    callId: string,
    targetOrder: { id: string; osNumber?: string } | null,
    options?: { previousOrderId?: string; isWorkshop?: boolean; callStatus?: ServiceCallStatus }
  ) {
    try {
      const prevOrderId = options?.previousOrderId;

      // 1. Se havia outra O.S. vinculada anteriormente, remove o vínculo antigo nela
      if (prevOrderId && prevOrderId !== targetOrder?.id) {
        try {
          await updateDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, prevOrderId), {
            linkedWorkshopCallId: deleteField(),
            updatedAt: serverTimestamp()
          });
        } catch (err) {
          console.warn(`[linkServiceCallToOrder] Não foi possível desvincular a O.S. anterior ${prevOrderId}:`, err);
        }
      }

      if (targetOrder && targetOrder.id) {
        const displayOsNumber =
          targetOrder.osNumber && targetOrder.osNumber !== '00000'
            ? targetOrder.osNumber
            : targetOrder.id;

        // 2. Grava vínculo no Chamado
        await updateDoc(doc(db, COLLECTIONS.SERVICE_CALLS, callId), {
          linkedServiceOrderId: targetOrder.id,
          linkedOsNumber: displayOsNumber
        });

        // 3. Grava vínculo reverso na O.S. (e mantém isWorkshop alinhado se for um chamado de oficina ativo)
        const st = String(options?.callStatus || '').toLowerCase();
        const isCallActive =
          st !== 'resolved' &&
          st !== 'cancelled' &&
          st !== 'resolvido' &&
          st !== 'cancelado' &&
          st !== ServiceCallStatus.RESOLVED &&
          st !== ServiceCallStatus.CANCELLED;

        const osPatch: Record<string, any> = {
          linkedWorkshopCallId: callId,
          updatedAt: serverTimestamp()
        };
        if (options?.isWorkshop && isCallActive) {
          osPatch.isWorkshop = true;
        }

        await updateDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, targetOrder.id), osPatch);

        await historyService.log(callId, 'ServiceCall', 'Update', {
          linkedServiceOrderId: targetOrder.id,
          linkedOsNumber: displayOsNumber,
          actionDetails: `Chamado vinculado manualmente à O.S. #${displayOsNumber}`
        });
      } else {
        // Desvincular completamente do Chamado
        await updateDoc(doc(db, COLLECTIONS.SERVICE_CALLS, callId), {
          linkedServiceOrderId: deleteField(),
          linkedOsNumber: deleteField()
        });
        await historyService.log(callId, 'ServiceCall', 'Update', {
          actionDetails: 'Vínculo com Ordem de Serviço removido manualmente'
        });
      }

      clearCache('service_calls_');
      clearCache('service_orders_');
      void this.syncActivePublicCallsShareIfExists();
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.SERVICE_CALLS}/${callId}`);
      throw e;
    }
  },

  // Painel Externo de Chamados para a Diretoria (Somente Leitura via Token Secreto)
  async getActivePublicCallsShare(): Promise<PublicCallsShareBoard | null> {
    try {
      const snapshot = await getDocs(collection(db, COLLECTIONS.PUBLIC_CALLS_SHARES), 25000, true);
      if (snapshot.empty) return null;
      const sorted = snapshot.docs
        .map(docSnap => ({ token: docSnap.id, ...(docSnap.data() as any) } as PublicCallsShareBoard))
        .sort((a, b) => {
          const tA = Date.parse(a.updatedAtIso || toIsoTimestamp(a.updatedAt)) || 0;
          const tB = Date.parse(b.updatedAtIso || toIsoTimestamp(b.updatedAt)) || 0;
          return tB - tA;
        });
      return sorted[0] || null;
    } catch (e) {
      console.warn('[getActivePublicCallsShare] Não foi possível consultar link compartilhado:', e);
      return null;
    }
  },

  async createOrSyncPublicCallsShare(options?: {
    token?: string;
    enabled?: boolean;
    title?: string;
    updatedByName?: string;
    calls?: ServiceCall[];
    addresses?: Address[];
    clients?: Client[];
    routeConfigs?: RouteConfiguration[];
  }): Promise<PublicCallsShareBoard> {
    const existing = options?.token ? null : await this.getActivePublicCallsShare();
    const targetToken = options?.token || existing?.token || generateSecureShareToken(36);
    const enabled = options?.enabled !== undefined ? options.enabled : (existing?.enabled ?? true);

    const fetchFreshServiceCalls = async (): Promise<ServiceCall[]> => {
      clearCache('service_calls_');
      const snapshot = await getDocs(collection(db, COLLECTIONS.SERVICE_CALLS), 25000, true);
      return snapshot.docs.map((docSnap: any) => ({ id: docSnap.id, ...(docSnap.data() as any) } as ServiceCall));
    };

    const [calls, addresses, clients, routeConfigs] = await Promise.all([
      options?.calls ? Promise.resolve(options.calls) : fetchFreshServiceCalls(),
      options?.addresses ? Promise.resolve(options.addresses) : this.getAddresses(),
      options?.clients ? Promise.resolve(options.clients) : this.getClients(),
      options?.routeConfigs ? Promise.resolve(options.routeConfigs) : this.getRouteConfigs()
    ]);

    const payload = buildPublicCallsShareDocument(calls, addresses, clients, routeConfigs, {
      enabled,
      title: options?.title || existing?.title || 'Painel de Chamados - Le Frio',
      updatedByName: options?.updatedByName
    });

    await setDoc(doc(db, COLLECTIONS.PUBLIC_CALLS_SHARES, targetToken), payload);

    return {
      token: targetToken,
      ...(payload as Omit<PublicCallsShareBoard, 'token'>)
    };
  },

  async togglePublicCallsShare(
    token: string,
    enabled: boolean,
    context?: {
      updatedByName?: string;
      calls?: ServiceCall[];
      addresses?: Address[];
      clients?: Client[];
      routeConfigs?: RouteConfiguration[];
    }
  ): Promise<PublicCallsShareBoard> {
    return this.createOrSyncPublicCallsShare({
      token,
      enabled,
      updatedByName: context?.updatedByName,
      calls: context?.calls,
      addresses: context?.addresses,
      clients: context?.clients,
      routeConfigs: context?.routeConfigs
    });
  },

  async regeneratePublicCallsShare(
    oldToken: string | null,
    context?: {
      updatedByName?: string;
      calls?: ServiceCall[];
      addresses?: Address[];
      clients?: Client[];
      routeConfigs?: RouteConfiguration[];
    }
  ): Promise<PublicCallsShareBoard> {
    const newToken = generateSecureShareToken(36);
    const created = await this.createOrSyncPublicCallsShare({
      token: newToken,
      enabled: true,
      updatedByName: context?.updatedByName,
      calls: context?.calls,
      addresses: context?.addresses,
      clients: context?.clients,
      routeConfigs: context?.routeConfigs
    });

    if (oldToken && oldToken !== newToken) {
      try {
        await deleteDoc(doc(db, COLLECTIONS.PUBLIC_CALLS_SHARES, oldToken));
      } catch (err) {
        console.warn('[regeneratePublicCallsShare] Falha ao remover token anterior:', err);
      }
    }

    return created;
  },

  async syncActivePublicCallsShareIfExists(context?: {
    calls?: ServiceCall[];
    addresses?: Address[];
    clients?: Client[];
    routeConfigs?: RouteConfiguration[];
    updatedByName?: string;
  }): Promise<boolean> {
    try {
      if (!auth.currentUser) return false;
      const existing = await this.getActivePublicCallsShare();
      if (!existing?.token) return false;
      await this.createOrSyncPublicCallsShare({
        token: existing.token,
        enabled: existing.enabled,
        title: existing.title,
        updatedByName: context?.updatedByName || existing.updatedByName,
        calls: context?.calls,
        addresses: context?.addresses,
        clients: context?.clients,
        routeConfigs: context?.routeConfigs
      });
      return true;
    } catch (err: any) {
      const code = String(err?.code || '').toLowerCase();
      if (code !== 'permission-denied') {
        console.warn('[syncActivePublicCallsShareIfExists] Falha ao sincronizar painel externo:', err);
      }
      return false;
    }
  },

  async getPublicCallsShareByToken(token: string, forceServer: boolean = true): Promise<PublicCallsShareBoard | null> {
    const cleanToken = String(token || '').trim();
    if (!cleanToken || cleanToken.length < 24 || cleanToken.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(cleanToken)) {
      return null;
    }
    const docRef = doc(db, COLLECTIONS.PUBLIC_CALLS_SHARES, cleanToken);
    let snap;
    if (forceServer && !isClientOffline()) {
      try {
        snap = await fetchWithTimeout(getDocFromServer(docRef), 15000, 'Firestore getDocFromServer timeout');
      } catch (err: any) {
        if (String(err?.code || '').toLowerCase() === 'permission-denied') throw err;
        snap = await firestoreGetDoc(docRef);
      }
    } else {
      snap = await firestoreGetDoc(docRef);
    }
    if (!snap.exists()) return null;
    const data = snap.data() as any;
    if (!data?.enabled) return null;
    return { token: snap.id, ...data } as PublicCallsShareBoard;
  },

  subscribePublicCallsShareByToken(
    token: string,
    onData: (board: PublicCallsShareBoard | null) => void,
    onError?: (err: any) => void
  ): () => void {
    const cleanToken = String(token || '').trim();
    if (!cleanToken || cleanToken.length < 24 || cleanToken.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(cleanToken)) {
      onData(null);
      return () => {};
    }
    return onSnapshot(
      doc(db, COLLECTIONS.PUBLIC_CALLS_SHARES, cleanToken),
      (snap) => {
        if (!snap.exists()) {
          onData(null);
          return;
        }
        const data = snap.data() as any;
        if (!data?.enabled) {
          onData(null);
          return;
        }
        onData({ token: snap.id, ...data } as PublicCallsShareBoard);
      },
      (err) => {
        if (onError) onError(err);
      }
    );
  },

  // Technical Reports (Laudos Técnicos vinculados a O.S.)
  buildTechnicalReportId(serviceOrderId: string): string {
    const clean = String(serviceOrderId || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
    return `LAUDO_${clean}`.slice(0, 155);
  },

  async getTechnicalReports(clientId?: string): Promise<TechnicalReport[]> {
    try {
      const colRef = collection(db, COLLECTIONS.TECHNICAL_REPORTS);
      const q = clientId ? query(colRef, where('clientId', '==', clientId)) : query(colRef);
      const snapshot = await firestoreGetDocs(q);
      const items = snapshot.docs.map((d) => ({ id: d.id, ...(d.data() as any) } as TechnicalReport));
      const toTime = (val: any): number => {
        if (!val) return 0;
        if (typeof val === 'object' && typeof val.seconds === 'number') return val.seconds * 1000;
        if (typeof val === 'object' && typeof val._seconds === 'number') return val._seconds * 1000;
        if (typeof val === 'number') return val;
        const parsed = Date.parse(String(val));
        return Number.isNaN(parsed) ? 0 : parsed;
      };
      return items.sort((a, b) => {
        const diffUpdated = toTime(b.updatedAt) - toTime(a.updatedAt);
        if (diffUpdated !== 0) return diffUpdated;
        const diffIssue = String(b.issueDate || '').localeCompare(String(a.issueDate || ''));
        if (diffIssue !== 0) return diffIssue;
        return toTime(b.createdAt) - toTime(a.createdAt);
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, COLLECTIONS.TECHNICAL_REPORTS);
      return [];
    }
  },

  async getTechnicalReportByOrderId(serviceOrderId: string): Promise<TechnicalReport | null> {
    if (!serviceOrderId) return null;
    try {
      const reportId = this.buildTechnicalReportId(serviceOrderId);
      const docRef = doc(db, COLLECTIONS.TECHNICAL_REPORTS, reportId);
      const snap = await firestoreGetDoc(docRef);
      if (snap.exists()) {
        return { id: snap.id, ...(snap.data() as any) } as TechnicalReport;
      }
      return null;
    } catch (error) {
      handleFirestoreError(error, OperationType.GET, COLLECTIONS.TECHNICAL_REPORTS);
      return null;
    }
  },

  async saveTechnicalReport(
    report: Omit<TechnicalReport, 'id' | 'createdAt' | 'updatedAt'> & { id?: string; createdAt?: any },
    userName: string = 'Administrador'
  ): Promise<TechnicalReport> {
    const cleanOrderId = String(report.serviceOrderId || '').trim();
    if (!cleanOrderId) {
      throw new Error('ID da Ordem de Serviço é obrigatório para salvar o laudo.');
    }
    const reportId = (report.id && /^[a-zA-Z0-9_-]{1,160}$/.test(report.id))
      ? report.id
      : this.buildTechnicalReportId(cleanOrderId);

    const clamp = (val: any, max: number): string => String(val ?? '').trim().slice(0, max);
    const setOpt = (obj: Record<string, any>, key: string, val: any, max: number) => {
      if (val === undefined || val === null) return;
      const s = String(val).trim();
      if (s.length > 0) {
        obj[key] = s.slice(0, max);
      }
    };

    const sanitizedPhotos: TechnicalReportPhoto[] = (Array.isArray(report.photos) ? report.photos : [])
      .filter((p) => p && typeof p.url === 'string' && p.url.trim().length > 0)
      .slice(0, 8)
      .map((p) => {
        const caption = String(p.caption || '').trim().slice(0, 200);
        return caption ? { url: p.url.trim(), caption } : { url: p.url.trim() };
      });

    const payload: Record<string, any> = {
      serviceOrderId: cleanOrderId.slice(0, 128),
      osNumber: (clamp(report.osNumber, 64) || cleanOrderId.slice(0, 64)),
      clientId: (clamp(report.clientId, 128) || 'SEM_CLIENTE'),
      clientName: (clamp(report.clientName, 200) || 'CLIENTE NÃO INFORMADO'),
      addressLabel: clamp(report.addressLabel, 300),
      defectPresented: clamp(report.defectPresented, 4000),
      inspectionPerformed: clamp(report.inspectionPerformed, 4000),
      recommendedSolution: clamp(report.recommendedSolution, 4000),
      issueDate: clamp(report.issueDate, 32) || format(new Date(), 'yyyy-MM-dd'),
      photos: sanitizedPhotos,
      technicianNames: clamp(report.technicianNames, 240),
      coordinatorName: clamp(report.coordinatorName, 160),
      updatedAt: serverTimestamp()
    };

    setOpt(payload, 'externalOs', report.externalOs, 64);
    setOpt(payload, 'serviceCompany', report.serviceCompany, 64);
    setOpt(payload, 'clientCnpj', report.clientCnpj, 40);
    setOpt(payload, 'addressId', report.addressId, 128);
    setOpt(payload, 'equipmentId', report.equipmentId, 128);
    setOpt(payload, 'equipmentName', report.equipmentName, 160);
    setOpt(payload, 'equipmentBrand', report.equipmentBrand, 120);
    setOpt(payload, 'equipmentBtus', report.equipmentBtus, 64);
    setOpt(payload, 'equipmentSector', report.equipmentSector, 160);
    setOpt(payload, 'equipmentPatrimony', report.equipmentPatrimony, 80);
    setOpt(payload, 'verdict', report.verdict, 200);
    setOpt(payload, 'techSignature', report.techSignature, 200000);
    setOpt(payload, 'authenticatedTeam', report.authenticatedTeam, 500);
    setOpt(payload, 'clientRepresentative', report.clientRepresentative, 160);
    setOpt(payload, 'clientRepresentativeMatricula', report.clientRepresentativeMatricula, 80);
    setOpt(payload, 'clientRepresentativeRole', report.clientRepresentativeRole, 120);
    setOpt(payload, 'clientSignature', report.clientSignature, 200000);
    setOpt(payload, 'clientSignatureDate', report.clientSignatureDate, 64);
    setOpt(payload, 'coordinatorRole', report.coordinatorRole, 120);
    setOpt(payload, 'coordinatorSignature', report.coordinatorSignature, 200000);
    setOpt(payload, 'engineerName', report.engineerName, 160);
    setOpt(payload, 'engineerTitle', report.engineerTitle, 120);
    setOpt(payload, 'engineerCrea', report.engineerCrea, 80);
    setOpt(payload, 'createdByName', report.createdByName || userName, 120);

    if (report.createdAt) {
      payload.createdAt = report.createdAt;
    } else {
      payload.createdAt = new Date().toISOString();
    }

    const docRef = doc(db, COLLECTIONS.TECHNICAL_REPORTS, reportId);
    try {
      await setDoc(docRef, payload);

      // Marca na O.S. vinculada que já existe laudo técnico salvo (sem alterar descrição, diagnóstico ou solução da O.S.)
      try {
        await updateDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, cleanOrderId), {
          hasTechnicalReport: true,
          technicalReportId: reportId,
          updatedAt: serverTimestamp()
        });
      } catch (osFlagErr) {
        console.warn('[TechnicalReport] Não foi possível marcar hasTechnicalReport na O.S.:', osFlagErr);
      }

      historyService.log(
        reportId,
        'technicalReport',
        'update',
        { summary: `Laudo técnico da O.S. #${payload.osNumber} (${payload.clientName}) salvo.` },
        userName
      ).catch(() => {});

      return {
        id: reportId,
        ...payload,
        updatedAt: new Date().toISOString()
      } as TechnicalReport;
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `${COLLECTIONS.TECHNICAL_REPORTS}/${reportId}`);
      throw error;
    }
  },

  async deleteTechnicalReport(reportId: string, serviceOrderId?: string, userName: string = 'Administrador'): Promise<void> {
    if (!reportId) return;
    try {
      await deleteDoc(doc(db, COLLECTIONS.TECHNICAL_REPORTS, reportId));
      if (serviceOrderId) {
        try {
          await updateDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, serviceOrderId), {
            hasTechnicalReport: false,
            technicalReportId: deleteField(),
            updatedAt: serverTimestamp()
          });
        } catch (osFlagErr) {
          console.warn('[TechnicalReport] Não foi possível remover flag hasTechnicalReport da O.S.:', osFlagErr);
        }
      }
      historyService.log(
        reportId,
        'technicalReport',
        'delete',
        { summary: `Laudo técnico ${reportId} excluído.` },
        userName
      ).catch(() => {});
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `${COLLECTIONS.TECHNICAL_REPORTS}/${reportId}`);
      throw error;
    }
  },

  // Adjustments (Bonuses & Penalties)
  async getAdjustments(technicianName: string, month: string): Promise<Adjustment[]> {
    try {
      const q = query(
        collection(db, COLLECTIONS.ADJUSTMENTS),
        where('technicianName', '==', technicianName),
        where('month', '==', month)
      );
      const snapshot = await getDocs(q);
      const items = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Adjustment));
      return items.sort((a, b) => {
        const timeA = new Date(a.createdAt || 0).getTime();
        const timeB = new Date(b.createdAt || 0).getTime();
        return timeA - timeB;
      });
    } catch (e) {
      console.error('Error fetching adjustments:', e);
      return [];
    }
  },

  async addAdjustment(adjustment: Omit<Adjustment, 'id'>) {
    try {
      const docRef = await addDoc(collection(db, COLLECTIONS.ADJUSTMENTS), {
        ...adjustment,
        createdAt: new Date().toISOString()
      });
      return { id: docRef.id, ...adjustment };
    } catch (e) {
      console.error('Error adding adjustment:', e);
      throw e;
    }
  },

  async deleteAdjustment(id: string) {
    try {
      await deleteDoc(doc(db, COLLECTIONS.ADJUSTMENTS, id));
    } catch (e) {
      console.error('Error deleting adjustment:', e);
      throw e;
    }
  },

  // User Profiles & Preferences
  async updateUserProfile(uid: string, data: Partial<UserProfile>) {
    try {
      const docRef = doc(db, COLLECTIONS.USERS, uid);
      await updateDoc(docRef, clean(data));
    } catch (e) {
      console.error('Error updating user profile:', e);
      throw e;
    }
  },

  // Notifications
  async getNotifications(userId: string): Promise<NotificationItem[]> {
    try {
      const q = query(
        collection(db, COLLECTIONS.NOTIFICATIONS),
        where('userId', '==', userId),
        orderBy('createdAt', 'desc')
      );
      const snapshot = await getDocs(q);
      return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as NotificationItem));
    } catch (e) {
      console.error('Error fetching notifications:', e);
      return [];
    }
  },

  subscribeNotifications(
    userId: string,
    callback: (notifications: NotificationItem[], meta?: { fromCache: boolean }) => void
  ) {
    const q = query(
      collection(db, COLLECTIONS.NOTIFICATIONS),
      where('userId', '==', userId),
      orderBy('createdAt', 'desc')
    );
    return onSnapshot(q, (snapshot) => {
      const items = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as NotificationItem));
      callback(items, { fromCache: snapshot.metadata.fromCache });
    }, (error) => {
      console.error('Error in notifications subscription:', error);
    });
  },

  async markNotificationAsRead(id: string) {
    try {
      await updateDoc(doc(db, COLLECTIONS.NOTIFICATIONS, id), { read: true });
    } catch (e) {
      console.error('Error marking notification as read:', e);
    }
  },

  async deleteNotification(id: string) {
    try {
      await deleteDoc(doc(db, COLLECTIONS.NOTIFICATIONS, id));
    } catch (e) {
      console.error('Error deleting notification:', e);
    }
  },

  async sendDeviceNotification(
    type: 'tech_start' | 'tech_finish',
    title: string,
    content: string,
    recordId?: string
  ) {
    try {
      // 1. Fetch all users from database
      const usersSnapshot = await getDocs(collection(db, COLLECTIONS.USERS));
      const users = usersSnapshot.docs.map(doc => ({ uid: doc.id, ...doc.data() } as UserProfile));

      // 2. Filter users with administrative or support roles
      const adminUsers = users.filter(u => 
        u.role === UserRole.ADMIN || 
        u.role === UserRole.SUPPORT || 
        u.role === UserRole.ASSISTANT
      );

      // 3. Add notification for each user
      const promises = adminUsers.map(u => 
        addDoc(collection(db, COLLECTIONS.NOTIFICATIONS), {
          userId: u.uid,
          title,
          content,
          type,
          recordId: recordId || '',
          read: false,
          createdAt: serverTimestamp()
        })
      );
      await Promise.all(promises);
    } catch (e) {
      console.error('Error sending device notification:', e);
    }
  },

  async sendOSAttendedNotification(order: ServiceOrder) {
    try {
      const orderAny = order as any;
      const looksLikeFirestoreId = (val?: string): boolean => {
        if (!val) return false;
        const t = val.trim();
        return /^[a-zA-Z0-9]{16,28}$/.test(t) && /[a-zA-Z]/.test(t) && /[0-9]/.test(t);
      };

      let techName = '';
      let isOpenedByAdmin = false;

      // 1. Prioriza campos explícitos com o nome real do técnico (enviados pelo app Android e sistema web)
      const explicitName = (orderAny.technicianName || orderAny.technician1 || '').toString().trim();
      if (explicitName && !isStaffName(explicitName) && !looksLikeFirestoreId(explicitName)) {
        techName = explicitName.toUpperCase();
      }

      // 2. Se não veio nome explícito, verifica technicianId (resolvendo no cadastro se for ID do Firestore)
      if (!techName && order.technicianId) {
        const rawTechId = order.technicianId.trim();
        if (looksLikeFirestoreId(rawTechId)) {
          try {
            const techSnap = await getDoc(doc(db, COLLECTIONS.TECHNICIANS, rawTechId));
            if (techSnap.exists()) {
              const resolvedName = (techSnap.data()?.name || '').toString().trim();
              if (resolvedName && !isStaffName(resolvedName)) {
                techName = resolvedName.toUpperCase();
              }
            }
          } catch {
            // fallback para próximas etapas abaixo
          }
        } else if (!isStaffName(rawTechId)) {
          techName = rawTechId.toUpperCase();
        }
      }

      // 3. Tenta extrair da equipe autenticada (formato PWA ou App Android)
      if (!techName && order.authenticatedTeam) {
        const pwaMatch = order.authenticatedTeam.match(/Técnico:\s*([^/]+)/i);
        const appMatch = order.authenticatedTeam.match(/APP:\s*\d{2}\/\d{2}\/\d{4},?\s*\d{2}:\d{2}(?::\d{2})?\s+([^)]+)\)/i);
        const extracted = (pwaMatch?.[1] || appMatch?.[1] || '').trim();
        if (extracted && !isStaffName(extracted) && !looksLikeFirestoreId(extracted)) {
          techName = extracted.toUpperCase();
        }
      }

      // 4. Se openedBy não for staff/admin nem ID, usa openedBy
      if (!techName && order.openedBy && !isStaffName(order.openedBy) && !looksLikeFirestoreId(order.openedBy)) {
        techName = order.openedBy.trim().toUpperCase();
      }

      // 5. Se foi gerado pelo administrativo / escritório
      if (!techName) {
        isOpenedByAdmin = true;
        techName = (order.openedBy && order.openedBy.toUpperCase() !== 'ADMIN' && order.openedBy.toUpperCase() !== 'ADMINISTRATIVO' && !looksLikeFirestoreId(order.openedBy)) 
          ? order.openedBy.trim().toUpperCase() 
          : 'Escritório';
      }

      let addressStr = '';
      let clientName = order.clientName || '';
      if (order.addressId && !clientName) {
        try {
          const addrSnap = await getDoc(doc(db, COLLECTIONS.ADDRESSES, order.addressId));
          if (addrSnap.exists()) {
            const addrData = addrSnap.data();
            addressStr = `${addrData.street || ''}, ${addrData.number || 'S/N'}`.trim();
            if (addrData.clientId) {
              const clientSnap = await getDoc(doc(db, COLLECTIONS.CLIENTS, addrData.clientId));
              if (clientSnap.exists()) {
                clientName = clientSnap.data().name || '';
              }
            }
          }
        } catch {
          // fallback
        }
      }

      const osCode = order.osNumber || order.id || '';
      const title = `Atendimento de Ordem de Serviço`;
      const detailInfo = clientName ? ` no cliente ${clientName}` : (addressStr ? ` (${addressStr})` : '');

      let content = '';
      if (isOpenedByAdmin) {
        content = `Nova ordem de serviço #${osCode} gerada pelo administrativo (${techName})${detailInfo}.`;
      } else {
        content = `O técnico ${techName} acabou de atender uma nova ordem de serviço #${osCode}${detailInfo}.`;
      }

      const usersSnapshot = await getDocs(collection(db, COLLECTIONS.USERS));
      const users = usersSnapshot.docs.map(doc => ({ uid: doc.id, ...doc.data() } as UserProfile));

      const adminUsers = users.filter(u => 
        u.role === UserRole.ADMIN || 
        u.role === UserRole.SUPPORT || 
        u.role === UserRole.ASSISTANT ||
        u.role === UserRole.MANAGER
      );

      const promises = adminUsers.map(async (u) => {
        const prefs = u.notificationPreferences || {};
        if (prefs.notifyOSAttended !== false) {
          await addDoc(collection(db, COLLECTIONS.NOTIFICATIONS), {
            userId: u.uid,
            title,
            content,
            type: 'os_attended',
            callId: order.id,
            recordId: order.id,
            read: false,
            createdAt: serverTimestamp()
          });
        }
      });

      await Promise.all(promises);
    } catch (e) {
      console.error('Error sending OS attended notification:', e);
    }
  },

  async sendNotificationToAllAllowed(
    type: 'new_call' | 'new_comment' | 'call_resolved',
    title: string,
    content: string,
    callId: string,
    senderUid: string
  ) {
    try {
      // 1. Fetch all users from database
      const usersSnapshot = await getDocs(collection(db, COLLECTIONS.USERS));
      const users = usersSnapshot.docs.map(doc => ({ uid: doc.id, ...doc.data() } as UserProfile));

      // 2. Iterate and create a notification document in the database for each matching user
      const promises = users.map(async (u) => {
        // Skip the sender of the trigger action
        if (u.uid === senderUid) return;

        // Default preferences: enabled if not explicitly disabled
        const prefs = u.notificationPreferences || {
          notifyNewCall: true,
          notifyNewComment: true,
          notifyCallResolved: true
        };

        let shouldNotify = false;
        if (type === 'new_call' && prefs.notifyNewCall !== false) shouldNotify = true;
        if (type === 'new_comment' && prefs.notifyNewComment !== false) shouldNotify = true;
        if (type === 'call_resolved' && prefs.notifyCallResolved !== false) shouldNotify = true;

        if (shouldNotify) {
          await addDoc(collection(db, COLLECTIONS.NOTIFICATIONS), {
            userId: u.uid,
            title,
            content,
            type,
            callId,
            read: false,
            createdAt: serverTimestamp()
          });
        }
      });

      await Promise.all(promises);
    } catch (e) {
      console.error('Error sending preference-based notifications:', e);
    }
  },

  async sendTaskNotification(
    type: 'task_assigned' | 'task_comment' | 'task_attachment',
    title: string,
    content: string,
    taskId: string,
    recipientUids: string[],
    senderUid: string
  ) {
    try {
      const usersSnapshot = await getDocs(collection(db, COLLECTIONS.USERS));
      const users = usersSnapshot.docs.map(doc => ({ uid: doc.id, ...doc.data() } as UserProfile));

      const promises = recipientUids.map(async (uid) => {
        if (uid === senderUid) return;

        const u = users.find(user => user.uid === uid);
        const prefs = u?.notificationPreferences || {
          notifyTaskAssigned: true,
          notifyTaskComment: true,
          notifyTaskAttachment: true
        };

        let shouldNotify = false;
        if (type === 'task_assigned' && prefs.notifyTaskAssigned !== false) shouldNotify = true;
        if (type === 'task_comment' && prefs.notifyTaskComment !== false) shouldNotify = true;
        if (type === 'task_attachment' && prefs.notifyTaskAttachment !== false) shouldNotify = true;

        if (shouldNotify) {
          await addDoc(collection(db, COLLECTIONS.NOTIFICATIONS), {
            userId: uid,
            title,
            content,
            type,
            taskId,
            read: false,
            createdAt: serverTimestamp()
          });
        }
      });
      await Promise.all(promises);
    } catch (e) {
      console.error('Error sending task notification:', e);
    }
  },

  // Tasks (Gestão de Tarefas)
  async getTasks(): Promise<Task[]> {
    return getCachedData('tasks_all', async () => {
      try {
        const q = query(collection(db, COLLECTIONS.TASKS), orderBy('createdAt', 'desc'));
        const snapshot = await getDocs(q);
        return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as unknown as Task));
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.TASKS);
        return [];
      }
    });
  },

  async addTask(task: Omit<Task, 'id' | 'createdAt'>) {
    try {
      const cleanedTask = clean(task);
      const docRef = await addDoc(collection(db, COLLECTIONS.TASKS), {
        ...cleanedTask,
        createdAt: serverTimestamp()
      });
      await historyService.log(docRef.id, 'Task', 'Create', cleanedTask);
      clearCache('tasks_all');
      return docRef.id;
    } catch (e) {
      handleFirestoreError(e, OperationType.CREATE, COLLECTIONS.TASKS);
      return null;
    }
  },

  async updateTask(id: string, data: Partial<Task>) {
    try {
      await updateDoc(doc(db, COLLECTIONS.TASKS, id), {
        ...clean(data),
        updatedAt: serverTimestamp()
      });
      await historyService.log(id, 'Task', 'Update', data);
      clearCache('tasks_all');
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.TASKS}/${id}`);
    }
  },

  async deleteTask(id: string) {
    try {
      await deleteDoc(doc(db, COLLECTIONS.TASKS, id));
      await historyService.log(id, 'Task', 'Delete', { message: 'Tarefa excluída' });
      clearCache('tasks_all');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `${COLLECTIONS.TASKS}/${id}`);
    }
  },

  async getUsers(): Promise<UserProfile[]> {
    try {
      const snapshot = await getDocs(collection(db, COLLECTIONS.USERS));
      return snapshot.docs.map(doc => {
        const data = doc.data() as any;
        return {
          uid: doc.id,
          ...data,
          name: data.name || data.displayName || data.email?.split('@')[0] || 'Usuário Sem Nome'
        } as UserProfile;
      });
    } catch (e) {
      handleFirestoreError(e, OperationType.LIST, COLLECTIONS.USERS);
      return [];
    }
  },

  async getDeviceSettings(): Promise<DeviceSettings> {
    return getCachedData('device_settings', async () => {
      try {
        const docRef = doc(db, 'settings', 'device');
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          return { id: docSnap.id, ...docSnap.data() } as DeviceSettings;
        }
        return {
          shortcutText: 'Atendimento',
          expirationDays: 30,
          startTriggerEnabled: false,
          finishTriggerEnabled: false,
          notifiedTechnicians: []
        };
      } catch (e) {
        console.error('Error fetching device settings:', e);
        return {
          shortcutText: 'Atendimento',
          expirationDays: 30,
          startTriggerEnabled: false,
          finishTriggerEnabled: false,
          notifiedTechnicians: []
        };
      }
    });
  },

  async updateDeviceSettings(settings: Partial<DeviceSettings>) {
    try {
      const docRef = doc(db, 'settings', 'device');
      await setDoc(docRef, clean(settings), { merge: true });
      await historyService.log('device-settings', 'Settings', 'Update', settings);
      clearCache('device_settings');
    } catch (e) {
      console.error('Error updating device settings:', e);
      throw e;
    }
  },

  getCompanySettingsSync(companyId?: string): ServiceCompanyConfig | null {
    try {
      const raw = typeof window !== 'undefined' ? localStorage.getItem('cached_service_order_settings') : null;
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.companies && Array.isArray(parsed.companies)) {
          if (!companyId) return parsed.companies[0] || null;
          const search = companyId.trim().toLowerCase();
          const found = parsed.companies.find((c: ServiceCompanyConfig) => 
            c.id?.toLowerCase() === search ||
            c.shortName?.toLowerCase()?.includes(search) ||
            c.fullName?.toLowerCase()?.includes(search) ||
            (search === 'alclima' && (c.id?.includes('alclima') || c.shortName?.toLowerCase()?.includes('clima'))) ||
            (search === 'lefrio' && (c.id?.includes('lefrio') || c.shortName?.toLowerCase()?.includes('frio') || c.shortName?.toLowerCase()?.includes('jr')))
          );
          if (found) return found;
        }
      }
    } catch (e) {}
    return null;
  },

  async getServiceOrderSettings(): Promise<ServiceOrderSettings> {
    return getCachedData('service_order_settings', async () => {
      try {
        const docRef = doc(db, 'settings', 'service_orders');
        const docSnap = await getDoc(docRef);
        if (docSnap.exists()) {
          const data = docSnap.data() as ServiceOrderSettings;
          let types = data.maintenanceTypes || [];
          if (!types.includes('JATEAMENTO')) {
            types = [...types, 'JATEAMENTO'];
            // Atualiza de forma assíncrona no Firestore para persistir a nova opção
            updateDoc(docRef, { maintenanceTypes: types }).catch(err => console.error('Erro ao atualizar tipos de O.S.:', err));
          }
          const fullSettings = { id: docSnap.id, ...data, maintenanceTypes: types } as ServiceOrderSettings;
          try {
            if (typeof window !== 'undefined') {
              localStorage.setItem('cached_service_order_settings', JSON.stringify(fullSettings));
            }
          } catch (e) {}
          return fullSettings;
        }
        
        const defaultSettings: Omit<ServiceOrderSettings, 'id'> = {
          maintenanceTypes: [
            'MANUTENCAO CORRETIVA CONTRATO',
            'MANUTENCAO PREVENTIVA',
            'JATEAMENTO',
            'INSTALACAO',
            'AVALIAÇÃO TÉCNICA'
          ],
          companies: [
            {
              id: 'lefrio',
              shortName: 'JR COMÉRCIO E SERVIÇOS (LEFRIO)',
              fullName: 'JR COMERCIO E SERVICOS DE CLIMATIZACAO LTDA',
              cnpj: '22.731.413/0002-60',
              ie: '247308110',
              im: '901424174',
              address: 'RUA DR. ELISIO ALVES PEROBA, 103 - ANTARES - MACEIO - AL',
              email: 'atendimentomaceio@lefrio.com.br',
              phone: '(82) 3221-1031'
            },
            {
              id: 'alclima',
              shortName: 'AL CLIMA REFRIGERAÇÃO',
              fullName: 'AL CLIMA REFRIGERACAO LTDA',
              cnpj: '45.123.456/0001-99',
              ie: '247308110',
              im: '901424174',
              address: 'RUA ELISIO ALVES PEROBA, 103 - ANTARES - MACEIO - AL',
              email: 'atendimentomaceio@lefrio.com.br',
              phone: '(82) 3221-1031'
            }
          ]
        };
        
        await setDoc(docRef, clean(defaultSettings));
        const res = { id: 'service_orders', ...defaultSettings } as ServiceOrderSettings;
        try {
          if (typeof window !== 'undefined') {
            localStorage.setItem('cached_service_order_settings', JSON.stringify(res));
          }
        } catch (e) {}
        return res;
      } catch (e) {
        console.error('Error fetching service order settings:', e);
        const fallback = {
          id: 'service_orders',
          maintenanceTypes: [
            'MANUTENCAO CORRETIVA CONTRATO',
            'MANUTENCAO PREVENTIVA',
            'JATEAMENTO',
            'INSTALACAO',
            'AVALIAÇÃO TÉCNICA'
          ],
          companies: [
            {
              id: 'lefrio',
              shortName: 'JR COMÉRCIO E SERVIÇOS (LEFRIO)',
              fullName: 'JR COMERCIO E SERVICOS DE CLIMATIZACAO LTDA',
              cnpj: '22.731.413/0002-60',
              ie: '247308110',
              im: '901424174',
              address: 'RUA DR. ELISIO ALVES PEROBA, 103 - ANTARES - MACEIO - AL',
              email: 'atendimentomaceio@lefrio.com.br',
              phone: '(82) 3221-1031'
            },
            {
              id: 'alclima',
              shortName: 'AL CLIMA REFRIGERAÇÃO',
              fullName: 'AL CLIMA REFRIGERACAO LTDA',
              cnpj: '45.123.456/0001-99',
              ie: '247308110',
              im: '901424174',
              address: 'RUA ELISIO ALVES PEROBA, 103 - ANTARES - MACEIO - AL',
              email: 'atendimentomaceio@lefrio.com.br',
              phone: '(82) 3221-1031'
            }
          ]
        };
        try {
          if (typeof window !== 'undefined' && !localStorage.getItem('cached_service_order_settings')) {
            localStorage.setItem('cached_service_order_settings', JSON.stringify(fallback));
          }
        } catch (e2) {}
        return fallback;
      }
    });
  },

  async updateServiceOrderSettings(settings: Partial<ServiceOrderSettings>) {
    try {
      const docRef = doc(db, 'settings', 'service_orders');
      await setDoc(docRef, clean(settings), { merge: true });
      await historyService.log('service-order-settings', 'Settings', 'Update', settings);
      clearCache('service_order_settings');
      try {
        if (typeof window !== 'undefined') {
          const current = localStorage.getItem('cached_service_order_settings');
          const merged = current ? { ...JSON.parse(current), ...settings } : settings;
          localStorage.setItem('cached_service_order_settings', JSON.stringify(merged));
        }
      } catch (e) {}
    } catch (e) {
      console.error('Error updating service order settings:', e);
      throw e;
    }
  },

  // Mural de Postagens (Mural de comunicação de rotas)
  async getMuralPosts(month: string): Promise<MuralPost[]> {
    try {
      const q = query(collection(db, COLLECTIONS.MURAL_POSTS), where('month', '==', month));
      const snapshot = await getDocs(q);
      const posts = snapshot.docs.map(doc => {
        const data = doc.data() as any;
        return { id: doc.id, ...data } as unknown as MuralPost;
      });
      return posts.sort((a, b) => {
        const timeA = a.createdAt?.seconds || 0;
        const timeB = b.createdAt?.seconds || 0;
        return timeB - timeA;
      });
    } catch (e) {
      handleFirestoreError(e, OperationType.LIST, COLLECTIONS.MURAL_POSTS);
      return [];
    }
  },

  async addMuralPost(post: Omit<MuralPost, 'id' | 'createdAt'>) {
    try {
      const cleanedPost = clean(post);
      const docRef = await addDoc(collection(db, COLLECTIONS.MURAL_POSTS), {
        ...cleanedPost,
        createdAt: serverTimestamp()
      });
      await historyService.log(docRef.id, 'MuralPost', 'Create', cleanedPost);
      return docRef.id;
    } catch (e) {
      handleFirestoreError(e, OperationType.CREATE, COLLECTIONS.MURAL_POSTS);
      return null;
    }
  },

  async deleteMuralPost(id: string) {
    try {
      await deleteDoc(doc(db, COLLECTIONS.MURAL_POSTS, id));
      await historyService.log(id, 'MuralPost', 'Delete', { message: 'Mensagem excluída do mural de comunicações' });
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `${COLLECTIONS.MURAL_POSTS}/${id}`);
    }
  },

  // Inspections
  async getInspections(month?: string): Promise<Inspection[]> {
    try {
      let q = query(collection(db, COLLECTIONS.INSPECTIONS));
      if (month) {
        q = query(collection(db, COLLECTIONS.INSPECTIONS), where('month', '==', month));
      }
      const snapshot = await getDocs(q);
      const items = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as Inspection));
      return items.sort((a, b) => {
        const timeA = a.assignedAt?.seconds || 0;
        const timeB = b.assignedAt?.seconds || 0;
        return timeB - timeA;
      });
    } catch (e) {
      console.error('Error fetching inspections:', e);
      return [];
    }
  },

  async createInspection(inspection: Omit<Inspection, 'id' | 'assignedAt'>) {
    try {
      const cleaned = clean(inspection);
      const docRef = await addDoc(collection(db, COLLECTIONS.INSPECTIONS), {
        ...cleaned,
        assignedAt: serverTimestamp()
      });
      await historyService.log(docRef.id, 'Inspection', 'Create', cleaned);
      return docRef.id;
    } catch (e) {
      console.error('Error creating inspection:', e);
      throw e;
    }
  },

  async updateInspection(id: string, updates: Partial<Inspection>) {
    try {
      const cleaned = clean(updates);
      await updateDoc(doc(db, COLLECTIONS.INSPECTIONS, id), cleaned);
      await historyService.log(id, 'Inspection', 'Update', cleaned);
    } catch (e) {
      console.error('Error updating inspection:', e);
    }
  },

  async deleteInspection(id: string) {
    try {
      await deleteDoc(doc(db, COLLECTIONS.INSPECTIONS, id));
      await historyService.log(id, 'Inspection', 'Delete', { message: 'Fiscalização removida' });
    } catch (e) {
      console.error('Error deleting inspection:', e);
    }
  },

  // Travel Cards
  async getTravelCards(): Promise<TravelCard[]> {
    try {
      const snapshot = await getDocs(collection(db, COLLECTIONS.TRAVEL_CARDS));
      const items = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as TravelCard));
      return items.sort((a, b) => {
        const timeA = a.createdAt?.seconds || 0;
        const timeB = b.createdAt?.seconds || 0;
        return timeB - timeA;
      });
    } catch (e) {
      handleFirestoreError(e, OperationType.LIST, COLLECTIONS.TRAVEL_CARDS);
      return [];
    }
  },

  async addTravelCard(card: Omit<TravelCard, 'id'>) {
    try {
      const docRef = await addDoc(collection(db, COLLECTIONS.TRAVEL_CARDS), {
        ...clean(card),
        createdAt: serverTimestamp()
      });
      await historyService.log(docRef.id, 'TravelCard', 'Create', card);
      return docRef;
    } catch (e) {
      handleFirestoreError(e, OperationType.CREATE, COLLECTIONS.TRAVEL_CARDS);
    }
  },

  async updateTravelCard(id: string, data: Partial<TravelCard>) {
    try {
      await updateDoc(doc(db, COLLECTIONS.TRAVEL_CARDS, id), clean(data));
      await historyService.log(id, 'TravelCard', 'Update', data);
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.TRAVEL_CARDS}/${id}`);
    }
  },

  async deleteTravelCard(id: string) {
    try {
      await deleteDoc(doc(db, COLLECTIONS.TRAVEL_CARDS, id));
      await historyService.log(id, 'TravelCard', 'Delete', { id });
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `${COLLECTIONS.TRAVEL_CARDS}/${id}`);
    }
  },

  // Contract Performance Analysis
  async getContractsPerformance(): Promise<ContractPerformance[]> {
    try {
      const snapshot = await getDocs(collection(db, COLLECTIONS.CONTRACT_PERFORMANCE));
      return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as ContractPerformance));
    } catch (e) {
      handleFirestoreError(e, OperationType.LIST, COLLECTIONS.CONTRACT_PERFORMANCE);
      return [];
    }
  },

  async addContractPerformance(perf: Omit<ContractPerformance, 'id'>) {
    try {
      const docRef = await addDoc(collection(db, COLLECTIONS.CONTRACT_PERFORMANCE), {
        ...clean(perf),
        createdAt: serverTimestamp()
      });
      await historyService.log(docRef.id, 'ContractPerformance', 'Create', perf);
      return docRef;
    } catch (e) {
      handleFirestoreError(e, OperationType.CREATE, COLLECTIONS.CONTRACT_PERFORMANCE);
    }
  },

  async updateContractPerformance(id: string, data: Partial<ContractPerformance>) {
    try {
      await updateDoc(doc(db, COLLECTIONS.CONTRACT_PERFORMANCE, id), {
        ...clean(data),
        updatedAt: serverTimestamp()
      });
      await historyService.log(id, 'ContractPerformance', 'Update', data);
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.CONTRACT_PERFORMANCE}/${id}`);
    }
  },

  async deleteContractPerformance(id: string) {
    try {
      await deleteDoc(doc(db, COLLECTIONS.CONTRACT_PERFORMANCE, id));
      await historyService.log(id, 'ContractPerformance', 'Delete', { id });
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `${COLLECTIONS.CONTRACT_PERFORMANCE}/${id}`);
    }
  },

  // Equipments (Carregamento 100% sob demanda por endereço quando addressId é informado)
  async getEquipments(addressId?: string, includeDeactivated: boolean = false): Promise<Equipment[]> {
    const cleanAddressId = addressId ? String(addressId).trim() : '';
    const cacheKey = cleanAddressId
      ? `equipments_address_${cleanAddressId}_${includeDeactivated ? 'all' : 'active'}`
      : `equipments_all_${includeDeactivated ? 'all' : 'active'}`;

    const sortEquipments = (items: Equipment[]) =>
      items.sort((a, b) => {
        const labelA = parseInt(a.label, 10) || 0;
        const labelB = parseInt(b.label, 10) || 0;
        if (labelA !== labelB) {
          return labelA - labelB;
        }
        return (a.id || '').localeCompare(b.id || '');
      });

    return getCachedData(cacheKey, async () => {
      try {
        // Quando addressId é informado: consulta DIRETA no Firestore filtrando somente esse endereço (rápida, leve e sem carregar todos os outros endereços)
        if (cleanAddressId) {
          try {
            const q = query(collection(db, COLLECTIONS.EQUIPMENTS), where('addressId', '==', cleanAddressId));
            const snapshot = await getDocs(q);
            let items = snapshot.docs.map(doc => ({ id: doc.id, ...(doc.data() as any) } as Equipment));

            if (!includeDeactivated) {
              items = items.filter(eq => eq.status !== 'deactivated' && eq.active !== false && !eq.isDeactivated);
            }

            return sortEquipments(items);
          } catch (fsErr) {
            console.warn('[getEquipments] Fallback para API ao buscar endereço sob demanda:', fsErr);
          }
        }

        // Fallback ou consulta global: tenta endpoint do backend
        try {
          const params = new URLSearchParams();
          if (cleanAddressId) params.append('addressId', cleanAddressId);
          if (includeDeactivated) params.append('includeDeactivated', 'true');
          const res = await fetch(`/api/equipments?${params.toString()}`);
          if (res.ok) {
            const data = await res.json();
            if (data?.success && Array.isArray(data.equipments)) {
              return data.equipments as Equipment[];
            }
          }
        } catch (apiErr) {
          console.warn('[getEquipments] API indisponível, usando fallback Firestore:', apiErr);
        }

        // Fallback direto ao Firestore
        const q = cleanAddressId
          ? query(collection(db, COLLECTIONS.EQUIPMENTS), where('addressId', '==', cleanAddressId))
          : collection(db, COLLECTIONS.EQUIPMENTS);
        const snapshot = await getDocs(q);
        let items = snapshot.docs.map(doc => ({ id: doc.id, ...(doc.data() as any) } as Equipment));

        if (!includeDeactivated) {
          items = items.filter(eq => eq.status !== 'deactivated' && eq.active !== false && !eq.isDeactivated);
        }

        return sortEquipments(items);
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.EQUIPMENTS);
        return [];
      }
    });
  },

  async getDeactivatedEquipments(): Promise<Equipment[]> {
    const cacheKey = 'equipments_deactivated_all';
    return getCachedData(cacheKey, async () => {
      try {
        // Consultas direcionadas apenas para equipamentos desativados (evita baixar toda a coleção de equipamentos ativos)
        const colRef = collection(db, COLLECTIONS.EQUIPMENTS);
        const [snapStatus, snapFlag, snapActive] = await Promise.all([
          getDocs(query(colRef, where('status', '==', 'deactivated'))).catch(() => null),
          getDocs(query(colRef, where('isDeactivated', '==', true))).catch(() => null),
          getDocs(query(colRef, where('active', '==', false))).catch(() => null),
        ]);

        const map = new Map<string, Equipment>();
        [snapStatus, snapFlag, snapActive].forEach((snap) => {
          if (!snap) return;
          snap.docs.forEach((d) => {
            map.set(d.id, { id: d.id, ...(d.data() as any) } as Equipment);
          });
        });

        const items = Array.from(map.values());
        return items.sort((a, b) => {
          const dateA = a.deactivatedAt ? new Date(a.deactivatedAt).getTime() : 0;
          const dateB = b.deactivatedAt ? new Date(b.deactivatedAt).getTime() : 0;
          return dateB - dateA;
        });
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.EQUIPMENTS);
        return [];
      }
    });
  },

  async getMaxEquipmentNumber(): Promise<number> {
    try {
      // 1. Tenta pegar do cache em memória se existir
      const cached = memoryCache['equipments_all_active'] || memoryCache['equipments_all_all'];
      if (cached && Array.isArray(cached.data) && cached.data.length > 0) {
        let maxNum = 0;
        cached.data.forEach((eq: any) => {
          const num = parseInt(eq.id, 10);
          if (!isNaN(num) && num > maxNum) maxNum = num;
        });
        if (maxNum > 0) return maxNum;
      }

      // 2. Tenta pegar via backend endpoint otimizado
      try {
        const res = await fetch('/api/equipments/max-number');
        if (res.ok) {
          const data = await res.json();
          if (typeof data.maxNumber === 'number' && data.maxNumber > 0) {
            return data.maxNumber;
          }
        }
      } catch {}

      // 3. Fallback inteligente no Firestore: busca apenas os 10 últimos documentos ordenados por __name__ desc
      // Isso consome apenas 10 leituras em vez de 6.927!
      const q = query(collection(db, COLLECTIONS.EQUIPMENTS), orderBy('__name__', 'desc'), limit(10));
      const snap = await getDocs(q);
      let maxNum = 0;
      snap.docs.forEach((doc: any) => {
        const num = parseInt(doc.id, 10);
        if (!isNaN(num) && num > maxNum) maxNum = num;
      });
      return maxNum > 0 ? maxNum : 6927;
    } catch (e) {
      console.warn('Erro ao obter max equipment number:', e);
      return 6927;
    }
  },

  async addEquipment(equipment: Omit<Equipment, 'id'>) {
    try {
      // OTIMIZAÇÃO CRÍTICA FIRESTORE: Utiliza getMaxEquipmentNumber para obter o próximo ID sem scan de 6.927 documentos
      const maxNum = await dataService.getMaxEquipmentNumber();
      const nextId = (maxNum + 1).toString().padStart(4, '0');

      const payload = {
        ...clean(equipment),
        id: nextId,
        status: equipment.status || 'active',
        active: equipment.active !== undefined ? equipment.active : true,
        isDeactivated: false,
        createdAt: serverTimestamp()
      };

      await setDoc(doc(db, COLLECTIONS.EQUIPMENTS, nextId), payload);
      await historyService.log(nextId, 'Equipment', 'Create', equipment);
      
      clearCache('equipments_');

      // Máquinas adicionadas em campo por técnicos em caráter pendente NÃO alteram o contrato oficial antes da homologação
      if (!equipment.addedByTech && !equipment.isPendingApproval) {
        await dataService.syncAddressMachinesCount(equipment.addressId);
      }

      return nextId;
    } catch (e) {
      handleFirestoreError(e, OperationType.CREATE, COLLECTIONS.EQUIPMENTS);
      return null;
    }
  },

  async updateEquipment(id: string, data: Partial<Equipment>) {
    try {
      await updateDoc(doc(db, COLLECTIONS.EQUIPMENTS, id), clean(data));
      await historyService.log(id, 'Equipment', 'Update', data);
      
      clearCache('equipments_');

      if (data.addressId) {
        await dataService.syncAddressMachinesCount(data.addressId);
      } else {
        const eqDoc = await getDoc(doc(db, COLLECTIONS.EQUIPMENTS, id));
        if (eqDoc.exists()) {
          const eqData = eqDoc.data();
          if (eqData?.addressId) {
            await dataService.syncAddressMachinesCount(eqData.addressId);
          }
        }
      }
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.EQUIPMENTS}/${id}`);
    }
  },

  // Inativação Segura (Soft-Deactivation) para preservar histórico e auditoria
  async deactivateEquipment(id: string, reason?: string, deactivatedBy?: string, recordId?: string) {
    try {
      const eqDoc = await getDoc(doc(db, COLLECTIONS.EQUIPMENTS, id));
      let addressId = '';
      let addressStreet = '';
      let clientName = '';

      if (eqDoc.exists()) {
        const eqData = eqDoc.data();
        addressId = eqData?.addressId || '';
        if (addressId) {
          const addrDoc = await getDoc(doc(db, COLLECTIONS.ADDRESSES, addressId));
          if (addrDoc.exists()) {
            const addrData = addrDoc.data();
            addressStreet = addrData?.street || '';
            if (addrData?.clientId) {
              const cliDoc = await getDoc(doc(db, COLLECTIONS.CLIENTS, addrData.clientId));
              if (cliDoc.exists()) {
                clientName = cliDoc.data()?.name || '';
              }
            }
          }
        }
      }

      // Tenta obter o nome do técnico do atendimento caso um recordId tenha sido fornecido
      let resolvedTech = deactivatedBy || '';
      const isGeneric = !resolvedTech || resolvedTech.startsWith('Setor Administrativo') || resolvedTech.startsWith('Administrador');

      if (recordId) {
        try {
          const recDoc = await getDoc(doc(db, COLLECTIONS.RECORDS, recordId));
          if (recDoc.exists()) {
            const recData = recDoc.data();
            const recordTech = [recData?.technician1, recData?.technician2].filter(Boolean).join(' / ') || recData?.technician1 || recData?.technician2;
            if (recordTech && recordTech.trim().length > 0) {
              resolvedTech = recordTech.trim();
            }
          }
        } catch (recErr) {
          console.warn('Erro ao resolver técnico do atendimento para inativação:', recErr);
        }
      }

      // Se ainda for genérico ou vazio após verificação, define como Setor Administrativo
      if (!resolvedTech || resolvedTech.includes('Homologação') || resolvedTech.includes('Aprovação')) {
        resolvedTech = 'Setor Administrativo';
      }

      const deactivationData: Partial<Equipment> = {
        status: 'deactivated',
        active: false,
        isDeactivated: true,
        deactivatedAt: new Date().toISOString(),
        deactivatedReason: reason || 'Máquina descontinuada / removida no atendimento',
        deactivatedBy: resolvedTech,
        deactivatedFromRecordId: recordId || undefined,
        deactivatedAddressName: addressStreet || undefined,
        deactivatedClientName: clientName || undefined
      };

      await updateDoc(doc(db, COLLECTIONS.EQUIPMENTS, id), clean(deactivationData));
      await historyService.log(id, 'Equipment', 'Deactivate', deactivationData);
      
      clearCache('equipments_');

      if (addressId) {
        await dataService.syncAddressMachinesCount(addressId);
      }
      return true;
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.EQUIPMENTS}/${id}`);
      return false;
    }
  },

  // Busca rápida de máquina por ID, código, etiqueta ou patrimônio para preenchimento de O.S.
  async findEquipmentByIdOrCode(searchCode: string): Promise<{
    equipment: Equipment;
    address?: Address;
    client?: Client;
  } | null> {
    const rawCode = (searchCode || '').trim();
    if (!rawCode) return null;

    try {
      let foundEq: Equipment | null = null;

      // 1. Tenta buscar direto pelo doc ID original (ex: "0042", "42", etc.)
      const directRef = doc(db, COLLECTIONS.EQUIPMENTS, rawCode);
      const directSnap = await getDoc(directRef);
      if (directSnap.exists()) {
        foundEq = { id: directSnap.id, ...(directSnap.data() as any) } as Equipment;
      }

      // 2. Se for número e não achou direto, tenta com zero padding (ex: "42" -> "0042")
      if (!foundEq) {
        const numVal = parseInt(rawCode, 10);
        if (!isNaN(numVal)) {
          const padded = numVal.toString().padStart(4, '0');
          if (padded !== rawCode) {
            const paddedSnap = await getDoc(doc(db, COLLECTIONS.EQUIPMENTS, padded));
            if (paddedSnap.exists()) {
              foundEq = { id: paddedSnap.id, ...(paddedSnap.data() as any) } as Equipment;
            }
          }
        }
      }

      // 3. Se ainda não achou, busca no conjunto completo em memória/cache por ID, label ou patrimônio
      if (!foundEq) {
        const allEquipments = await dataService.getEquipments(undefined, true);
        const lowerCode = rawCode.toLowerCase();
        const numVal = parseInt(rawCode, 10);
        const paddedNum = !isNaN(numVal) ? numVal.toString().padStart(4, '0') : '';

        foundEq = allEquipments.find(eq => {
          const eqId = (eq.id || '').toLowerCase();
          const eqPatrimony = (eq.patrimony || '').toLowerCase();
          const eqLabel = (eq.label || '').toLowerCase();
          return (
            eqId === lowerCode ||
            (paddedNum && eqId === paddedNum) ||
            (!isNaN(numVal) && parseInt(eq.id, 10) === numVal) ||
            eqPatrimony === lowerCode ||
            eqLabel === lowerCode
          );
        }) || null;
      }

      if (!foundEq) return null;

      // Localiza endereço e cliente correspondentes
      let address: Address | undefined;
      let client: Client | undefined;

      if (foundEq.addressId) {
        const addresses = await dataService.getAddresses();
        address = addresses.find(a => a.id === foundEq!.addressId);

        if (address && address.clientId) {
          const clients = await dataService.getClients();
          client = clients.find(c => c.id === address!.clientId);
        }
      }

      return {
        equipment: foundEq,
        address,
        client
      };
    } catch (e) {
      console.error('Erro ao buscar máquina por código/ID:', e);
      return null;
    }
  },

  // Reativação de equipamento desativado
  async reactivateEquipment(id: string) {
    try {
      const eqDoc = await getDoc(doc(db, COLLECTIONS.EQUIPMENTS, id));
      let addressId = '';
      if (eqDoc.exists()) {
        addressId = eqDoc.data()?.addressId || '';
      }

      const reactivationData: Partial<Equipment> = {
        status: 'active',
        active: true,
        isDeactivated: false,
        reactivatedAt: new Date().toISOString()
      };

      await updateDoc(doc(db, COLLECTIONS.EQUIPMENTS, id), clean(reactivationData));
      await historyService.log(id, 'Equipment', 'Reactivate', reactivationData);
      
      clearCache('equipments_');

      if (addressId) {
        await dataService.syncAddressMachinesCount(addressId);
      }
      return true;
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.EQUIPMENTS}/${id}`);
      return false;
    }
  },

  async deleteEquipment(id: string, permanent: boolean = false) {
    try {
      // Regra do Sistema: Nenhuma máquina é excluída fisicamente do banco de dados.
      // Toda solicitação de remoção/exclusão realiza inativação suave (soft-deactivate) mantendo os dados desabilitados.
      return await dataService.deactivateEquipment(id, 'Exclusão/Remoção solicitada via painel', 'Administrador');
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.EQUIPMENTS}/${id}`);
      return false;
    }
  },

  async syncAddressMachinesCount(addressId: string) {
    try {
      if (!addressId) return;
      const q = query(collection(db, COLLECTIONS.EQUIPMENTS), where('addressId', '==', addressId));
      const snapshot = await getDocs(q);
      
      // Contar apenas equipamentos ativos e que NÃO estejam pendentes de aprovação técnica
      const activeOfficialEquips = snapshot.docs.filter(doc => {
        const d = doc.data();
        const isNotDeactivated = d.status !== 'deactivated' && d.active !== false && !d.isDeactivated;
        const isOfficial = !d.isPendingApproval && !d.addedByTech;
        return isNotDeactivated && isOfficial;
      });
      const count = activeOfficialEquips.length;

      // Se não há equipamentos cadastrados individualmente mas o endereço já possui totalMachines cadastrado na contratação, preserva
      const addrDoc = await getDoc(doc(db, COLLECTIONS.ADDRESSES, addressId));
      if (addrDoc.exists()) {
        const addrData = addrDoc.data();
        const currentOfficial = addrData?.totalMachines || 0;
        
        // Se temos equipamentos oficiais cadastrados individualmente, atualiza com a contagem oficial
        if (count > 0) {
          if (currentOfficial !== count) {
            await updateDoc(doc(db, COLLECTIONS.ADDRESSES, addressId), {
              totalMachines: count
            });
            await historyService.log(addressId, 'Address', 'SyncMachinesCount', { totalMachines: count });
          }
        }
      }
    } catch (e) {
      console.error('Error syncing address machines count:', e);
    }
  },

  // Jetting Control (Centro de Controle de Jateamento) Methods
  async getJettingControls(): Promise<JettingControl[]> {
    try {
      const snapshot = await getDocs(collection(db, COLLECTIONS.JETTING_CONTROL));
      return snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() } as JettingControl));
    } catch (e) {
      handleFirestoreError(e, OperationType.LIST, COLLECTIONS.JETTING_CONTROL);
      return [];
    }
  },

  async addJettingControl(item: Omit<JettingControl, 'id'>) {
    try {
      const docRef = await addDoc(collection(db, COLLECTIONS.JETTING_CONTROL), {
        ...clean(item),
        updatedAt: serverTimestamp()
      });
      await historyService.log(docRef.id, 'JettingControl', 'Create', item);
      return docRef.id;
    } catch (e) {
      handleFirestoreError(e, OperationType.CREATE, COLLECTIONS.JETTING_CONTROL);
      return null;
    }
  },

  async updateJettingControl(id: string, data: Partial<JettingControl>) {
    try {
      await updateDoc(doc(db, COLLECTIONS.JETTING_CONTROL, id), {
        ...clean(data),
        updatedAt: serverTimestamp()
      });
      await historyService.log(id, 'JettingControl', 'Update', data);
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.JETTING_CONTROL}/${id}`);
    }
  },

  async deleteJettingControl(id: string) {
    try {
      await deleteDoc(doc(db, COLLECTIONS.JETTING_CONTROL, id));
      await historyService.log(id, 'JettingControl', 'Delete', { id });
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `${COLLECTIONS.JETTING_CONTROL}/${id}`);
    }
  },

  async syncJettingControlForFinishedOs(addressId: string, osNumber: string, equipmentId?: string, description?: string) {
    try {
      if (!addressId || !osNumber) return;
      const allJettings = await this.getJettingControls();
      const addressJettings = allJettings.filter(j => j.addressId === addressId);
      if (addressJettings.length === 0) return;

      for (const jet of addressJettings) {
        if (!jet.id || !jet.equipmentsText) continue;
        const machinesArray = jet.equipmentsText.split(';').map(x => x.trim()).filter(Boolean);
        const currentChecked: Record<string, { checked: boolean; os: string }> = { ...(jet.checkedEquipments || {}) };
        let modified = false;

        machinesArray.forEach((mach, idx) => {
          const eqKey = `${idx}_${mach}`;
          const cleanName = mach.includes('_') ? mach.substring(mach.indexOf('_') + 1) : mach;
          const config = currentChecked[eqKey] || currentChecked[cleanName] || { checked: false, os: '' };

          // Verificar se essa máquina corresponde à OS
          const isDirectOsMatch = config.os && config.os.trim().toUpperCase() === osNumber.trim().toUpperCase();
          let isMatch = isDirectOsMatch;

          if (!isMatch && !config.checked) {
            if (equipmentId && mach.includes(equipmentId)) {
              isMatch = true;
            } else if (description) {
              const sectorMatch = mach.match(/\(([^)]+)\)/);
              const targetSector = sectorMatch ? sectorMatch[1].trim().toUpperCase() : '';
              if (targetSector && description.toUpperCase().includes(targetSector)) {
                isMatch = true;
              }
            }
          }

          if (isMatch) {
            currentChecked[eqKey] = { checked: true, os: config.os || osNumber.trim() };
            modified = true;
          }
        });

        if (modified) {
          const checkedCount = machinesArray.filter((m, i) => {
            const k = `${i}_${m}`;
            return (currentChecked[k] || currentChecked[m])?.checked;
          }).length;

          const newStatus = checkedCount === machinesArray.length ? 'Concluído' : checkedCount > 0 ? 'Em Andamento' : 'Pendente';
          const uniqueOsList = Array.from(
            new Set(
              Object.values(currentChecked)
                .filter(v => v.os && v.os.trim() !== '')
                .map(v => v.os.trim())
            )
          ).filter(Boolean);

          await this.updateJettingControl(jet.id, {
            checkedEquipments: currentChecked,
            serviceOrders: uniqueOsList.join(', '),
            status: newStatus
          });
        }
      }
    } catch (err) {
      console.warn('Erro ao sincronizar O.S. finalizada com a central de jateamento:', err);
    }
  },

  async processJettingForRecord(record: MaintenanceRecord, checklist: any[]) {
    try {
      if (!record || !record.addressId || !checklist || checklist.length === 0) return;

      // 1. Fetch address to verify client and address details
      const addressDoc = await getDoc(doc(db, COLLECTIONS.ADDRESSES, record.addressId));
      if (!addressDoc.exists()) return;
      const addressData = addressDoc.data() as Address;

      const clientDoc = await getDoc(doc(db, COLLECTIONS.CLIENTS, addressData.clientId));
      const clientName = clientDoc.exists() ? (clientDoc.data() as Client).name : 'Cliente';
      const addressStreet = `${addressData.street}, ${addressData.number || ''}`;

      // 2. Scan the checklist items for any machine with any non-empty note/observation
      const jettingItems = checklist.filter(item => {
        if (!item || item.notes === undefined || item.notes === null) return false;
        const notesStr = typeof item.notes === 'string' ? item.notes.trim() : String(item.notes).trim();
        return notesStr.length > 0;
      });

      if (jettingItems.length === 0) {
        return; // No equipments with observations
      }

      // 3. Fetch equipments details for this address to match their names/sectors
      const equipsSnapshot = await getDocs(query(collection(db, COLLECTIONS.EQUIPMENTS), where('addressId', '==', record.addressId)));
      const equipsMap = new Map<string, any>();
      equipsSnapshot.docs.forEach(d => {
        equipsMap.set(d.id, d.data());
      });

      // 4. Construct the equipments text list with machine power/BTUs, sector and its observation (substituindo tipo por potência)
      const parts = jettingItems.map(item => {
        const eqData = equipsMap.get(item.equipmentId);
        let powerPart = '';
        if (eqData && eqData.btus) {
          const raw = String(eqData.btus).replace(/\./g, '').trim();
          const num = Number(raw);
          const formatted = !isNaN(num) && num > 0 ? (num < 1000 ? num * 1000 : num).toLocaleString('pt-BR') : String(eqData.btus).trim();
          powerPart = formatted.toUpperCase().includes('BTU') || formatted.toUpperCase().includes('TR')
            ? formatted
            : `${formatted} BTUs`;
        } else if (eqData && eqData.brand) {
          powerPart = eqData.brand;
        }

        const sectorPart = eqData ? (eqData.sector || 'Sem Setor') : `Item #${item.equipmentId}`;
        const namePart = powerPart ? `${powerPart} (${sectorPart})` : `(${sectorPart})`;
        const noteStr = typeof item.notes === 'string' ? item.notes.trim() : String(item.notes || '').trim();
        const basePart = noteStr ? `${namePart} - Obs: ${noteStr}` : namePart;
        return `${basePart} [ID:${item.equipmentId}]`;
      });
      const equipmentsText = parts.join('; ');

      // 5. Rule: "se ainda houver algum registro ativo anterior desse mesmo endereço ele deve ser excluido e substituido pelo mais recente"
      // Find and delete any existing JettingControl records for this addressId that belong to the SAME month or the SAME recordId (to avoid deleting historic data from other months)
      const existingQuery = query(collection(db, COLLECTIONS.JETTING_CONTROL), where('addressId', '==', record.addressId));
      const existingSnapshot = await getDocs(existingQuery);
      
      if (!existingSnapshot.empty) {
        const batch = writeBatch(db);
        let deletedCount = 0;
        existingSnapshot.docs.forEach(docSnap => {
          const data = docSnap.data() as any;
          const isSameRecord = data.recordId === record.id;
          const isSameMonth = data.month === record.month;
          const isLegacy = !data.month && !data.recordId;
          
          if (isSameRecord || isSameMonth || isLegacy) {
            batch.delete(docSnap.ref);
            deletedCount++;
          }
        });
        if (deletedCount > 0) {
          await batch.commit();
        }
      }

      // 6. Create the new JettingControl item
      const technicianName = [record.technician1, record.technician2].filter(Boolean).join(' / ');
      const newJetting: Omit<JettingControl, 'id'> = {
        addressId: record.addressId,
        clientName,
        addressStreet,
        equipmentsText,
        status: 'Pendente',
        serviceOrders: '',
        notes: '',
        updatedAt: serverTimestamp(),
        recordId: record.id,
        month: record.month,
        technicianName: technicianName || ''
      };

      await dataService.addJettingControl(newJetting);
      console.log(`Automaticamente registrado jateamento para o endereço ${addressStreet}`);
    } catch (e) {
      console.error('Erro ao processar central de jateamento para a planilha:', e);
    }
  },

  // Service Orders (Ordens de Serviço - OS)
  // Utiliza busca em lotes paginados (chunks) para evitar timeouts em coleções com anexos/fotos Base64
  async getServiceOrders(
    clientId?: string,
    limitCount?: number,
    options?: {
      forceRefresh?: boolean;
      onProgress?: (partialOrders: ServiceOrder[], loadedCount: number) => void;
    }
  ): Promise<ServiceOrder[]> {
    const cacheKey = clientId
      ? `service_orders_client_${clientId}${limitCount ? `_limit_${limitCount}` : ''}`
      : `service_orders_all${limitCount ? `_limit_${limitCount}` : ''}`;

    if (options?.forceRefresh) {
      delete memoryCache[cacheKey];
    }

    const baseRef = collection(db, COLLECTIONS.SERVICE_ORDERS);
    const baseQuery = clientId ? query(baseRef, where('clientId', '==', clientId)) : baseRef;

    // Modo offline: lê diretamente do cache persistente IndexedDB sem envenenar o memoryCache
    if (isClientOffline()) {
      try {
        const cacheSnap = await getDocsFromCache(
          limitCount && limitCount > 0 ? query(baseQuery, limit(limitCount)) : baseQuery
        );
        const cachedOrders = cacheSnap.docs.map(d =>
          normalizeServiceOrderStatus({ id: d.id, ...(d.data() as any) } as ServiceOrder)
        );
        return sortOrdersByCreationDateDesc(cachedOrders);
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.SERVICE_ORDERS);
        return [];
      }
    }

    try {
      return await getCachedData(cacheKey, async () => {
        // Se um limite pequeno foi solicitado explicitamente, busca em chamada única
        if (limitCount && limitCount > 0 && limitCount <= 50) {
          const q = query(baseQuery, limit(limitCount));
          const snapshot = await getDocs(q, 30000);
          const orders = snapshot.docs.map((d: any) =>
            normalizeServiceOrderStatus({ id: d.id, ...(d.data() as any) } as ServiceOrder)
          );
          return sortOrdersByCreationDateDesc(orders);
        }

        // Carregamento resiliente em lotes de 120 O.S. (rápido e seguro contra timeouts com anexos)
        const BATCH_SIZE = 120;
        const MAX_BATCHES = 100; // Até 12.000 O.S. por consulta (evita truncamento silencioso)
        const collected: ServiceOrder[] = [];
        let lastDoc: any = null;

        try {
          for (let batchIdx = 0; batchIdx < MAX_BATCHES; batchIdx++) {
            const remaining = limitCount && limitCount > 0 ? limitCount - collected.length : BATCH_SIZE;
            if (remaining <= 0) break;
            const currentBatchSize = Math.min(BATCH_SIZE, remaining);

            const constraints: any[] = [];
            if (clientId) {
              constraints.push(where('clientId', '==', clientId));
            }
            if (lastDoc) {
              constraints.push(startAfter(lastDoc));
            }
            constraints.push(limit(currentBatchSize));

            const chunkQuery = query(baseRef, ...constraints);
            const snap = await getDocs(chunkQuery, 30000);

            if (!snap.docs || snap.docs.length === 0) {
              break;
            }

            for (const d of snap.docs) {
              collected.push(
                normalizeServiceOrderStatus({ id: d.id, ...(d.data() as any) } as ServiceOrder)
              );
            }

            lastDoc = snap.docs[snap.docs.length - 1];

            if (options?.onProgress) {
              try {
                options.onProgress(sortOrdersByCreationDateDesc(collected), collected.length);
              } catch {}
            }

            if (snap.docs.length < currentBatchSize) {
              break;
            }
          }

          return sortOrdersByCreationDateDesc(collected);
        } catch (chunkErr: any) {
          // Se falhar por pré-condição de cursor com filtro, tenta consulta única com timeout estendido (45s)
          const errMsg = String(chunkErr?.message || chunkErr || '').toLowerCase();
          if (collected.length === 0 && (errMsg.includes('failed-precondition') || errMsg.includes('index'))) {
            const fallbackQ = limitCount && limitCount > 0 ? query(baseQuery, limit(limitCount)) : baseQuery;
            const snap = await getDocs(fallbackQ, 45000);
            const orders = snap.docs.map((d: any) =>
              normalizeServiceOrderStatus({ id: d.id, ...(d.data() as any) } as ServiceOrder)
            );
            return sortOrdersByCreationDateDesc(orders);
          }

          // Propaga o erro para fora do getCachedData (evitando gravar lote parcial/vazio no memoryCache)
          if (collected.length > 0) {
            (chunkErr as any).__partialOrders = sortOrdersByCreationDateDesc(collected);
          }
          throw chunkErr;
        }
      });
    } catch (err: any) {
      // Se já havia carregado parte dos lotes antes de uma falha transitória, retorna sem gravar no cache em memória
      if (Array.isArray(err?.__partialOrders) && err.__partialOrders.length > 0) {
        console.warn(`[getServiceOrders] Falha após carregar ${err.__partialOrders.length} O.S.; retornando lote parcial sem cachear:`, err);
        return err.__partialOrders;
      }

      try {
        const cacheSnap = await getDocsFromCache(baseQuery);
        if (!cacheSnap.empty) {
          console.warn('[getServiceOrders] Usando cache persistente local após falha de rede.');
          const cachedOrders = cacheSnap.docs.map(d =>
            normalizeServiceOrderStatus({ id: d.id, ...(d.data() as any) } as ServiceOrder)
          );
          return sortOrdersByCreationDateDesc(cachedOrders);
        }
      } catch {}

      handleFirestoreError(err, OperationType.LIST, COLLECTIONS.SERVICE_ORDERS);
      return [];
    }
  },

  async getServiceOrdersByAddress(addressId: string): Promise<ServiceOrder[]> {
    try {
      const q = query(collection(db, COLLECTIONS.SERVICE_ORDERS), where('addressId', '==', addressId));
      const snapshot = await getDocs(q);
      const orders = snapshot.docs.map(doc => normalizeServiceOrderStatus({ id: doc.id, ...(doc.data() as any) } as ServiceOrder));
      return sortOrdersByCreationDateDesc(orders);
    } catch (e) {
      console.error('Erro ao buscar ordens de serviço por endereço:', e);
      return [];
    }
  },

  // Contagem agregada leve no servidor (sem transferir documentos inteiros)
  async getServiceOrdersCounts(clientId?: string, forceRefresh = false): Promise<{ total: number | null; workshop: number | null }> {
    const cacheKey = `service_orders_counts_${clientId || 'all'}`;
    if (forceRefresh) {
      clearCache(cacheKey);
    }
    return getCachedData(cacheKey, async () => {
      try {
        const baseRef = collection(db, COLLECTIONS.SERVICE_ORDERS);
        const totalQuery = clientId ? query(baseRef, where('clientId', '==', clientId)) : baseRef;
        const workshopQuery = clientId
          ? query(baseRef, where('clientId', '==', clientId), where('isWorkshop', '==', true))
          : query(baseRef, where('isWorkshop', '==', true));

        const [totalRes, workshopRes] = await Promise.allSettled([
          fetchWithTimeout(getCountFromServer(totalQuery), 15000, 'Timeout contagem total O.S.'),
          fetchWithTimeout(getCountFromServer(workshopQuery), 15000, 'Timeout contagem oficina O.S.')
        ]);

        const total = totalRes.status === 'fulfilled' ? totalRes.value.data().count : null;
        const workshop = workshopRes.status === 'fulfilled' ? workshopRes.value.data().count : null;
        return { total, workshop };
      } catch (e) {
        console.warn('[getServiceOrdersCounts] Não foi possível obter contagem agregada:', e);
        return { total: null, workshop: null };
      }
    }, 60 * 1000);
  },

  // Consulta paginada sob demanda no Firestore (carrega apenas N últimas O.S. criadas por página)
  async getServiceOrdersPaginated(options: {
    clientId?: string;
    pageSize?: number;
    lastDoc?: any;
    status?: string;
    workshopOnly?: boolean;
    hasDateFilter?: boolean;
    forceRefresh?: boolean;
  }): Promise<{ orders: ServiceOrder[]; lastDoc: any; hasMore: boolean; mode: 'cursor' | 'filtered_all' }> {
    const pageSize = options.pageSize || 25;
    const baseRef = collection(db, COLLECTIONS.SERVICE_ORDERS);
    const hasStatusFilter = Boolean(options.status && options.status !== 'all' && options.status !== 'tech_finalized');
    const hasTechFinalizedFilter = options.status === 'tech_finalized';
    const hasExtraFilters = Boolean(options.clientId || hasStatusFilter || hasTechFinalizedFilter || options.workshopOnly || options.hasDateFilter);

    // Caminho principal ultraleve (sem filtros): baixa exatamente pageSize (+1) documentos ordenados por criação DESC
    if (!hasExtraFilters) {
      try {
        const constraints: any[] = [orderBy('createdAt', 'desc')];
        if (options.lastDoc) {
          constraints.push(startAfter(options.lastDoc));
        }
        constraints.push(limit(pageSize + 1));

        const q = query(baseRef, ...constraints);
        const snapshot = await getDocs(q, 25000);

        const hasMore = snapshot.docs.length > pageSize;
        const resultDocs = hasMore ? snapshot.docs.slice(0, pageSize) : snapshot.docs;
        const lastDoc = resultDocs.length > 0 ? resultDocs[resultDocs.length - 1] : null;
        const orders = resultDocs.map(d =>
          normalizeServiceOrderStatus({ id: d.id, ...(d.data() as any) } as ServiceOrder)
        );
        return { orders, lastDoc, hasMore, mode: 'cursor' };
      } catch (e: any) {
        // Fallback para cache persistente local em caso de offline/rede instável
        try {
          const fallbackConstraints: any[] = [orderBy('createdAt', 'desc')];
          if (options.lastDoc) fallbackConstraints.push(startAfter(options.lastDoc));
          fallbackConstraints.push(limit(pageSize + 1));
          const cacheSnap = await getDocsFromCache(query(baseRef, ...fallbackConstraints));
          if (!cacheSnap.empty) {
            const hasMore = cacheSnap.docs.length > pageSize;
            const resultDocs = hasMore ? cacheSnap.docs.slice(0, pageSize) : cacheSnap.docs;
            const lastDoc = resultDocs.length > 0 ? resultDocs[resultDocs.length - 1] : null;
            const orders = resultDocs.map(d =>
              normalizeServiceOrderStatus({ id: d.id, ...(d.data() as any) } as ServiceOrder)
            );
            return { orders, lastDoc, hasMore, mode: 'cursor' };
          }
        } catch {}
        throw e;
      }
    }

    // Com filtros ativos (Status, Oficina, Período ou Cliente):
    try {
      const fullCacheKey = options.clientId ? `service_orders_client_${options.clientId}` : 'service_orders_all';
      const cachedFull = !options.forceRefresh ? memoryCache[fullCacheKey] : undefined;
      const isFullCacheWarm = Boolean(cachedFull && (Date.now() - cachedFull.timestamp < TTL_CONFIG.service_orders));

      // Se a lista completa já estiver em cache válido na RAM, retorna instantaneamente (0ms e 0 leituras)
      if (isFullCacheWarm && cachedFull) {
        return { orders: cachedFull.data as ServiceOrder[], lastDoc: null, hasMore: false, mode: 'filtered_all' };
      }

      // Atalho ultrarrápido sempre que "Apenas Oficina" estiver ativo (mesmo combinado com status ou período)
      if (options.workshopOnly) {
        const workshopCacheKey = `service_orders_workshop_${options.clientId || 'all'}`;
        if (options.forceRefresh) {
          delete memoryCache[workshopCacheKey];
        }
        const workshopOrders = await getCachedData(workshopCacheKey, async () => {
          const workshopQuery = options.clientId
            ? query(baseRef, where('clientId', '==', options.clientId), where('isWorkshop', '==', true))
            : query(baseRef, where('isWorkshop', '==', true));
          const snapshot = await getDocs(workshopQuery, 30000);
          const list = snapshot.docs.map(d =>
            normalizeServiceOrderStatus({ id: d.id, ...(d.data() as any) } as ServiceOrder)
          );
          return sortOrdersByCreationDateDesc(list);
        });
        return { orders: workshopOrders, lastDoc: null, hasMore: false, mode: 'filtered_all' };
      }

      // Para filtros de Status (ex.: Em Aberto, Em Andamento, Pré-Finalizada, Finalizada, Cancelada), Período ou Cliente:
      // Utiliza getServiceOrders em lotes seguros com cache em memória.
      // Isso evita travamentos em consultas únicas gigantes, garante que O.S. legadas/técnicas normalizadas
      // (ex.: status 'finalizada' sem adminFinalized -> 'aberta') apareçam corretamente em "Em Aberto"
      // e torna a troca entre os botões de status instantânea (0ms após o primeiro carregamento).
      const allOrders = await this.getServiceOrders(options.clientId, undefined, {
        forceRefresh: options.forceRefresh
      });
      return { orders: allOrders, lastDoc: null, hasMore: false, mode: 'filtered_all' };
    } catch (e) {
      handleFirestoreError(e, OperationType.LIST, COLLECTIONS.SERVICE_ORDERS);
      throw e;
    }
  },

  // Busca direta e exata pelo número da O.S. (executada somente ao pressionar Enter / clicar em Buscar)
  async findServiceOrderByExactNumber(rawOsNumber: string, clientId?: string): Promise<ServiceOrder[]> {
    const trimmed = String(rawOsNumber || '').trim();
    if (!trimmed) return [];

    const withoutHash = trimmed.replace(/^#+/, '').trim();
    if (!withoutHash) return [];

    const upper = withoutHash.toUpperCase();
    const withoutOsPrefix = upper.replace(/^OS[-_\s]*/i, '').trim();
    const isPureNumeric = /^\d+$/.test(withoutOsPrefix);
    const unpaddedNum = isPureNumeric ? String(Number(withoutOsPrefix)) : '';
    const padded5Num = isPureNumeric && withoutOsPrefix.length < 5 ? withoutOsPrefix.padStart(5, '0') : '';

    const candidates = Array.from(
      new Set([
        upper,
        withoutHash,
        withoutOsPrefix,
        unpaddedNum,
        padded5Num,
        `#${upper}`,
        `#${withoutHash}`,
        withoutOsPrefix ? `OS-${withoutOsPrefix}` : '',
        withoutOsPrefix ? `#OS-${withoutOsPrefix}` : ''
      ].filter(Boolean))
    ).slice(0, 10);

    const baseRef = collection(db, COLLECTIONS.SERVICE_ORDERS);
    const idCandidates = Array.from(new Set([upper, withoutHash, withoutOsPrefix, unpaddedNum, padded5Num].filter(Boolean)));

    try {
      const queries: Promise<any>[] = [
        getDocs(query(baseRef, where('osNumber', 'in', candidates)), 20000)
      ];

      // Também checa por ID direto do documento (para O.S. legadas cujo número é o próprio ID)
      for (const idCand of idCandidates) {
        if (!idCand.includes('/')) {
          queries.push(getDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, idCand), 15000));
        }
      }

      const settled = await Promise.allSettled(queries);
      const foundMap = new Map<string, ServiceOrder>();

      // 1. Resultados da query where('osNumber', 'in', ...)
      const queryRes = settled[0];
      if (queryRes.status === 'fulfilled' && queryRes.value?.docs) {
        for (const d of queryRes.value.docs) {
          const parsed = normalizeServiceOrderStatus({ id: d.id, ...(d.data() as any) } as ServiceOrder);
          if (!clientId || parsed.clientId === clientId) {
            foundMap.set(parsed.id, parsed);
          }
        }
      }

      // 2. Resultados da busca por ID exato
      for (let i = 1; i < settled.length; i++) {
        const docRes = settled[i];
        if (docRes.status === 'fulfilled' && docRes.value?.exists?.()) {
          const parsed = normalizeServiceOrderStatus({
            id: docRes.value.id,
            ...(docRes.value.data() as any)
          } as ServiceOrder);
          if (!clientId || parsed.clientId === clientId) {
            foundMap.set(parsed.id, parsed);
          }
        }
      }

      return sortOrdersByCreationDateDesc(Array.from(foundMap.values()));
    } catch (e) {
      handleFirestoreError(e, OperationType.LIST, COLLECTIONS.SERVICE_ORDERS);
      throw e;
    }
  },

  // Busca sob demanda de O.S. por uma lista de addressIds (usa chunks de 30 no operador 'in' do Firestore)
  async findServiceOrdersByAddressIds(addressIds: string[], clientId?: string): Promise<ServiceOrder[]> {
    const uniqueIds = Array.from(new Set(addressIds.map(id => String(id || '').trim()).filter(Boolean)));
    if (uniqueIds.length === 0) return [];

    const baseRef = collection(db, COLLECTIONS.SERVICE_ORDERS);
    const chunks: string[][] = [];
    for (let i = 0; i < uniqueIds.length; i += 30) {
      chunks.push(uniqueIds.slice(i, i + 30));
    }

    try {
      const settled = await Promise.allSettled(
        chunks.map(chunk => getDocs(query(baseRef, where('addressId', 'in', chunk)), 25000))
      );

      const foundMap = new Map<string, ServiceOrder>();
      for (const res of settled) {
        if (res.status === 'fulfilled' && res.value?.docs) {
          for (const d of res.value.docs) {
            const parsed = normalizeServiceOrderStatus({ id: d.id, ...(d.data() as any) } as ServiceOrder);
            if (!clientId || parsed.clientId === clientId) {
              foundMap.set(parsed.id, parsed);
            }
          }
        }
      }

      return sortOrdersByCreationDateDesc(Array.from(foundMap.values()));
    } catch (e) {
      handleFirestoreError(e, OperationType.LIST, COLLECTIONS.SERVICE_ORDERS);
      throw e;
    }
  },

  // Consulta sob demanda para o Relatório Avançado de O.S. (busca apenas o recorte definido pelos filtros)
  async queryServiceOrdersForReport(filters: {
    clientId?: string;
    addressId?: string;
    status?: string;
    serviceCompany?: string;
    type?: string;
    workshopFilter?: 'all' | 'workshop_only' | 'standard_only';
    startDate?: string;
    endDate?: string;
    technicianId?: string;
  }): Promise<ServiceOrder[]> {
    const baseRef = collection(db, COLLECTIONS.SERVICE_ORDERS);
    try {
      // Seleciona o filtro mais restritivo para executar no servidor sem depender de índices compostos
      let serverQuery: any = null;
      if (filters.addressId && filters.addressId !== 'all') {
        serverQuery = query(baseRef, where('addressId', '==', filters.addressId));
      } else if (filters.clientId && filters.clientId !== 'all') {
        serverQuery = query(baseRef, where('clientId', '==', filters.clientId));
      } else if (filters.workshopFilter === 'workshop_only') {
        serverQuery = query(baseRef, where('isWorkshop', '==', true));
      } else if (filters.status && filters.status !== 'all' && filters.status !== 'aberta' && filters.status !== 'tech_finalized') {
        serverQuery = query(baseRef, where('status', '==', filters.status));
      } else if (filters.serviceCompany && filters.serviceCompany !== 'all') {
        serverQuery = query(baseRef, where('serviceCompany', '==', filters.serviceCompany));
      } else if (filters.type && filters.type !== 'all') {
        serverQuery = query(baseRef, where('type', '==', filters.type));
      }

      if (serverQuery) {
        const snapshot = await getDocs(serverQuery, 35000);
        const orders = snapshot.docs.map((d: any) =>
          normalizeServiceOrderStatus({ id: d.id, ...(d.data() as any) } as ServiceOrder)
        );
        return sortOrdersByCreationDateDesc(orders);
      }

      // Quando o usuário filtra exclusivamente por Período, Técnico ou "Sem Oficina", busca em lotes via getServiceOrders
      const allOrders = await this.getServiceOrders(
        filters.clientId && filters.clientId !== 'all' ? filters.clientId : undefined
      );
      return allOrders;
    } catch (e) {
      handleFirestoreError(e, OperationType.LIST, COLLECTIONS.SERVICE_ORDERS);
      throw e;
    }
  },

  // Busca mídias pesadas (fotos e assinaturas Base64) da O.S. sob demanda na subcoleção dedicada
  async getServiceOrderMedia(orderId: string): Promise<{
    photos?: string[];
    clientSignature?: string;
    techSignature?: string;
  } | null> {
    if (!orderId) return null;
    const cacheKey = `service_order_media_${orderId}`;
    return getCachedData(cacheKey, async () => {
      try {
        const mediaRef = doc(db, COLLECTIONS.SERVICE_ORDERS, orderId, 'media', 'attachments');
        const snap = await getDoc(mediaRef, 20000);
        if (snap.exists()) {
          const data = snap.data() as any;
          return {
            photos: Array.isArray(data.photos) ? data.photos : [],
            clientSignature: data.clientSignature || undefined,
            techSignature: data.techSignature || undefined
          };
        }
        return null;
      } catch (e) {
        console.warn(`[getServiceOrderMedia] Não foi possível carregar mídia sob demanda da O.S. ${orderId}:`, e);
        return null;
      }
    }, 5 * 60 * 1000);
  },

  // Hidrata uma O.S. com fotos e assinaturas sob demanda (retrocompatível com O.S. antigas que ainda têm mídia inline)
  async hydrateServiceOrderMedia(order: ServiceOrder): Promise<ServiceOrder> {
    if (!order || !order.id) return order;
    const needsMedia =
      Boolean(order.mediaExternalized) ||
      (Boolean(order.hasClientSignature) && !order.clientSignature) ||
      (Boolean(order.hasTechSignature) && !order.techSignature) ||
      ((order.photoCount || 0) > 0 && (!order.photos || order.photos.length === 0));

    if (!needsMedia) return order;

    const media = await this.getServiceOrderMedia(order.id);
    if (!media) return order;

    return {
      ...order,
      photos: (order.photos && order.photos.length > 0) ? order.photos : (media.photos || []),
      clientSignature: order.clientSignature || media.clientSignature,
      techSignature: order.techSignature || media.techSignature
    };
  },

  // Migração segura em lotes para mover fotos/assinaturas Base64 de O.S. antigas para a subcoleção sob demanda
  async optimizeServiceOrdersMedia(
    orders: ServiceOrder[],
    onProgress?: (stats: { processed: number; total: number; migrated: number; failed: number }) => void
  ): Promise<{ total: number; migrated: number; failed: number }> {
    const legacyHeavy = orders.filter(o =>
      Boolean(o && o.id) &&
      (
        Boolean(o.clientSignature && String(o.clientSignature).trim().length > 0) ||
        Boolean(o.techSignature && String(o.techSignature).trim().length > 0) ||
        (Array.isArray(o.photos) && o.photos.length > 0)
      )
    );

    const total = legacyHeavy.length;
    let processed = 0;
    let migrated = 0;
    let failed = 0;

    if (total === 0) {
      return { total: 0, migrated: 0, failed: 0 };
    }

    const CONCURRENCY = 4;
    for (let i = 0; i < legacyHeavy.length; i += CONCURRENCY) {
      const batch = legacyHeavy.slice(i, i + CONCURRENCY);
      await Promise.all(
        batch.map(async (order) => {
          try {
            const mediaPayload: any = { updatedAt: serverTimestamp() };
            const hasPhotos = Array.isArray(order.photos) && order.photos.length > 0;
            const hasClientSig = Boolean(order.clientSignature && String(order.clientSignature).trim().length > 0);
            const hasTechSig = Boolean(order.techSignature && String(order.techSignature).trim().length > 0);

            if (hasPhotos) mediaPayload.photos = order.photos;
            if (hasClientSig) mediaPayload.clientSignature = order.clientSignature;
            if (hasTechSig) mediaPayload.techSignature = order.techSignature;

            // 1. Grava primeiro na subcoleção segura (nunca apaga do pai antes de confirmar gravação!)
            const mediaRef = doc(db, COLLECTIONS.SERVICE_ORDERS, order.id, 'media', 'attachments');
            await setDoc(mediaRef, mediaPayload, { merge: true });

            // 2. Remove os campos Base64 pesados do documento principal e grava indicadores leves
            const parentUpdate: any = {
              hasClientSignature: hasClientSig,
              hasTechSignature: hasTechSig,
              photoCount: hasPhotos ? order.photos!.length : 0,
              mediaExternalized: true
            };
            if (hasPhotos) parentUpdate.photos = deleteField();
            if (hasClientSig) parentUpdate.clientSignature = deleteField();
            if (hasTechSig) parentUpdate.techSignature = deleteField();

            await updateDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, order.id), parentUpdate);
            clearCache(`service_order_media_${order.id}`);
            migrated++;
          } catch (err) {
            console.warn(`[optimizeServiceOrdersMedia] Falha ao otimizar O.S. ${order.id}:`, err);
            failed++;
          } finally {
            processed++;
            if (onProgress) {
              try {
                onProgress({ processed, total, migrated, failed });
              } catch {}
            }
          }
        })
      );
    }

    clearCache('service_orders_');
    return { total, migrated, failed };
  },

  async getServiceOrder(id: string): Promise<ServiceOrder | null> {
    try {
      const docSnap = await getDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, id));
      if (docSnap.exists()) {
        const order = normalizeServiceOrderStatus({ id: docSnap.id, ...docSnap.data() } as ServiceOrder);
        return await this.hydrateServiceOrderMedia(order);
      }
      return null;
    } catch (e) {
      handleFirestoreError(e, OperationType.GET, `${COLLECTIONS.SERVICE_ORDERS}/${id}`);
      return null;
    }
  },

  async getServiceOrderSummariesByIds(ids: string[]): Promise<Record<string, { osNumber?: string; clientName?: string; addressStreet?: string }>> {
    const uniqueIds = Array.from(new Set(ids.map((id) => String(id || '').trim()).filter(Boolean))).slice(0, 25);
    const result: Record<string, { osNumber?: string; clientName?: string; addressStreet?: string }> = {};
    if (uniqueIds.length === 0) return result;

    await Promise.all(
      uniqueIds.map(async (id) => {
        try {
          const summary = await getCachedData(
            `service_order_summary_${id}`,
            async () => {
              const docSnap = await getDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, id));
              if (!docSnap.exists()) return null;
              const raw = docSnap.data() as any;
              return {
                osNumber: raw?.osNumber ? String(raw.osNumber) : undefined,
                clientName: raw?.clientName ? String(raw.clientName) : undefined,
                addressStreet: (raw?.addressStreet || raw?.clientAddress) ? String(raw.addressStreet || raw.clientAddress) : undefined,
              };
            },
            15 * 60 * 1000
          );
          if (summary) {
            result[id] = summary;
          }
        } catch {
          // Ignora falhas individuais de leitura ao enriquecer histórico
        }
      })
    );

    return result;
  },

  async getServiceOrderByShareToken(token: string): Promise<ServiceOrder | null> {
    try {
      const cleanToken = String(token || '').trim();
      if (!cleanToken) return null;

      // 1. Tenta buscar via backend endpoint seguro (utiliza Admin SDK no servidor e já hidrata fotos/assinatura sem preços)
      try {
        const apiRes = await fetch(`/api/public/os-by-token?token=${encodeURIComponent(cleanToken)}`);
        if (apiRes.ok) {
          const osData = await apiRes.json();
          if (osData && osData.id) {
            const normalized = normalizeServiceOrderStatus(osData as ServiceOrder);
            // Se o servidor já trouxe as fotos ou não há mídia externa faltante, evita consulta extra redundante
            const hasPhotosAlready = Array.isArray(normalized.photos) && normalized.photos.length > 0;
            const hasSigAlready = Boolean(normalized.clientSignature && normalized.clientSignature.length > 10);
            if ((!normalized.photoCount || hasPhotosAlready) && (!normalized.hasClientSignature || hasSigAlready)) {
              return normalized;
            }
            return await this.hydrateServiceOrderMedia(normalized);
          }
        }
      } catch (apiErr) {
        console.warn('[dataService] Falha ao consultar endpoint público de O.S., usando fallback do client SDK:', apiErr);
      }

      // 2. Extração direta de ID caso o token esteja no formato codificado com o ID da O.S.
      const tokenParts = cleanToken.split('_');
      if (cleanToken.startsWith('sign_os_OS_') && tokenParts.length >= 5) {
        const candidateIds = [
          `OS_${tokenParts[3]}_${tokenParts[4]}`,
          `OS_${tokenParts[2]}_${tokenParts[3]}`
        ];
        for (const extractedId of candidateIds) {
          try {
            const directSnap = await getDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, extractedId));
            if (directSnap.exists()) {
              const rawData = directSnap.data();
              if (rawData?.shareSignatureToken === cleanToken) {
                return await this.hydrateServiceOrderMedia(
                  normalizeServiceOrderStatus({ id: directSnap.id, ...rawData } as ServiceOrder)
                );
              }
            }
          } catch {}
        }
      }

      // 3. Consulta no Firestore por shareSignatureToken
      try {
        const q = query(
          collection(db, COLLECTIONS.SERVICE_ORDERS),
          where('shareSignatureToken', '==', cleanToken)
        );
        const snap = await getDocs(q);
        if (!snap.empty) {
          const d = snap.docs[0];
          return await this.hydrateServiceOrderMedia(
            normalizeServiceOrderStatus({ id: d.id, ...d.data() } as ServiceOrder)
          );
        }
      } catch {}

      return null;
    } catch (e) {
      console.error('Erro ao buscar O.S. por token de compartilhamento:', e);
      return null;
    }
  },

  async addServiceOrder(order: ServiceOrder) {
    try {
      // PRESERVAÇÃO RIGOROSA DA DATA DE CRIAÇÃO ORIGINAL E IDENTIDADE DO TÉCNICO:
      // O único critério de ordenamento da O.S. é a data de criação.
      // Edições posteriores (updatedAt) NUNCA podem alterar ou sobrescrever a data de criação original.
      let finalCreatedAt = order.createdAt;
      let existingDocData: any = null;

      // Se não veio no objeto ou se for edição de documento existente, recupera a criação original e dados prévios
      if (order.id) {
        try {
          const existingSnap = await getDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, order.id));
          if (existingSnap.exists()) {
            existingDocData = existingSnap.data();
            if (!finalCreatedAt) {
              finalCreatedAt = existingDocData?.createdAt || existingDocData?.openedAt;
            }
          }
        } catch {
          // fallback silencioso
        }
      }

      // Se ainda não existir (ordem verdadeiramente nova), usa openedAt ou string ISO consistente para ordenação uniforme no Firestore
      if (!finalCreatedAt) {
        finalCreatedAt = order.openedAt || new Date().toISOString();
      }

      // Garante recuperação do técnico executor titular (technicianId) caso venha em branco
      let finalTechId = order.technicianId || existingDocData?.technicianId;
      if (!finalTechId) {
        const openerCandidate = order.openedBy || existingDocData?.openedBy;
        if (openerCandidate && openerCandidate !== 'ADMIN' && openerCandidate !== 'Administrativo') {
          finalTechId = openerCandidate;
        } else if (order.authenticatedTeam || existingDocData?.authenticatedTeam) {
          const teamStr = order.authenticatedTeam || existingDocData?.authenticatedTeam || '';
          const match = teamStr.match(/Técnico:\s*([^/]+)/i);
          if (match && match[1]) {
            finalTechId = match[1].trim();
          }
        }
      }

      // REGRA: Somente o sistema administrativo tem autonomia para finalizar uma O.S.
      // Caso uma O.S. venha como 'finalizada' sem adminFinalized: true, força 'aberta' e techFinalized: true
      const normalizedInput = normalizeServiceOrderStatus({
        ...order,
        technicianId: finalTechId || undefined
      });

      // Externaliza fotos e assinaturas Base64 para subcoleção dedicada (mantém documento principal super leve para listagens!)
      const hasPhotos = Array.isArray(normalizedInput.photos) && normalizedInput.photos.length > 0;
      const hasClientSig = Boolean(normalizedInput.clientSignature && String(normalizedInput.clientSignature).trim().length > 0);
      const hasTechSig = Boolean(normalizedInput.techSignature && String(normalizedInput.techSignature).trim().length > 0);

      let mediaStoredExternally = false;
      if (hasPhotos || hasClientSig || hasTechSig || existingDocData?.mediaExternalized) {
        try {
          const mediaPayload: any = {
            photos: Array.isArray(normalizedInput.photos) ? normalizedInput.photos : [],
            updatedAt: serverTimestamp()
          };
          if (hasClientSig) mediaPayload.clientSignature = normalizedInput.clientSignature;
          else if (normalizedInput.clientSignature === '') mediaPayload.clientSignature = '';
          if (hasTechSig) mediaPayload.techSignature = normalizedInput.techSignature;
          else if (normalizedInput.techSignature === '') mediaPayload.techSignature = '';

          await setDoc(
            doc(db, COLLECTIONS.SERVICE_ORDERS, order.id, 'media', 'attachments'),
            mediaPayload,
            { merge: true }
          );
          mediaStoredExternally = true;
          clearCache(`service_order_media_${order.id}`);
        } catch (mediaErr) {
          console.warn('[addServiceOrder] Fallback para gravação inline da mídia:', mediaErr);
        }
      }

      const preservedWorkshopCallId = normalizedInput.linkedWorkshopCallId || existingDocData?.linkedWorkshopCallId;
      const { photos: _p, clientSignature: _cs, techSignature: _ts, ...lightOrderFields } = normalizedInput;
      const cleanOrder: any = clean({
        ...(mediaStoredExternally ? lightOrderFields : normalizedInput),
        ...(preservedWorkshopCallId ? { linkedWorkshopCallId: preservedWorkshopCallId } : {}),
        hasClientSignature: hasClientSig,
        hasTechSignature: hasTechSig,
        photoCount: hasPhotos ? normalizedInput.photos!.length : 0,
        mediaExternalized: mediaStoredExternally,
        createdAt: finalCreatedAt,
        updatedAt: serverTimestamp()
      });

      if (mediaStoredExternally && existingDocData) {
        if (existingDocData.photos !== undefined) cleanOrder.photos = deleteField();
        if (existingDocData.clientSignature !== undefined) cleanOrder.clientSignature = deleteField();
        if (existingDocData.techSignature !== undefined) cleanOrder.techSignature = deleteField();
      }

      await setDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, order.id), cleanOrder, { merge: true });

      // Sincronização automática do Chamado de Oficina vinculado à O.S.
      // Regra confirmada: finalizar a O.S. com OFICINA ativo mantém o chamado ABERTO; só conclui ao desmarcar OFICINA.
      let syncedWorkshopCallId = preservedWorkshopCallId;
      try {
        syncedWorkshopCallId = await this.syncWorkshopCallForServiceOrder(
          {
            ...normalizedInput,
            linkedWorkshopCallId: preservedWorkshopCallId
          },
          existingDocData
        );
      } catch (wsSyncErr) {
        console.warn(`[addServiceOrder] Falha na sincronização do chamado de oficina da O.S. ${order.id}:`, wsSyncErr);
      }

      // Registro detalhado e legível no histórico de auditoria
      const isFinalizeAction = normalizedInput.adminFinalized || normalizedInput.status === 'finalizada' || normalizedInput.status === 'pre_finalizada';
      const isTechAction = Boolean(normalizedInput.techFinalized && !existingDocData?.techFinalized);
      const actionType = isFinalizeAction ? 'Finalize' : (existingDocData ? 'Update' : 'Create');

      const historySummary: any = {
        osNumber: normalizedInput.osNumber ? `#${normalizedInput.osNumber}` : `#${order.id}`,
        client: normalizedInput.clientName || 'Cliente',
        address: normalizedInput.addressStreet || 'Endereço',
        status: normalizedInput.status || 'aberta',
        isWorkshop: normalizedInput.isWorkshop ? 'Sim (Oficina)' : 'Não',
        totalValue: typeof normalizedInput.totalValue === 'number' ? `R$ ${normalizedInput.totalValue.toFixed(2)}` : 'R$ 0,00',
        technician: (normalizedInput as any).technicianName || (normalizedInput as any).technician1 || normalizedInput.technicianId || 'Não atribuído',
        type: normalizedInput.type || 'Manutenção Corretiva',
        ...(normalizedInput.equipmentName ? { equipment: normalizedInput.equipmentName } : {}),
        ...(normalizedInput.description ? { description: String(normalizedInput.description).slice(0, 240) } : {}),
        ...(normalizedInput.diagnosis ? { diagnosis: String(normalizedInput.diagnosis).slice(0, 240) } : {}),
        ...(normalizedInput.solution ? { solution: String(normalizedInput.solution).slice(0, 240) } : {}),
        servicesCount: Array.isArray(normalizedInput.services) ? normalizedInput.services.length : 0,
        productsCount: Array.isArray(normalizedInput.products) ? normalizedInput.products.length : 0
      };

      if (isFinalizeAction) {
        historySummary.actionDetails = 'Finalizada formalmente pelo Administrativo';
      } else if (isTechAction) {
        historySummary.actionDetails = 'Atendimento concluído pelo Técnico em campo';
      } else if (existingDocData) {
        historySummary.actionDetails = 'Ordem de Serviço editada e salva';
      } else {
        historySummary.actionDetails = 'Nova Ordem de Serviço cadastrada';
      }

      await historyService.log(order.id, 'ServiceOrder', actionType, historySummary);
      clearCache('service_orders_');

      // Dispara notificação para o sistema administrativo quando a O.S. for atendida/finalizada por técnico
      const wasTechFinalizedBefore = Boolean(existingDocData?.techFinalized);
      const isTechFinalizedNow = Boolean(normalizedInput.techFinalized);
      const isNewTechOrder = !existingDocData && normalizedInput.openedBy && !isStaffName(normalizedInput.openedBy);

      if ((isTechFinalizedNow && !wasTechFinalizedBefore) || (isNewTechOrder && isTechFinalizedNow)) {
        this.sendOSAttendedNotification(normalizedInput).catch(console.error);
      }

      return { linkedWorkshopCallId: syncedWorkshopCallId };
    } catch (e) {
      handleFirestoreError(e, OperationType.CREATE, COLLECTIONS.SERVICE_ORDERS);
    }
  },

  // Unificação automática: O.S. marcada como OFICINA <-> Chamado vinculado em serviceCalls
  async syncWorkshopCallForServiceOrder(
    order: ServiceOrder,
    existingOrderData?: any
  ): Promise<string | undefined> {
    if (!order || !order.id) return existingOrderData?.linkedWorkshopCallId;

    const isWorkshopNow = Boolean(order.isWorkshop);
    const isCancelledNow = order.status === 'cancelada';
    let linkedCallId: string | undefined = order.linkedWorkshopCallId || existingOrderData?.linkedWorkshopCallId;
    let existingCallSnap: any = null;

    // 1. Localiza chamado vinculado pelo ID salvo na O.S.
    if (linkedCallId) {
      try {
        const snap = await getDoc(doc(db, COLLECTIONS.SERVICE_CALLS, linkedCallId));
        if (snap.exists()) {
          existingCallSnap = snap;
        } else {
          linkedCallId = undefined;
        }
      } catch {
        // segue para consulta por linkedServiceOrderId
      }
    }

    // 2. Fallback de deduplicação: procura por linkedServiceOrderId == order.id
    if (!existingCallSnap) {
      try {
        const q = query(
          collection(db, COLLECTIONS.SERVICE_CALLS),
          where('linkedServiceOrderId', '==', order.id),
          limit(1)
        );
        const snap = await getDocs(q);
        if (!snap.empty) {
          existingCallSnap = snap.docs[0];
          linkedCallId = existingCallSnap.id;
        }
      } catch {}
    }

    const osLabel = order.osNumber && order.osNumber !== '00000' ? `#${order.osNumber}` : `#${order.id}`;
    const actorName = (
      auth.currentUser?.displayName ||
      auth.currentUser?.email?.split('@')[0] ||
      order.openedBy ||
      'SISTEMA'
    ).toUpperCase();

    // Caso A: O.S. cancelada -> cancela o chamado de oficina vinculado se ainda estiver aberto
    if (isCancelledNow) {
      if (existingCallSnap && linkedCallId) {
        const callData = existingCallSnap.data() as ServiceCall;
        const st = String(callData.status || '').toLowerCase();
        const isClosed = st === 'resolved' || st === 'cancelled' || st === ServiceCallStatus.RESOLVED || st === ServiceCallStatus.CANCELLED;
        if (!isClosed) {
          const existingComments = Array.isArray(callData.comments) ? callData.comments : [];
          await updateDoc(doc(db, COLLECTIONS.SERVICE_CALLS, linkedCallId), {
            status: ServiceCallStatus.CANCELLED,
            resolvedAt: Timestamp.now(),
            resolvedBy: actorName,
            resolutionNotes: `ORDEM DE SERVIÇO ${osLabel} CANCELADA.`,
            comments: [
              ...existingComments,
              {
                id: `comm_ws_cancel_${Date.now()}`,
                authorId: auth.currentUser?.uid || 'system',
                authorName: actorName,
                authorRole: 'system',
                content: `Chamado cancelado automaticamente pois a O.S. ${osLabel} foi cancelada.`,
                createdAt: new Date()
              }
            ]
          });
          await historyService.log(linkedCallId, 'ServiceCall', 'Update', {
            status: ServiceCallStatus.CANCELLED,
            linkedServiceOrderId: order.id,
            actionDetails: `Cancelamento automático pela O.S. ${osLabel}`
          });
          clearCache('service_calls_');
          void this.syncActivePublicCallsShareIfExists();
        }
      }
      return linkedCallId;
    }

    // Caso B: OFICINA ATIVO na O.S. -> cria chamado automático (se não existir) ou reabre (se estava fechado)
    // Obs.: se a O.S. for finalizada com isWorkshop = true, o chamado continua ABERTO até desmarcar OFICINA.
    if (isWorkshopNow) {
      const equipParts = [
        order.equipmentName,
        order.equipmentBrand,
        order.equipmentBtus,
        order.equipmentSector ? `SETOR: ${order.equipmentSector}` : '',
        order.equipmentPatrimony ? `PATRIMÔNIO: ${order.equipmentPatrimony}` : ''
      ].filter(Boolean);

      const problemText = (order.description || '').trim();
      const diagnosisText = (order.diagnosis || '').trim();
      const descLines: string[] = [`[OFICINA • O.S. ${osLabel}]`];
      if (equipParts.length > 0) descLines.push(`EQUIPAMENTO: ${equipParts.join(' • ')}`);
      if (problemText) descLines.push(`PROBLEMA: ${problemText}`);
      if (diagnosisText && diagnosisText.toUpperCase() !== problemText.toUpperCase()) {
        descLines.push(`DIAGNÓSTICO: ${diagnosisText}`);
      }
      const autoDescription = descLines.join('\n');

      const forecastDate =
        typeof order.plannedDate === 'string' && order.plannedDate.trim().length >= 10
          ? order.plannedDate.trim().substring(0, 10)
          : '';

      if (!existingCallSnap || !linkedCallId) {
        if (!order.clientId || !order.addressId) {
          return undefined;
        }
        const newCallPayload: any = clean({
          clientId: order.clientId,
          addressId: order.addressId,
          clientName: order.clientName || 'Cliente',
          addressLabel: order.addressStreet || order.clientAddress || '',
          description: autoDescription,
          status: ServiceCallStatus.OPEN,
          priority: ServiceCallPriority.MEDIUM,
          isWorkshop: true,
          linkedServiceOrderId: order.id,
          linkedOsNumber: order.osNumber && order.osNumber !== '00000' ? order.osNumber : order.id,
          forecastDate,
          comments: [
            {
              id: `comm_ws_open_${Date.now()}`,
              authorId: auth.currentUser?.uid || 'system',
              authorName: actorName,
              authorRole: 'system',
              content: `Chamado de OFICINA gerado automaticamente a partir da O.S. ${osLabel}.`,
              createdAt: new Date()
            }
          ],
          createdAt: serverTimestamp()
        });

        const createdRef = await addDoc(collection(db, COLLECTIONS.SERVICE_CALLS), newCallPayload);
        await updateDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, order.id), {
          linkedWorkshopCallId: createdRef.id
        });
        await historyService.log(createdRef.id, 'ServiceCall', 'Create', {
          ...newCallPayload,
          actionDetails: `Gerado automaticamente pela O.S. ${osLabel} (OFICINA)`
        });
        clearCache('service_calls_');
        clearCache('service_orders_');
        void this.syncActivePublicCallsShareIfExists();
        return createdRef.id;
      }

      // Já existe chamado vinculado: nunca duplica!
      const callData = existingCallSnap.data() as ServiceCall;
      const st = String(callData.status || '').toLowerCase();
      const isClosed = st === 'resolved' || st === 'cancelled' || st === ServiceCallStatus.RESOLVED || st === ServiceCallStatus.CANCELLED;
      const desiredOsNumber = order.osNumber && order.osNumber !== '00000' ? order.osNumber : order.id;

      const patch: Record<string, any> = {};
      if (callData.linkedOsNumber !== desiredOsNumber) patch.linkedOsNumber = desiredOsNumber;
      if (!callData.isWorkshop) patch.isWorkshop = true;

      if (isClosed) {
        const existingComments = Array.isArray(callData.comments) ? callData.comments : [];
        patch.status = ServiceCallStatus.OPEN;
        patch.resolvedAt = null;
        patch.comments = [
          ...existingComments,
          {
            id: `comm_ws_reopen_${Date.now()}`,
            authorId: auth.currentUser?.uid || 'system',
            authorName: actorName,
            authorRole: 'system',
            content: `Status OFICINA reativado na O.S. ${osLabel} — chamado reaberto automaticamente.`,
            createdAt: new Date()
          }
        ];
      }

      if (Object.keys(patch).length > 0) {
        await updateDoc(doc(db, COLLECTIONS.SERVICE_CALLS, linkedCallId), patch);
        clearCache('service_calls_');
        void this.syncActivePublicCallsShareIfExists();
      }

      if (existingOrderData?.linkedWorkshopCallId !== linkedCallId) {
        await updateDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, order.id), {
          linkedWorkshopCallId: linkedCallId
        });
      }

      return linkedCallId;
    }

    // Caso C: OFICINA DESATIVADO na O.S. -> conclui (RESOLVIDO) automaticamente o chamado vinculado
    if (existingCallSnap && linkedCallId) {
      const callData = existingCallSnap.data() as ServiceCall;
      const st = String(callData.status || '').toLowerCase();
      const isAlreadyClosed = st === 'resolved' || st === 'cancelled' || st === ServiceCallStatus.RESOLVED || st === ServiceCallStatus.CANCELLED;
      if (!isAlreadyClosed) {
        const existingComments = Array.isArray(callData.comments) ? callData.comments : [];
        await updateDoc(doc(db, COLLECTIONS.SERVICE_CALLS, linkedCallId), {
          status: ServiceCallStatus.RESOLVED,
          resolvedAt: Timestamp.now(),
          resolvedBy: actorName,
          resolutionNotes: `STATUS OFICINA DESATIVADO NA O.S. ${osLabel}.`,
          comments: [
            ...existingComments,
            {
              id: `comm_ws_resolve_${Date.now()}`,
              authorId: auth.currentUser?.uid || 'system',
              authorName: actorName,
              authorRole: 'system',
              content: `Chamado concluído automaticamente pois o status OFICINA foi desativado na O.S. ${osLabel}.`,
              createdAt: new Date()
            }
          ]
        });
        await historyService.log(linkedCallId, 'ServiceCall', 'Update', {
          status: ServiceCallStatus.RESOLVED,
          linkedServiceOrderId: order.id,
          actionDetails: `Concluído automaticamente ao desativar OFICINA na O.S. ${osLabel}`
        });
        clearCache('service_calls_');
        void this.syncActivePublicCallsShareIfExists();
      }
    }

    return linkedCallId;
  },

  async updateServiceOrder(id: string, data: Partial<ServiceOrder>, options?: { skipWorkshopSync?: boolean }) {
    try {
      // NUNCA sobrescreve createdAt ao atualizar/editar a O.S.
      const { createdAt: _ignoredCreatedAt, photos, clientSignature, techSignature, ...restData } = data;
      const hasMediaUpdate = photos !== undefined || clientSignature !== undefined || techSignature !== undefined;

      let mediaStoredExternally = false;
      if (hasMediaUpdate) {
        try {
          const mediaPayload: any = { updatedAt: serverTimestamp() };
          if (photos !== undefined) mediaPayload.photos = Array.isArray(photos) ? photos : [];
          if (clientSignature !== undefined) mediaPayload.clientSignature = clientSignature || '';
          if (techSignature !== undefined) mediaPayload.techSignature = techSignature || '';

          await setDoc(
            doc(db, COLLECTIONS.SERVICE_ORDERS, id, 'media', 'attachments'),
            mediaPayload,
            { merge: true }
          );
          mediaStoredExternally = true;
          clearCache(`service_order_media_${id}`);
        } catch (mediaErr) {
          console.warn('[updateServiceOrder] Fallback para gravação inline da mídia:', mediaErr);
        }
      }

      const cleanData: any = clean({
        ...restData,
        ...(!mediaStoredExternally && photos !== undefined ? { photos } : {}),
        ...(!mediaStoredExternally && clientSignature !== undefined ? { clientSignature } : {}),
        ...(!mediaStoredExternally && techSignature !== undefined ? { techSignature } : {}),
        ...(photos !== undefined ? { photoCount: Array.isArray(photos) ? photos.length : 0 } : {}),
        ...(clientSignature !== undefined ? { hasClientSignature: Boolean(clientSignature && String(clientSignature).trim().length > 0) } : {}),
        ...(techSignature !== undefined ? { hasTechSignature: Boolean(techSignature && String(techSignature).trim().length > 0) } : {}),
        ...(mediaStoredExternally ? { mediaExternalized: true } : {}),
        updatedAt: serverTimestamp()
      });

      if (mediaStoredExternally) {
        if (photos !== undefined) cleanData.photos = deleteField();
        if (clientSignature !== undefined) cleanData.clientSignature = deleteField();
        if (techSignature !== undefined) cleanData.techSignature = deleteField();
      }

      await updateDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, id), cleanData);

      // Sincroniza chamado de oficina quando isWorkshop ou cancelamento for alterado via updateServiceOrder
      let fetchedExistingForHistory: any = null;
      if (!options?.skipWorkshopSync && (data.isWorkshop !== undefined || data.status === 'cancelada')) {
        try {
          const snap = await getDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, id));
          if (snap.exists()) {
            fetchedExistingForHistory = snap.data();
            const fullOrder = { id, ...fetchedExistingForHistory, ...data } as ServiceOrder;
            await this.syncWorkshopCallForServiceOrder(fullOrder, fetchedExistingForHistory);
          }
        } catch (wsErr) {
          console.warn(`[updateServiceOrder] Falha ao sincronizar chamado de oficina da O.S. ${id}:`, wsErr);
        }
      }

      const isCancel = data.status === 'cancelada';
      const isFinalize = !isCancel && (data.status === 'finalizada' || data.adminFinalized || data.status === 'pre_finalizada');
      const actionName = isCancel ? 'Cancel' : (isFinalize ? 'Finalize' : 'Update');

      const resolvedOsNum = data.osNumber || fetchedExistingForHistory?.osNumber || (id && !id.startsWith('OS_') ? id : undefined);
      const resolvedClient = data.clientName || fetchedExistingForHistory?.clientName;
      const resolvedAddress = data.addressStreet || data.clientAddress || fetchedExistingForHistory?.addressStreet || fetchedExistingForHistory?.clientAddress;

      const historySummary: any = {};
      if (resolvedOsNum) historySummary.osNumber = `#${String(resolvedOsNum).replace(/^#/, '')}`;
      if (resolvedClient) historySummary.client = resolvedClient;
      if (resolvedAddress) historySummary.address = resolvedAddress;
      if (data.status) historySummary.status = data.status;
      if (data.isWorkshop !== undefined) historySummary.isWorkshop = data.isWorkshop ? 'Sim (Oficina)' : 'Não';
      if (data.totalValue !== undefined) historySummary.totalValue = `R$ ${Number(data.totalValue).toFixed(2)}`;
      if (data.technicianId) historySummary.technician = data.technicianId;
      historySummary.actionDetails = isCancel
        ? 'Ordem de serviço cancelada'
        : isFinalize
          ? 'Finalização da O.S.'
          : 'Edição e atualização da O.S.';

      if (auth.currentUser) {
        try {
          await historyService.log(id, 'ServiceOrder', actionName, historySummary);
        } catch (histErr) {
          console.warn('[updateServiceOrder] Aviso ao gravar histórico:', histErr);
        }
      }
      clearCache('service_orders_');
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.SERVICE_ORDERS}/${id}`);
    }
  },

  async cancelServiceOrder(id: string) {
    try {
      let existingData: any = null;
      try {
        const snap = await getDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, id));
        if (snap.exists()) existingData = snap.data();
      } catch {}

      const cleanData = clean({
        status: 'cancelada',
        isWorkshop: false,
        updatedAt: serverTimestamp()
      });
      await updateDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, id), cleanData);

      // Cancela também eventual chamado de oficina vinculado a esta O.S.
      try {
        await this.syncWorkshopCallForServiceOrder(
          { ...(existingData || {}), id, status: 'cancelada', isWorkshop: false } as ServiceOrder,
          existingData
        );
      } catch (wsErr) {
        console.warn(`[cancelServiceOrder] Falha ao cancelar chamado de oficina da O.S. ${id}:`, wsErr);
      }

      const resolvedOsNumber = existingData?.osNumber
        ? `#${String(existingData.osNumber).replace(/^#/, '')}`
        : (id && !id.startsWith('OS_') ? `#${id}` : undefined);
      const cancelHistory: Record<string, any> = {};
      if (resolvedOsNumber) cancelHistory.osNumber = resolvedOsNumber;
      if (existingData?.clientName) cancelHistory.client = existingData.clientName;
      if (existingData?.addressStreet || existingData?.clientAddress) {
        cancelHistory.address = existingData.addressStreet || existingData.clientAddress;
      }
      cancelHistory.actionDetails = 'Ordem de serviço cancelada';

      await historyService.log(id, 'ServiceOrder', 'Cancel', cancelHistory);
      clearCache('service_orders_');
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.SERVICE_ORDERS}/${id}`);
    }
  },

  async reopenServiceOrder(id: string) {
    try {
      let existingData: any = null;
      try {
        const snap = await getDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, id));
        if (snap.exists()) existingData = snap.data();
      } catch {}

      const cleanData = clean({
        status: 'aberta',
        adminFinalized: false,
        updatedAt: serverTimestamp()
      });
      await updateDoc(doc(db, COLLECTIONS.SERVICE_ORDERS, id), cleanData);

      const resolvedOsNumber = existingData?.osNumber
        ? `#${String(existingData.osNumber).replace(/^#/, '')}`
        : (id && !id.startsWith('OS_') ? `#${id}` : undefined);
      const reopenHistory: Record<string, any> = {};
      if (resolvedOsNumber) reopenHistory.osNumber = resolvedOsNumber;
      if (existingData?.clientName) reopenHistory.client = existingData.clientName;
      if (existingData?.addressStreet || existingData?.clientAddress) {
        reopenHistory.address = existingData.addressStreet || existingData.clientAddress;
      }
      reopenHistory.actionDetails = 'Ordem de serviço reaberta preservando todos os dados';

      await historyService.log(id, 'ServiceOrder', 'Reopen', reopenHistory);
      clearCache('service_orders_');
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.SERVICE_ORDERS}/${id}`);
    }
  },

  async deleteServiceOrder(id: string) {
    // Por segurança e rastreabilidade, O.S. não é excluída fisicamente; é marcada como cancelada
    return this.cancelServiceOrder(id);
  },

  // ==========================================
  // CATÁLOGO DE PRODUTOS E SERVIÇOS DE O.S.
  // ==========================================

  async getServiceCatalogItems(): Promise<ServiceCatalogItem[]> {
    return getCachedData('service_catalog_items', async () => {
      try {
        const q = query(collection(db, COLLECTIONS.SERVICE_CATALOG));
        const snapshot = await getDocs(q);
        if (snapshot.empty) {
          // Inicializa com os itens padrões pré-definidos caso o catálogo esteja vazio
          const defaultItems: Omit<ServiceCatalogItem, 'id'>[] = [
            {
              code: '61',
              description: 'MANUTENCAO NIVEL 2- MANUTENCAO DE CARENAGEM,FILTRO DE AR, BANDEJA DE DRENO, APLICACAO DE ANTIBACTERICIDA COM JATEAMENTO DA EVAPORADORA SPLIT 12.000 BTUS',
              type: 'service',
              unit: 'UN',
              defaultPrice: 77.25,
              defaultDiscountPercent: 59.34,
              order: 0,
              active: true,
              clientPrices: {}
            },
            {
              code: '62',
              description: 'MANUTENCAO NIVEL 2- MANUTENCAO DE CARENAGEM,FILTRO DE AR, BANDEJA DE DRENO, APLICACAO DE ANTIBACTERICIDA COM JATEAMENTO DA EVAPORADORA SPLIT 18.000 A 30.000 BTUS',
              type: 'service',
              unit: 'UN',
              defaultPrice: 95.00,
              defaultDiscountPercent: 0,
              order: 1,
              active: true,
              clientPrices: {}
            },
            {
              code: '63',
              description: 'CARGA DE GAS FLUIDO REFRIGERANTE R410A / R22',
              type: 'service',
              unit: 'UN',
              defaultPrice: 150.00,
              defaultDiscountPercent: 0,
              order: 2,
              active: true,
              clientPrices: {}
            },
            {
              code: '64',
              description: 'CONSERTO DE PLACA ELETRONICA OU REPARO ELETRICO',
              type: 'service',
              unit: 'UN',
              defaultPrice: 120.00,
              defaultDiscountPercent: 0,
              order: 3,
              active: true,
              clientPrices: {}
            },
            {
              code: '336',
              description: 'GAS FLUIDO REF R410 DUGOLD 11,30KG',
              type: 'product',
              category: 'GASES REFRIGERANTES',
              unit: 'KG',
              defaultPrice: 42.65,
              defaultDiscountPercent: 0,
              order: 4,
              active: true,
              clientPrices: {}
            },
            {
              code: '337',
              description: 'GAS FLUIDO R22 DUGOLD 13,6KG',
              type: 'product',
              category: 'GASES REFRIGERANTES',
              unit: 'KG',
              defaultPrice: 48.50,
              defaultDiscountPercent: 0,
              order: 5,
              active: true,
              clientPrices: {}
            },
            {
              code: '338',
              description: 'CAPACITOR DE PARTIDA PARA COMPRESSOR',
              type: 'product',
              category: 'CAPACITORES & ELÉTRICA',
              unit: 'UN',
              defaultPrice: 35.00,
              defaultDiscountPercent: 0,
              order: 6,
              active: true,
              clientPrices: {}
            },
            {
              code: '339',
              description: 'SENSORS DE TEMPERATURA E DEGELO',
              type: 'product',
              category: 'SENSORES & ELETRÔNICOS',
              unit: 'UN',
              defaultPrice: 15.00,
              defaultDiscountPercent: 0,
              order: 7,
              active: true,
              clientPrices: {}
            }
          ];

          const seededItems: ServiceCatalogItem[] = [];
          for (const item of defaultItems) {
            try {
              const safeId = `catalog_${item.code}`;
              const docRef = doc(db, COLLECTIONS.SERVICE_CATALOG, safeId);
              await setDoc(docRef, {
                ...clean(item),
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp()
              }, { merge: true });
              seededItems.push({ id: safeId, ...item });
            } catch (seedErr) {
              console.warn('Erro ao semear item padrão:', seedErr);
            }
          }
          if (seededItems.length > 0) {
            return seededItems;
          }
        }

        // Mapeamento e agrupamento por código para detectar e eliminar duplicidades
        const itemsByCode = new Map<string, Array<{ id: string; data: any }>>();
        const duplicateIdsToDelete: string[] = [];
        const canonicalItemsToSave: ServiceCatalogItem[] = [];

        snapshot.docs.forEach(docSnap => {
          const rawData = docSnap.data() as any;
          const codeClean = String(rawData.code ?? '').trim().toUpperCase();
          if (!codeClean) return;

          // Corrige bug legado onde o item 336 (Gás R410) estava com desconto indevido de 74.61%
          let defaultDiscount = rawData.defaultDiscountPercent;
          const updatedClientPrices = { ...(rawData.clientPrices || {}) };
          let hasPriceChange = false;
          if (codeClean === '336' && (rawData.defaultDiscountPercent === 74.61 || Object.values(updatedClientPrices).some((cp: any) => cp?.discountPercent === 74.61))) {
            Object.keys(updatedClientPrices).forEach(cId => {
              if (updatedClientPrices[cId]?.discountPercent === 74.61) {
                updatedClientPrices[cId] = { ...updatedClientPrices[cId], discountPercent: 0 };
                hasPriceChange = true;
              }
            });
            defaultDiscount = rawData.defaultDiscountPercent === 74.61 ? 0 : rawData.defaultDiscountPercent;
            updateDoc(docSnap.ref, { 
              defaultDiscountPercent: defaultDiscount,
              ...(hasPriceChange ? { clientPrices: updatedClientPrices } : {})
            }).catch(console.error);
          }

          const catalogItem = {
            id: docSnap.id,
            ...rawData,
            code: codeClean,
            defaultDiscountPercent: defaultDiscount,
            clientPrices: updatedClientPrices
          };

          if (!itemsByCode.has(codeClean)) {
            itemsByCode.set(codeClean, []);
          }
          itemsByCode.get(codeClean)!.push({ id: docSnap.id, data: catalogItem });
        });

        const deduplicatedItems: ServiceCatalogItem[] = [];

        itemsByCode.forEach((group, code) => {
          const targetSafeId = `catalog_${code.replace(/[^A-Z0-9_-]/g, '_')}`;

          if (group.length === 1) {
            const single = group[0];
            const itemObj: ServiceCatalogItem = {
              ...single.data,
              id: targetSafeId,
              code
            };
            deduplicatedItems.push(itemObj);

            // Se o ID original do documento não era o ID canônico determinístico, agenda migração
            if (single.id !== targetSafeId) {
              duplicateIdsToDelete.push(single.id);
              canonicalItemsToSave.push(itemObj);
            }
          } else {
            // Mais de um item com o mesmo código encontrado! Unifica dados e escolhe a versão canônica:
            // 1. Quem tem mais preços diferenciados por cliente configurados
            // 2. Quem tem categoria ou descrição mais longa
            // 3. Quem foi atualizado mais recentemente
            group.sort((a, b) => {
              const cpA = Object.keys(a.data.clientPrices || {}).length;
              const cpB = Object.keys(b.data.clientPrices || {}).length;
              if (cpA !== cpB) return cpB - cpA;

              const descA = (a.data.description || '').length;
              const descB = (b.data.description || '').length;
              if (descA !== descB) return descB - descA;

              const timeA = a.data.updatedAt?.toMillis?.() || a.data.createdAt?.toMillis?.() || 0;
              const timeB = b.data.updatedAt?.toMillis?.() || b.data.createdAt?.toMillis?.() || 0;
              return timeB - timeA;
            });

            // Mesclar todos os preços por contrato de todas as cópias duplicadas para não perder nada
            const mergedClientPrices: Record<string, ClientPriceOverride> = {};
            for (let i = group.length - 1; i >= 0; i--) {
              Object.assign(mergedClientPrices, group[i].data.clientPrices || {});
            }

            const canonicalBase = group[0].data;
            const unifiedCanonical: ServiceCatalogItem = {
              ...canonicalBase,
              id: targetSafeId,
              code,
              clientPrices: mergedClientPrices
            };

            deduplicatedItems.push(unifiedCanonical);
            canonicalItemsToSave.push(unifiedCanonical);

            // Todos os IDs de documentos duplicados são marcados para exclusão definitiva
            group.forEach(gItem => {
              if (gItem.id !== targetSafeId) {
                duplicateIdsToDelete.push(gItem.id);
              }
            });
          }
        });

        // Limpeza assíncrona garantida no Firestore das duplicatas encontradas
        if (duplicateIdsToDelete.length > 0 || canonicalItemsToSave.length > 0) {
          (async () => {
            try {
              // 1. Grava os itens canônicos com ID determinístico
              for (let i = 0; i < canonicalItemsToSave.length; i += 400) {
                const chunk = canonicalItemsToSave.slice(i, i + 400);
                const batch = writeBatch(db);
                chunk.forEach(item => {
                  const docRef = doc(db, COLLECTIONS.SERVICE_CATALOG, item.id);
                  batch.set(docRef, clean({
                    ...item,
                    updatedAt: serverTimestamp()
                  }), { merge: true });
                });
                await batch.commit();
              }

              // 2. Remove todos os documentos duplicados com IDs antigos/redundantes
              for (let i = 0; i < duplicateIdsToDelete.length; i += 400) {
                const chunk = duplicateIdsToDelete.slice(i, i + 400);
                const batch = writeBatch(db);
                chunk.forEach(dupId => {
                  batch.delete(doc(db, COLLECTIONS.SERVICE_CATALOG, dupId));
                });
                await batch.commit();
              }
              console.log(`[getServiceCatalogItems] Unificados ${duplicateIdsToDelete.length} itens duplicados no Firestore com sucesso.`);
            } catch (cleanupErr) {
              console.error('Erro na limpeza/unificação de duplicatas do catálogo:', cleanupErr);
            }
          })();
        }

        return deduplicatedItems.sort((a, b) => {
          const orderA = a.order !== undefined && a.order !== null ? a.order : 999999;
          const orderB = b.order !== undefined && b.order !== null ? b.order : 999999;
          if (orderA !== orderB) return orderA - orderB;
          return String(a.code || '').localeCompare(String(b.code || ''), undefined, { numeric: true });
        });
      } catch (e) {
        console.error('Error fetching service catalog items:', e);
        return [];
      }
    });
  },

  async deduplicateServiceCatalogItems(): Promise<{ removedCount: number; remainingCount: number }> {
    try {
      const q = query(collection(db, COLLECTIONS.SERVICE_CATALOG));
      const snapshot = await getDocs(q);
      const itemsByCode = new Map<string, Array<{ id: string; data: any }>>();
      const duplicateIds: string[] = [];
      const canonicalItemsToSave: ServiceCatalogItem[] = [];

      snapshot.docs.forEach(docSnap => {
        const data = docSnap.data();
        const code = String(data.code ?? '').trim().toUpperCase();
        if (!code) return;
        if (!itemsByCode.has(code)) itemsByCode.set(code, []);
        itemsByCode.get(code)!.push({ id: docSnap.id, data: { id: docSnap.id, ...data, code } });
      });

      itemsByCode.forEach((group, code) => {
        const targetSafeId = `catalog_${code.replace(/[^A-Z0-9_-]/g, '_')}`;

        if (group.length > 1) {
          group.sort((a, b) => {
            const cpA = Object.keys(a.data.clientPrices || {}).length;
            const cpB = Object.keys(b.data.clientPrices || {}).length;
            if (cpA !== cpB) return cpB - cpA;
            return (b.data.description || '').length - (a.data.description || '').length;
          });

          // Unifica clientPrices de todas as instâncias
          const mergedPrices: Record<string, ClientPriceOverride> = {};
          for (let i = group.length - 1; i >= 0; i--) {
            Object.assign(mergedPrices, group[i].data.clientPrices || {});
          }

          const canonical = {
            ...group[0].data,
            id: targetSafeId,
            code,
            clientPrices: mergedPrices
          };
          canonicalItemsToSave.push(canonical);

          group.forEach(gItem => {
            if (gItem.id !== targetSafeId) {
              duplicateIds.push(gItem.id);
            }
          });
        } else {
          const single = group[0];
          if (single.id !== targetSafeId) {
            duplicateIds.push(single.id);
            canonicalItemsToSave.push({ ...single.data, id: targetSafeId, code });
          }
        }
      });

      // Salva os canônicos primeiro
      if (canonicalItemsToSave.length > 0) {
        for (let i = 0; i < canonicalItemsToSave.length; i += 400) {
          const chunk = canonicalItemsToSave.slice(i, i + 400);
          const batch = writeBatch(db);
          chunk.forEach(item => {
            batch.set(doc(db, COLLECTIONS.SERVICE_CATALOG, item.id), clean({
              ...item,
              updatedAt: serverTimestamp()
            }), { merge: true });
          });
          await batch.commit();
        }
      }

      // Exclui duplicatas antigas
      if (duplicateIds.length > 0) {
        for (let i = 0; i < duplicateIds.length; i += 400) {
          const chunk = duplicateIds.slice(i, i + 400);
          const batch = writeBatch(db);
          chunk.forEach(id => {
            batch.delete(doc(db, COLLECTIONS.SERVICE_CATALOG, id));
          });
          await batch.commit();
        }
      }

      clearCache('service_catalog_items');
      return { removedCount: duplicateIds.length, remainingCount: itemsByCode.size };
    } catch (e) {
      console.error('Error deduplicating service catalog:', e);
      throw e;
    }
  },

  async addServiceCatalogItem(item: Omit<ServiceCatalogItem, 'id'> & { id?: string }) {
    try {
      const codeClean = String(item.code ?? '').trim().toUpperCase();
      if (!codeClean) {
        throw new Error('O código do item é obrigatório.');
      }

      const safeId = `catalog_${codeClean.replace(/[^A-Z0-9_-]/g, '_')}`;

      // Validação estrita: Consulta catálogo em busca de qualquer item com o mesmo código
      const q = query(collection(db, COLLECTIONS.SERVICE_CATALOG));
      const existingSnap = await getDocs(q);
      const conflictDoc = existingSnap.docs.find(d => {
        const dCode = String(d.data().code ?? '').trim().toUpperCase();
        return dCode === codeClean && d.id !== safeId && (!item.id || d.id !== item.id);
      });

      if (conflictDoc) {
        const conflictData = conflictDoc.data();
        throw new Error(`Já existe um produto ou serviço cadastrado com o código #${codeClean} ("${conflictData.description || ''}"). Cada item deve ter um código único.`);
      }

      const cleanData = clean({
        ...item,
        code: codeClean,
        description: (item.description || '').trim().toUpperCase(),
        unit: (item.unit || 'UN').trim().toUpperCase(),
        type: item.type || 'service',
        category: item.category ? item.category.trim().toUpperCase() : '',
        defaultPrice: Number(item.defaultPrice) || 0,
        defaultDiscountPercent: Number(item.defaultDiscountPercent) || 0,
        active: item.active !== false,
        order: item.order !== undefined && item.order !== null ? Number(item.order) : Date.now(),
        clientPrices: item.clientPrices || {},
        createdAt: item.createdAt || serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      
      // Utiliza ID determinístico baseado no código para blindagem contra criação de múltiplos documentos
      await setDoc(doc(db, COLLECTIONS.SERVICE_CATALOG, safeId), cleanData, { merge: true });
      await historyService.log(safeId, 'ServiceCatalogItem', 'Create', { code: item.code, description: item.description });
      clearCache('service_catalog_items');
      return safeId;
    } catch (e) {
      handleFirestoreError(e, OperationType.CREATE, COLLECTIONS.SERVICE_CATALOG);
    }
  },

  async updateServiceCatalogItem(id: string, data: Partial<ServiceCatalogItem>) {
    try {
      let targetId = id;
      if (data.code) {
        const codeClean = String(data.code).trim().toUpperCase();
        const newSafeId = `catalog_${codeClean.replace(/[^A-Z0-9_-]/g, '_')}`;

        // Validação estrita contra outros itens usando o mesmo código
        const q = query(collection(db, COLLECTIONS.SERVICE_CATALOG));
        const existingSnap = await getDocs(q);
        const conflictingDoc = existingSnap.docs.find(d => {
          const dCode = String(d.data().code ?? '').trim().toUpperCase();
          return dCode === codeClean && d.id !== id && d.id !== newSafeId;
        });

        if (conflictingDoc) {
          const conflictingData = conflictingDoc.data();
          throw new Error(`O código #${codeClean} já está cadastrado para outro item ("${conflictingData.description || ''}"). Cada produto ou serviço deve ter um código único.`);
        }

        // Se o código mudou e o ID atual era o safeId antigo, migra para o novo safeId
        if (id !== newSafeId) {
          const oldDocSnap = await getDoc(doc(db, COLLECTIONS.SERVICE_CATALOG, id));
          const oldData = oldDocSnap.exists() ? oldDocSnap.data() : {};
          
          const cleanData = clean({
            ...oldData,
            ...data,
            code: codeClean,
            ...(data.description ? { description: data.description.trim().toUpperCase() } : {}),
            ...(data.unit ? { unit: data.unit.trim().toUpperCase() } : {}),
            ...(data.category !== undefined ? { category: data.category ? data.category.trim().toUpperCase() : '' } : {}),
            ...(data.defaultPrice !== undefined ? { defaultPrice: Number(data.defaultPrice) || 0 } : {}),
            ...(data.defaultDiscountPercent !== undefined ? { defaultDiscountPercent: Number(data.defaultDiscountPercent) || 0 } : {}),
            ...(data.order !== undefined ? { order: Number(data.order) } : {}),
            updatedAt: serverTimestamp()
          });

          await setDoc(doc(db, COLLECTIONS.SERVICE_CATALOG, newSafeId), cleanData, { merge: true });
          await deleteDoc(doc(db, COLLECTIONS.SERVICE_CATALOG, id));
          await historyService.log(newSafeId, 'ServiceCatalogItem', 'Update', { ...data, oldId: id });
          clearCache('service_catalog_items');
          return;
        }
      }

      const cleanData = clean({
        ...data,
        ...(data.code ? { code: String(data.code).trim().toUpperCase() } : {}),
        ...(data.description ? { description: data.description.trim().toUpperCase() } : {}),
        ...(data.unit ? { unit: data.unit.trim().toUpperCase() } : {}),
        ...(data.category !== undefined ? { category: data.category ? data.category.trim().toUpperCase() : '' } : {}),
        ...(data.defaultPrice !== undefined ? { defaultPrice: Number(data.defaultPrice) || 0 } : {}),
        ...(data.defaultDiscountPercent !== undefined ? { defaultDiscountPercent: Number(data.defaultDiscountPercent) || 0 } : {}),
        ...(data.order !== undefined ? { order: Number(data.order) } : {}),
        updatedAt: serverTimestamp()
      });
      await updateDoc(doc(db, COLLECTIONS.SERVICE_CATALOG, id), cleanData);
      await historyService.log(id, 'ServiceCatalogItem', 'Update', data);
      clearCache('service_catalog_items');
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.SERVICE_CATALOG}/${id}`);
    }
  },

  async reorderServiceCatalogItems(orderedItemIds: string[]) {
    try {
      const batch = writeBatch(db);
      orderedItemIds.forEach((id, index) => {
        const docRef = doc(db, COLLECTIONS.SERVICE_CATALOG, id);
        batch.update(docRef, {
          order: index,
          updatedAt: serverTimestamp()
        });
      });
      await batch.commit();
      clearCache('service_catalog_items');
    } catch (e) {
      console.error('Error reordering service catalog items:', e);
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.SERVICE_CATALOG}/reorder`);
    }
  },

  async deleteServiceCatalogItem(id: string) {
    try {
      await deleteDoc(doc(db, COLLECTIONS.SERVICE_CATALOG, id));
      await historyService.log(id, 'ServiceCatalogItem', 'Delete', { message: 'Item removido do catálogo' });
      clearCache('service_catalog_items');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, `${COLLECTIONS.SERVICE_CATALOG}/${id}`);
    }
  },

  async updateServiceCatalogClientPrices(itemId: string, clientId: string, priceData: ClientPriceOverride | null) {
    try {
      const docRef = doc(db, COLLECTIONS.SERVICE_CATALOG, itemId);
      const docSnap = await getDoc(docRef);
      if (!docSnap.exists()) return;
      const current = docSnap.data() as ServiceCatalogItem;
      const clientPrices = { ...(current.clientPrices || {}) };
      if (priceData === null) {
        delete clientPrices[clientId];
      } else {
        clientPrices[clientId] = {
          price: Number(priceData.price) || 0,
          discountPercent: priceData.discountPercent !== undefined ? Number(priceData.discountPercent) || 0 : 0
        };
      }
      await updateDoc(docRef, {
        clientPrices,
        updatedAt: serverTimestamp()
      });
      await historyService.log(itemId, 'ServiceCatalogItem', 'UpdateClientPrice', { clientId, priceData });
      clearCache('service_catalog_items');
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.SERVICE_CATALOG}/${itemId}`);
    }
  },

  async renameServiceCatalogCategory(oldCategory: string, newCategory: string, itemType?: 'service' | 'product'): Promise<number> {
    try {
      const oldCatClean = (oldCategory || '').trim().toUpperCase();
      const newCatClean = (newCategory || '').trim().toUpperCase();
      if (!oldCatClean || !newCatClean || oldCatClean === newCatClean) return 0;
      
      const q = query(collection(db, COLLECTIONS.SERVICE_CATALOG));
      const snapshot = await getDocs(q);
      const matchingDocs = snapshot.docs.filter(d => {
        const data = d.data();
        const catMatch = (data.category || '').trim().toUpperCase() === oldCatClean;
        if (!catMatch) return false;
        if (itemType && data.type !== itemType) return false;
        return true;
      });
      
      let count = 0;
      for (const docSnap of matchingDocs) {
        await updateDoc(docSnap.ref, {
          category: newCatClean,
          updatedAt: serverTimestamp()
        });
        count++;
      }
      if (count > 0) {
        await historyService.log('category_manager', 'ServiceCatalog', 'RenameCategory', {
          oldCategory: oldCatClean,
          newCategory: newCatClean,
          itemType: itemType || 'all',
          affectedItemsCount: count
        });
      }
      clearCache('service_catalog_items');
      return count;
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.SERVICE_CATALOG}/categories`);
      return 0;
    }
  },

  async deleteServiceCatalogCategory(category: string, reassignToCategory?: string, itemType?: 'service' | 'product'): Promise<number> {
    try {
      const targetCatClean = (category || '').trim().toUpperCase();
      const reassignClean = reassignToCategory ? reassignToCategory.trim().toUpperCase() : '';
      if (!targetCatClean) return 0;

      const q = query(collection(db, COLLECTIONS.SERVICE_CATALOG));
      const snapshot = await getDocs(q);
      const matchingDocs = snapshot.docs.filter(d => {
        const data = d.data();
        const catMatch = (data.category || '').trim().toUpperCase() === targetCatClean;
        if (!catMatch) return false;
        if (itemType && data.type !== itemType) return false;
        return true;
      });

      let count = 0;
      for (const docSnap of matchingDocs) {
        await updateDoc(docSnap.ref, {
          category: reassignClean || '',
          updatedAt: serverTimestamp()
        });
        count++;
      }
      if (count > 0) {
        await historyService.log('category_manager', 'ServiceCatalog', 'DeleteCategory', {
          deletedCategory: targetCatClean,
          reassignedTo: reassignClean || null,
          itemType: itemType || 'all',
          affectedItemsCount: count
        });
      }
      clearCache('service_catalog_items');
      return count;
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, `${COLLECTIONS.SERVICE_CATALOG}/categories`);
      return 0;
    }
  },

  // ----------------------------------------------------
  // ROUTE EXPENSES (Despesas de Rotas e Viagens)
  // ----------------------------------------------------

  async getRouteExpenses(month?: string, routeName?: string, technicianId?: string): Promise<RouteExpense[]> {
    const cacheKey = `route_expenses_${month || 'all'}_${routeName || 'all'}_${technicianId || 'all'}`;
    return getCachedData(cacheKey, async () => {
      try {
        let q = query(collection(db, COLLECTIONS.ROUTE_EXPENSES));
        if (month) {
          q = query(q, where('month', '==', month));
        }
        if (routeName) {
          q = query(q, where('routeName', '==', routeName));
        }
        if (technicianId) {
          q = query(q, where('technicianId', '==', technicianId));
        }
        const snapshot = await getDocs(q);
        const expenses = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as RouteExpense));
        // Sort descending by date
        expenses.sort((a, b) => {
          const dateA = a.expenseDate || '';
          const dateB = b.expenseDate || '';
          return dateB.localeCompare(dateA);
        });
        return expenses;
      } catch (e) {
        handleFirestoreError(e, OperationType.LIST, COLLECTIONS.ROUTE_EXPENSES);
        return [];
      }
    });
  },

  async getAllRouteExpenses(): Promise<RouteExpense[]> {
    return this.getRouteExpenses();
  },

  async saveRouteExpense(expense: Omit<RouteExpense, 'id'> & { id?: string }): Promise<string> {
    try {
      const now = new Date();
      if (expense.id) {
        const docRef = doc(db, COLLECTIONS.ROUTE_EXPENSES, expense.id);
        await setDoc(docRef, clean({
          ...expense,
          updatedAt: serverTimestamp()
        }), { merge: true });
        await historyService.log(expense.id, 'RouteExpense', 'Update', expense);
        clearCache('route_expenses_');
        return expense.id;
      } else {
        const collRef = collection(db, COLLECTIONS.ROUTE_EXPENSES);
        const newDocRef = await addDoc(collRef, clean({
          ...expense,
          status: expense.status || 'pending',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp()
        }));
        await historyService.log(newDocRef.id, 'RouteExpense', 'Create', expense);
        clearCache('route_expenses_');
        return newDocRef.id;
      }
    } catch (e) {
      handleFirestoreError(e, OperationType.WRITE, COLLECTIONS.ROUTE_EXPENSES);
      throw e;
    }
  },

  async deleteRouteExpense(id: string): Promise<void> {
    try {
      const docRef = doc(db, COLLECTIONS.ROUTE_EXPENSES, id);
      await deleteDoc(docRef);
      await historyService.log(id, 'RouteExpense', 'Delete', { id });
      clearCache('route_expenses_');
    } catch (e) {
      handleFirestoreError(e, OperationType.DELETE, COLLECTIONS.ROUTE_EXPENSES);
      throw e;
    }
  },

  async updateRouteExpenseStatus(
    id: string, 
    status: RouteExpenseStatus, 
    reviewNotes?: string, 
    reviewerName?: string, 
    reviewerId?: string
  ): Promise<void> {
    try {
      const docRef = doc(db, COLLECTIONS.ROUTE_EXPENSES, id);
      const updatePayload: any = {
        status,
        updatedAt: serverTimestamp()
      };
      if (reviewerName) updatePayload.reviewedByName = reviewerName;
      if (reviewerId) updatePayload.reviewedBy = reviewerId;
      if (reviewNotes !== undefined) updatePayload.reviewNotes = reviewNotes;
      updatePayload.reviewedAt = serverTimestamp();

      await updateDoc(docRef, clean(updatePayload));
      await historyService.log(id, 'RouteExpense', 'UpdateStatus', { status, reviewNotes, reviewerName });
      clearCache('route_expenses_');
    } catch (e) {
      handleFirestoreError(e, OperationType.UPDATE, COLLECTIONS.ROUTE_EXPENSES);
      throw e;
    }
  },

  subscribeRouteExpenses(callback: (expenses: RouteExpense[]) => void, month?: string): () => void {
    try {
      let q = query(collection(db, COLLECTIONS.ROUTE_EXPENSES));
      if (month) {
        q = query(q, where('month', '==', month));
      }
      return onSnapshot(q, (snapshot) => {
        const expenses = snapshot.docs.map(d => ({ id: d.id, ...d.data() } as RouteExpense));
        expenses.sort((a, b) => {
          const dateA = a.expenseDate || '';
          const dateB = b.expenseDate || '';
          return dateB.localeCompare(dateA);
        });
        clearCache('route_expenses_');
        callback(expenses);
      }, (error) => {
        console.warn('Erro na assinatura em tempo real de despesas de rotas:', error);
      });
    } catch (err) {
      console.error('Falha ao inicializar listener de despesas:', err);
      return () => {};
    }
  }
};
