import {
  collection,
  doc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  where,
} from 'firebase/firestore';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { AuditLog, UserRole } from '../types/models';

export function makeId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now()}_${rand}`.replace(/[^a-zA-Z0-9_-]/g, '');
}

export function clampStr(val: string | undefined | null, max: number): string {
  if (!val) return '';
  return val.trim().slice(0, max);
}

export interface LogAuditEventParams {
  stationId: string;
  action: string;
  operation?: string;
  entityType: string;
  entityId: string;
  businessDate?: string;
  summary: string;
  actorUid: string;
  actorName: string;
  actorRole?: UserRole;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string;
  statusBefore?: string;
  statusAfter?: string;
  sourceScreen?: string;
  requestId?: string;
  idempotencyKey?: string;
  recordVersion?: number;
  approvalReference?: string;
  relatedTransactionIds?: string[];
}

export function buildAuditPayload(id: string, params: LogAuditEventParams): Record<string, unknown> {
  const op = clampStr(params.operation || params.action, 60) || 'mutation';
  const payload: Record<string, unknown> = {
    auditId: id,
    stationId: params.stationId,
    action: op,
    operation: op,
    entityType: clampStr(params.entityType, 60) || 'record',
    entityId: clampStr(params.entityId, 128) || id,
    summary: clampStr(params.summary, 300) || 'Operational action recorded',
    actorUid: params.actorUid,
    actorName: clampStr(params.actorName, 100) || 'Staff',
    actorRole: params.actorRole || 'shift_operator',
    createdAt: serverTimestamp(),
    serverTimestamp: serverTimestamp(),
    clientTimestamp: new Date().toISOString(),
  };

  if (params.businessDate) payload.businessDate = params.businessDate.slice(0, 10);
  if (params.before !== undefined) payload.before = params.before;
  if (params.after !== undefined) payload.after = params.after;
  if (params.reason) payload.reason = clampStr(params.reason, 300);
  if (params.statusBefore) payload.statusBefore = clampStr(params.statusBefore, 40);
  if (params.statusAfter) payload.statusAfter = clampStr(params.statusAfter, 40);
  if (params.sourceScreen) payload.sourceScreen = clampStr(params.sourceScreen, 60);
  if (params.requestId) payload.requestId = clampStr(params.requestId, 100);
  if (params.idempotencyKey) payload.idempotencyKey = clampStr(params.idempotencyKey, 160);
  if (typeof params.recordVersion === 'number') payload.recordVersion = params.recordVersion;
  if (params.approvalReference) payload.approvalReference = clampStr(params.approvalReference, 100);
  if (params.relatedTransactionIds && params.relatedTransactionIds.length > 0) {
    payload.relatedTransactionIds = params.relatedTransactionIds.slice(0, 20);
  }
  return payload;
}

export async function logAuditEvent(params: LogAuditEventParams): Promise<string> {
  const id = makeId('aud');
  const path = `auditLogs/${id}`;
  try {
    await setDoc(doc(db, 'auditLogs', id), buildAuditPayload(id, params));
    return id;
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function fetchAuditLogs(stationId: string, maxRows = 250): Promise<AuditLog[]> {
  const path = 'auditLogs';
  try {
    const q = query(collection(db, path), where('stationId', '==', stationId), limit(maxRows));
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLog, 'id'>) }))
      .sort((a, b) => {
        const at =
          (a.serverTimestamp as { seconds?: number } | undefined)?.seconds ??
          (a.createdAt as { seconds?: number } | undefined)?.seconds ??
          0;
        const bt =
          (b.serverTimestamp as { seconds?: number } | undefined)?.seconds ??
          (b.createdAt as { seconds?: number } | undefined)?.seconds ??
          0;
        return bt - at;
      });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}
