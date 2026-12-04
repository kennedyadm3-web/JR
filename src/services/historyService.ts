import { collection, addDoc, query, orderBy, limit, getDocs } from 'firebase/firestore';
import { db, auth } from '../lib/firebase';
import { usageTelemetry, estimatePayloadBytes, estimateSnapshotBytes } from './usageTelemetry';

export interface HistoryLogEntry {
  id: string;
  entityId: string;
  entityType: string;
  action: string;
  changes: any;
  userId: string;
  timestamp: string;
}

export const historyService = {
  async log(entityId: string, entityType: string, action: string, changes: any, customUser?: string) {
    try {
      let resolvedUser = customUser?.trim();
      if (!resolvedUser) {
        resolvedUser = auth.currentUser?.email || 
          (typeof window !== 'undefined' ? (localStorage.getItem('lefrio_user_email') || localStorage.getItem('user_email')) : null) || 
          'Administrativo';
      }

      const payload = {
        entityId,
        entityType,
        action,
        changes,
        userId: resolvedUser,
        timestamp: new Date().toISOString()
      };
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      await addDoc(collection(db, 'editHistory'), payload);
      const latencyMs = Math.max(0, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0));
      const est = estimatePayloadBytes(payload);
      usageTelemetry.recordWrite({
        collection: 'editHistory',
        operation: 'write_add',
        docsCount: 1,
        docBytes: est.docBytes,
        imageBytes: est.imageBytes,
        latencyMs,
      });
    } catch (e) {
      console.error('History log error:', e);
    }
  },

  async getLogs(limitCount = 120): Promise<HistoryLogEntry[]> {
    try {
      const q = query(collection(db, 'editHistory'), orderBy('timestamp', 'desc'), limit(limitCount));
      const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const snapshot = await getDocs(q);
      const latencyMs = Math.max(0, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0));
      const est = estimateSnapshotBytes(snapshot);
      const fromCache = Boolean(snapshot?.metadata?.fromCache);
      usageTelemetry.recordRead({
        collection: 'editHistory',
        operation: 'read_query',
        docsCount: est.docsCount,
        billedReads: fromCache ? 0 : Math.max(1, est.docsCount),
        docBytes: est.docBytes,
        imageBytes: est.imageBytes,
        latencyMs,
        fromCache,
      });
      return snapshot.docs.map(doc => ({ id: doc.id, ...(doc.data() as any) })) as HistoryLogEntry[];
    } catch (e) {
      console.error('Erro ao buscar histórico:', e);
      return [];
    }
  }
};
