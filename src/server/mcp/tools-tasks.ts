import { randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import {
  checklistItemSchema,
  contextSchema,
  prioritySchema,
  recurrenceSchema,
  taskStatusSchema,
} from '@/lib/schemas';
import { getNextDueDate, MAX_TAGS_PER_TASK, normalizeTag, sortTasks, type TaskSort } from '@/lib/tasks';
import type { AttachmentMeta, ChecklistItem, Priority, Recurrence, TaskStatus } from '@/types/task';
import { errorResult, okResult, serializeTask } from './serializers';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato de fecha esperado: YYYY-MM-DD');
const hhmmTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Formato de hora esperado: HH:mm (24h)');

function normalizeTags(tags: string[] | undefined): string[] {
  if (!tags) return [];
  const unique = new Set<string>();
  for (const tag of tags) {
    const clean = normalizeTag(tag);
    if (clean && unique.size < MAX_TAGS_PER_TASK) unique.add(clean);
  }
  return Array.from(unique);
}

async function resolveTicketsContext(db: Firestore, ownerUid: string): Promise<string> {
  try {
    const snap = await db.collection('users').doc(ownerUid).collection('settings').doc('app').get();
    const ctx = snap.get('ticketsContext');
    if (typeof ctx === 'string' && ctx.length > 0 && ctx.length <= 64) return ctx;
  } catch {
    // Fallback al predeterminado
  }
  return 'Trabajo';
}

export function registerTaskTools(server: McpServer, db: Firestore, ownerUid: string) {
  const ownerRef = db.collection('users').doc(ownerUid);
  const tasksRef = ownerRef.collection('tasks');

  server.registerTool(
    'list_tasks',
    {
      title: 'Listar tareas y tickets',
      description:
        'Lista tareas del Kanban y/o tickets en TaskMe con filtros por contexto, estado, prioridad, proyecto, vencidas o texto.',
      inputSchema: {
        context: contextSchema.optional().describe('ID del contexto (p. ej. Trabajo, Estudio o uno personalizado).'),
        status: taskStatusSchema.optional().describe('Filtrar por estado: Pendiente, Haciendo o Hecho.'),
        priority: prioritySchema.optional().describe('Filtrar por prioridad: baja, media o alta.'),
        projectId: z.string().max(64).optional().describe('Filtrar por ID de proyecto.'),
        isTicket: z.boolean().optional().describe('true = solo tickets; false = solo tareas; omitido = ambos.'),
        onlyOverdue: z.boolean().optional().describe('true = solo tareas/tickets vencidos sin completar.'),
        query: z.string().max(200).optional().describe('Búsqueda por título, descripción, etiquetas, acción o solicitante.'),
        sort: z.enum(['smart', 'due', 'priority', 'recent']).optional().describe('Ordenamiento (por defecto: smart).'),
        limit: z.number().int().min(1).max(200).optional().describe('Máximo de resultados (por defecto 50).'),
      },
    },
    async (args) => {
      const snap = await tasksRef.get();
      const search = args.query?.trim().toLowerCase();

      const items = snap.docs
        .map((doc) => ({ serialized: serializeTask(doc), rawCreatedAt: doc.get('createdAt') }))
        .filter(({ serialized }) => {
          if (args.context && serialized.context !== args.context) return false;
          if (args.status && serialized.status !== args.status) return false;
          if (args.priority && serialized.priority !== args.priority) return false;
          if (args.projectId && serialized.projectId !== args.projectId) return false;
          if (typeof args.isTicket === 'boolean' && serialized.isTicket !== args.isTicket) return false;
          if (args.onlyOverdue && !serialized.isOverdue) return false;
          if (search) {
            const haystack = [
              serialized.title,
              serialized.description,
              serialized.requestedAction,
              serialized.requesterName,
              ...serialized.tags,
            ]
              .filter(Boolean)
              .join(' ')
              .toLowerCase();
            if (!haystack.includes(search)) return false;
          }
          return true;
        });

      const sorted = sortTasks(
        items.map(({ serialized, rawCreatedAt }) => ({ ...serialized, createdAtRaw: rawCreatedAt })),
        (args.sort ?? 'smart') as TaskSort
      ).map(({ createdAtRaw: _raw, ...rest }) => rest);

      const limit = args.limit ?? 50;
      const sliced = sorted.slice(0, limit);
      return okResult({ total: sorted.length, returned: sliced.length, items: sliced });
    }
  );

  server.registerTool(
    'get_task',
    {
      title: 'Obtener tarea o ticket',
      description: 'Devuelve el detalle completo de una tarea o ticket por su ID.',
      inputSchema: {
        taskId: z.string().min(1).max(128).describe('ID del documento en users/{uid}/tasks.'),
      },
    },
    async ({ taskId }) => {
      const docSnap = await tasksRef.doc(taskId).get();
      if (!docSnap.exists) return errorResult(`No existe la tarea/ticket "${taskId}".`);
      return okResult(serializeTask(docSnap));
    }
  );

  server.registerTool(
    'create_task',
    {
      title: 'Crear tarea o ticket',
      description:
        'Crea una nueva tarea en el Kanban o un ticket (con isTicket=true). Si pones dueTime o recurrence, debes incluir dueDate.',
      inputSchema: {
        title: z.string().trim().min(1).max(140).describe('Título corto de la tarea o ticket.'),
        description: z.string().trim().max(2000).optional().describe('Descripción o contexto adicional.'),
        priority: prioritySchema.default('media').describe('Prioridad: baja, media o alta.'),
        status: taskStatusSchema.default('Pendiente').describe('Estado inicial: Pendiente, Haciendo o Hecho.'),
        context: contextSchema.optional().describe('ID del contexto. Por defecto Trabajo (o ticketsContext si es ticket).'),
        tags: z.array(z.string().max(40)).max(20).optional().describe('Etiquetas (máx. 5 únicas).'),
        dueDate: isoDate.optional().describe('Fecha límite YYYY-MM-DD.'),
        dueTime: hhmmTime.optional().describe('Hora límite HH:mm (requiere dueDate).'),
        recurrence: recurrenceSchema.optional().describe('Repetición: daily, weekly o monthly (requiere dueDate).'),
        checklist: z
          .array(
            z.object({
              id: z.string().min(1).max(40).optional(),
              text: z.string().trim().min(1).max(200),
              done: z.boolean().default(false),
            })
          )
          .max(30)
          .optional()
          .describe('Subtareas opcionales (máx. 30).'),
        projectId: z.string().trim().min(1).max(64).optional().describe('ID del proyecto asociado.'),
        isTicket: z.boolean().optional().describe('true para crearlo como ticket.'),
        requestedAction: z.string().trim().max(2000).optional().describe('Acción solicitada (para tickets).'),
        requesterName: z.string().trim().max(140).optional().describe('Nombre de quien solicita (para tickets).'),
        reviewDate: isoDate.optional().describe('Fecha de revisión YYYY-MM-DD (para tickets).'),
        referenceUrl: z.string().trim().url().max(2000).optional().describe('URL de referencia (para tickets).'),
      },
    },
    async (args) => {
      if (args.dueTime && !args.dueDate) {
        return errorResult('Para indicar dueTime debes indicar también dueDate (YYYY-MM-DD).');
      }
      if (args.recurrence && !args.dueDate) {
        return errorResult('Una tarea recurrente requiere dueDate (YYYY-MM-DD).');
      }
      if (args.isTicket && !args.requestedAction) {
        return errorResult('Un ticket requiere requestedAction.');
      }

      const contextId = args.context ?? (args.isTicket ? await resolveTicketsContext(db, ownerUid) : 'Trabajo');
      const checklist: ChecklistItem[] | undefined = args.checklist?.map((item) => ({
        id: item.id || randomUUID().slice(0, 12),
        text: item.text,
        done: item.done,
      }));

      const docRef = tasksRef.doc();
      const payload: Record<string, unknown> = {
        userId: ownerUid,
        title: args.title,
        description: args.description ?? '',
        priority: args.priority,
        status: args.status,
        context: contextId,
        tags: normalizeTags(args.tags),
        ...(args.dueDate ? { dueDate: args.dueDate } : {}),
        ...(args.dueTime ? { dueTime: args.dueTime } : {}),
        ...(args.recurrence ? { recurrence: args.recurrence } : {}),
        ...(checklist && checklist.length > 0 ? { checklist } : {}),
        ...(args.projectId ? { projectId: args.projectId } : {}),
        ...(args.isTicket ? { isTicket: true } : {}),
        ...(args.requestedAction ? { requestedAction: args.requestedAction } : {}),
        ...(args.requesterName ? { requesterName: args.requesterName } : {}),
        ...(args.reviewDate ? { reviewDate: args.reviewDate } : {}),
        ...(args.referenceUrl ? { referenceUrl: args.referenceUrl } : {}),
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      };

      await docRef.set(payload);
      const created = await docRef.get();
      return okResult({ created: true, task: serializeTask(created) });
    }
  );

  server.registerTool(
    'update_task',
    {
      title: 'Actualizar tarea o ticket',
      description:
        'Actualiza campos de una tarea o ticket (incluido mover estado o marcar subtareas). Si se marca como "Hecho" una tarea recurrente con dueDate, crea automáticamente la próxima ocurrencia.',
      inputSchema: {
        taskId: z.string().min(1).max(128).describe('ID de la tarea o ticket.'),
        title: z.string().trim().min(1).max(140).optional(),
        description: z.string().trim().max(2000).optional(),
        priority: prioritySchema.optional(),
        status: taskStatusSchema.optional(),
        context: contextSchema.optional(),
        tags: z.array(z.string().max(40)).max(20).optional(),
        dueDate: isoDate.optional(),
        dueTime: hhmmTime.optional(),
        recurrence: recurrenceSchema.optional(),
        checklist: z.array(checklistItemSchema).max(30).optional(),
        projectId: z.string().trim().min(1).max(64).optional(),
        requestedAction: z.string().trim().max(2000).optional(),
        requesterName: z.string().trim().max(140).optional(),
        reviewDate: isoDate.optional(),
        referenceUrl: z.string().trim().url().max(2000).optional(),
        clear: z
          .array(z.enum(['dueDate', 'dueTime', 'recurrence', 'projectId', 'reviewDate', 'referenceUrl']))
          .optional()
          .describe('Campos opcionales a eliminar del documento.'),
      },
    },
    async (args) => {
      const docRef = tasksRef.doc(args.taskId);
      const existingSnap = await docRef.get();
      if (!existingSnap.exists) return errorResult(`No existe la tarea/ticket "${args.taskId}".`);

      const existing = existingSnap.data() ?? {};
      const clearSet = new Set(args.clear ?? []);

      const effectiveDueDate = clearSet.has('dueDate')
        ? undefined
        : args.dueDate ?? (typeof existing.dueDate === 'string' ? existing.dueDate : undefined);
      const effectiveDueTime = clearSet.has('dueTime')
        ? undefined
        : args.dueTime ?? (typeof existing.dueTime === 'string' ? existing.dueTime : undefined);
      const effectiveRecurrence = clearSet.has('recurrence')
        ? undefined
        : args.recurrence ?? (typeof existing.recurrence === 'string' ? (existing.recurrence as Recurrence) : undefined);

      if (effectiveDueTime && !effectiveDueDate) {
        return errorResult('No puedes dejar dueTime sin dueDate (incluye dueDate o limpia dueTime en clear).');
      }
      if (effectiveRecurrence && !effectiveDueDate) {
        return errorResult('No puedes dejar recurrence sin dueDate (incluye dueDate o limpia recurrence en clear).');
      }

      const updates: Record<string, unknown> = {
        updatedAt: FieldValue.serverTimestamp(),
      };
      if (args.title !== undefined) updates.title = args.title;
      if (args.description !== undefined) updates.description = args.description;
      if (args.priority !== undefined) updates.priority = args.priority;
      if (args.status !== undefined) updates.status = args.status;
      if (args.context !== undefined) updates.context = args.context;
      if (args.tags !== undefined) updates.tags = normalizeTags(args.tags);
      if (args.dueDate !== undefined) updates.dueDate = args.dueDate;
      if (args.dueTime !== undefined) updates.dueTime = args.dueTime;
      if (args.recurrence !== undefined) updates.recurrence = args.recurrence;
      if (args.checklist !== undefined) updates.checklist = args.checklist;
      if (args.projectId !== undefined) updates.projectId = args.projectId;
      if (args.requestedAction !== undefined) updates.requestedAction = args.requestedAction;
      if (args.requesterName !== undefined) updates.requesterName = args.requesterName;
      if (args.reviewDate !== undefined) updates.reviewDate = args.reviewDate;
      if (args.referenceUrl !== undefined) updates.referenceUrl = args.referenceUrl;

      for (const field of clearSet) {
        updates[field] = FieldValue.delete();
      }

      await docRef.update(updates);

      let nextOccurrenceId: string | undefined;
      let nextDueDate: string | undefined;
      const previousStatus = existing.status as TaskStatus | undefined;
      if (args.status === 'Hecho' && previousStatus !== 'Hecho' && effectiveRecurrence && effectiveDueDate) {
        nextDueDate = getNextDueDate(effectiveDueDate, effectiveRecurrence);
        const nextDocRef = tasksRef.doc();
        const nextChecklist = Array.isArray(existing.checklist)
          ? (existing.checklist as ChecklistItem[]).map((item) => ({ ...item, done: false }))
          : undefined;
        await nextDocRef.set({
          userId: ownerUid,
          title: args.title ?? existing.title,
          description: args.description ?? existing.description ?? '',
          priority: (args.priority ?? existing.priority ?? 'media') as Priority,
          status: 'Pendiente',
          context: args.context ?? existing.context ?? 'Trabajo',
          tags: args.tags !== undefined ? normalizeTags(args.tags) : Array.isArray(existing.tags) ? existing.tags : [],
          dueDate: nextDueDate,
          ...(effectiveDueTime ? { dueTime: effectiveDueTime } : {}),
          ...(nextChecklist && nextChecklist.length > 0 ? { checklist: nextChecklist } : {}),
          recurrence: effectiveRecurrence,
          ...(!clearSet.has('projectId') && (args.projectId ?? existing.projectId)
            ? { projectId: args.projectId ?? existing.projectId }
            : {}),
          createdAt: FieldValue.serverTimestamp(),
          updatedAt: FieldValue.serverTimestamp(),
        });
        nextOccurrenceId = nextDocRef.id;
      }

      const refreshed = await docRef.get();
      return okResult({
        updated: true,
        task: serializeTask(refreshed),
        ...(nextOccurrenceId ? { nextOccurrence: { id: nextOccurrenceId, dueDate: nextDueDate } } : {}),
      });
    }
  );

  server.registerTool(
    'delete_task',
    {
      title: 'Eliminar tarea o ticket',
      description: 'Elimina permanentemente una tarea o ticket (y sus imágenes adjuntas, si tiene) por ID.',
      inputSchema: {
        taskId: z.string().min(1).max(128).describe('ID de la tarea o ticket a eliminar.'),
      },
    },
    async ({ taskId }) => {
      const docRef = tasksRef.doc(taskId);
      const snap = await docRef.get();
      if (!snap.exists) return errorResult(`No existe la tarea/ticket "${taskId}".`);

      const attachments = (snap.get('attachments') as AttachmentMeta[] | undefined) ?? [];
      const batch = db.batch();
      batch.delete(docRef);
      for (const att of attachments) {
        if (att?.id) batch.delete(ownerRef.collection('attachments').doc(att.id));
      }
      await batch.commit();

      return okResult({ deleted: true, taskId, deletedAttachments: attachments.length });
    }
  );
}
