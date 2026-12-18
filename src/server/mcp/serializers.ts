import type { DocumentData, QueryDocumentSnapshot } from 'firebase-admin/firestore';
import { z } from 'zod';
import { getDueMeta } from '@/lib/tasks';
import type { AttachmentMeta, ChecklistItem, Priority, Recurrence, TaskStatus } from '@/types/task';

export const DEFAULT_CONTEXT_RECORDS = [
  { id: 'Trabajo', name: 'Trabajo', color: '#3dbd7d', icon: 'briefcase', order: 0 },
  { id: 'Estudio', name: 'Estudio', color: '#3b82f6', icon: 'graduation', order: 1 },
] as const;

export const NOTE_CATEGORIES = ['Clases', 'Tareas', 'Grupos', 'Trabajo', 'Tickets', 'Otro'] as const;

/** ID seguro de documento Firestore: evita traversal con `/` o `.` / `..`. */
export const safeDocIdSchema = z
  .string()
  .trim()
  .min(1, 'ID requerido')
  .max(128)
  .regex(/^(?!\.\.?$)[^/]+$/, 'ID de documento inválido');

/** ID de contexto seguro (máx. 64 caracteres según firestore.rules). */
export const safeContextIdSchema = z
  .string()
  .trim()
  .min(1, 'Contexto requerido')
  .max(64)
  .regex(/^(?!\.\.?$)[^/]+$/, 'ID de contexto inválido');

/** Anotaciones estándar para herramientas MCP. */
export const TOOL_READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
export const TOOL_MUTATE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false } as const;
export const TOOL_UPDATE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;
export const TOOL_DESTRUCTIVE = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false } as const;

/** Convierte un Timestamp de Firestore (o Date/string) a ISO string. */
export function toIsoString(value: unknown): string | undefined {
  if (!value) return undefined;
  if (typeof value === 'string') return value;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object' && 'toDate' in value && typeof (value as { toDate: () => Date }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (typeof value === 'object' && 'seconds' in value && typeof (value as { seconds: unknown }).seconds === 'number') {
    return new Date((value as { seconds: number }).seconds * 1000).toISOString();
  }
  return undefined;
}

/** Convierte un Timestamp de Firestore a milisegundos para ordenamiento. */
export function toMillis(value: unknown): number {
  const iso = toIsoString(value);
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

function summarizeAttachments(raw: unknown) {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return (raw as AttachmentMeta[]).map(({ id, name, mime, size, width, height }) => ({
    id,
    name,
    mime,
    size,
    width,
    height,
  }));
}

export interface SerializedTask {
  id: string;
  title: string;
  description?: string;
  status: TaskStatus;
  priority: Priority;
  context: string;
  tags: string[];
  dueDate?: string;
  dueTime?: string;
  dueLabel?: string;
  isOverdue: boolean;
  checklist?: ChecklistItem[];
  recurrence?: Recurrence;
  projectId?: string;
  isTicket: boolean;
  requestedAction?: string;
  requesterName?: string;
  reviewDate?: string;
  referenceUrl?: string;
  attachments?: ReturnType<typeof summarizeAttachments>;
  createdAt?: string;
  updatedAt?: string;
}

export function serializeTask(snap: QueryDocumentSnapshot<DocumentData> | { id: string; data: () => DocumentData | undefined }): SerializedTask {
  const data = snap.data() ?? {};
  const dueDate = typeof data.dueDate === 'string' ? data.dueDate : undefined;
  const dueTime = typeof data.dueTime === 'string' ? data.dueTime : undefined;
  const dueMeta = getDueMeta(dueDate, dueTime);
  const status = (data.status as TaskStatus) ?? 'Pendiente';

  return {
    id: snap.id,
    title: String(data.title ?? ''),
    ...(typeof data.description === 'string' && data.description ? { description: data.description } : {}),
    status,
    priority: (data.priority as Priority) ?? 'media',
    context: String(data.context ?? 'Trabajo'),
    tags: Array.isArray(data.tags) ? data.tags.map(String) : [],
    ...(dueDate ? { dueDate } : {}),
    ...(dueTime ? { dueTime } : {}),
    ...(dueMeta ? { dueLabel: dueMeta.label } : {}),
    isOverdue: status !== 'Hecho' && Boolean(dueMeta?.isOverdue),
    ...(Array.isArray(data.checklist) && data.checklist.length > 0 ? { checklist: data.checklist as ChecklistItem[] } : {}),
    ...(typeof data.recurrence === 'string' ? { recurrence: data.recurrence as Recurrence } : {}),
    ...(typeof data.projectId === 'string' && data.projectId ? { projectId: data.projectId } : {}),
    isTicket: Boolean(data.isTicket),
    ...(typeof data.requestedAction === 'string' && data.requestedAction ? { requestedAction: data.requestedAction } : {}),
    ...(typeof data.requesterName === 'string' && data.requesterName ? { requesterName: data.requesterName } : {}),
    ...(typeof data.reviewDate === 'string' && data.reviewDate ? { reviewDate: data.reviewDate } : {}),
    ...(typeof data.referenceUrl === 'string' && data.referenceUrl ? { referenceUrl: data.referenceUrl } : {}),
    ...(summarizeAttachments(data.attachments) ? { attachments: summarizeAttachments(data.attachments) } : {}),
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

export function serializeNote(snap: QueryDocumentSnapshot<DocumentData> | { id: string; data: () => DocumentData | undefined }) {
  const data = snap.data() ?? {};
  return {
    id: snap.id,
    title: String(data.title ?? ''),
    content: String(data.content ?? ''),
    category: String(data.category ?? 'Otro'),
    context: String(data.context ?? 'Trabajo'),
    pinned: Boolean(data.pinned),
    ...(summarizeAttachments(data.attachments) ? { attachments: summarizeAttachments(data.attachments) } : {}),
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

export function serializeRoutine(snap: QueryDocumentSnapshot<DocumentData>) {
  const data = snap.data();
  return {
    id: snap.id,
    title: String(data.title ?? ''),
    startTime: String(data.startTime ?? ''),
    endTime: String(data.endTime ?? ''),
    recurringDays: Array.isArray(data.recurringDays) ? (data.recurringDays as number[]) : [],
    priority: (data.priority as Priority) ?? 'media',
    context: String(data.context ?? 'Trabajo'),
    ...(typeof data.color === 'string' && data.color ? { color: data.color } : {}),
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

export function serializeProject(snap: QueryDocumentSnapshot<DocumentData>) {
  const data = snap.data();
  return {
    id: snap.id,
    name: String(data.name ?? ''),
    category: String(data.category ?? ''),
    color: String(data.color ?? '#3dbd7d'),
    context: String(data.context ?? 'Trabajo'),
    archived: Boolean(data.archived),
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

export function serializeContext(snap: QueryDocumentSnapshot<DocumentData>) {
  const data = snap.data();
  return {
    id: snap.id,
    name: String(data.name ?? snap.id),
    color: String(data.color ?? '#3dbd7d'),
    icon: String(data.icon ?? 'sparkles'),
    order: typeof data.order === 'number' ? data.order : 0,
    createdAt: toIsoString(data.createdAt),
    updatedAt: toIsoString(data.updatedAt),
  };
}

export function okResult(payload: unknown) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }],
  };
}

export function errorResult(message: string) {
  return {
    isError: true,
    content: [{ type: 'text' as const, text: message }],
  };
}
