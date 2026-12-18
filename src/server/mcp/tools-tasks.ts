import { randomUUID } from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { FieldValue, type DocumentData, type Firestore, type UpdateData } from 'firebase-admin/firestore';
import { z } from 'zod';
import {
  checklistItemSchema,
  prioritySchema,
  recurrenceSchema,
  taskStatusSchema,
} from '@/lib/schemas';
import { getNextDueDate, MAX_TAGS_PER_TASK, normalizeTag, sortTasks, type TaskSort } from '@/lib/tasks';
import type { AttachmentMeta, ChecklistItem, Priority, Recurrence, TaskStatus } from '@/types/task';
import {
  errorResult,
  okResult,
  safeContextIdSchema,
  safeDocIdSchema,
  serializeTask,
  TOOL_DESTRUCTIVE,
  TOOL_MUTATE,
  TOOL_READ_ONLY,
  TOOL_UPDATE,
  toMillis,
} from './serializers';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Formato de fecha esperado: YYYY-MM-DD');
const hhmmTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Formato de hora esperado: HH:mm (24h)');

const createTaskInputShape = {
  title: z.string().trim().min(1).max(140).describe('Título corto de la tarea o ticket.'),
  description: z.string().trim().max(2000).optional().describe('Descripción o contexto adicional.'),
  priority: prioritySchema.default('media').describe('Prioridad: baja, media o alta.'),
  status: taskStatusSchema.default('Pendiente').describe('Estado inicial: Pendiente, Haciendo o Hecho.'),
  context: safeContextIdSchema.optional().describe('ID del contexto. Por defecto Trabajo (o ticketsContext si es ticket).'),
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
  projectId: safeContextIdSchema.optional().describe('ID del proyecto asociado.'),
  isTicket: z.boolean().optional().describe('true para crearlo como ticket.'),
  requestedAction: z.string().trim().max(2000).optional().describe('Acción solicitada (para tickets).'),
  requesterName: z.string().trim().max(140).optional().describe('Nombre de quien solicita (para tickets).'),
  reviewDate: isoDate.optional().describe('Fecha de revisión YYYY-MM-DD (para tickets).'),
  referenceUrl: z.string().trim().url().max(2000).optional().describe('URL de referencia (para tickets).'),
};

const createTaskInputSchema = z.object(createTaskInputShape);
type CreateTaskInput = z.infer<typeof createTaskInputSchema>;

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

function validateTaskDraft(args: CreateTaskInput): string | null {
  if (args.dueTime && !args.dueDate) {
    return 'Para indicar dueTime debes indicar también dueDate (YYYY-MM-DD).';
  }
  if (args.recurrence && !args.dueDate) {
    return 'Una tarea recurrente requiere dueDate (YYYY-MM-DD).';
  }
  if (args.isTicket && !args.requestedAction) {
    return 'Un ticket requiere requestedAction.';
  }
  return null;
}

function buildTaskDocument(ownerUid: string, args: CreateTaskInput, contextId: string): Record<string, unknown> {
  const checklist: ChecklistItem[] | undefined = args.checklist?.map((item) => ({
    id: item.id || randomUUID().slice(0, 12),
    text: item.text,
    done: item.done,
  }));

  return {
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
}

function buildNextRecurrenceDoc(
  ownerUid: string,
  existing: Record<string, unknown>,
  nextDueDate: string,
  overrides: {
    title?: string;
    description?: string;
    priority?: Priority;
    context?: string;
    tags?: string[];
    dueTime?: string;
    recurrence: Recurrence;
    projectId?: string;
  }
): Record<string, unknown> {
  const nextChecklist = Array.isArray(existing.checklist)
    ? (existing.checklist as ChecklistItem[]).map((item) => ({ ...item, done: false }))
    : undefined;

  return {
    userId: ownerUid,
    title: overrides.title ?? existing.title,
    description: overrides.description ?? existing.description ?? '',
    priority: (overrides.priority ?? existing.priority ?? 'media') as Priority,
    status: 'Pendiente',
    context: overrides.context ?? existing.context ?? 'Trabajo',
    tags: overrides.tags ?? (Array.isArray(existing.tags) ? existing.tags : []),
    dueDate: nextDueDate,
    ...(overrides.dueTime ? { dueTime: overrides.dueTime } : {}),
    ...(nextChecklist && nextChecklist.length > 0 ? { checklist: nextChecklist } : {}),
    recurrence: overrides.recurrence,
    ...(overrides.projectId ? { projectId: overrides.projectId } : {}),
    createdAt: FieldValue.serverTimestamp(),
    updatedAt: FieldValue.serverTimestamp(),
  };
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
      annotations: TOOL_READ_ONLY,
      inputSchema: {
        context: safeContextIdSchema.optional().describe('ID del contexto (p. ej. Trabajo, Estudio o uno personalizado).'),
        status: taskStatusSchema.optional().describe('Filtrar por estado: Pendiente, Haciendo o Hecho.'),
        priority: prioritySchema.optional().describe('Filtrar por prioridad: baja, media o alta.'),
        projectId: safeContextIdSchema.optional().describe('Filtrar por ID de proyecto.'),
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
      annotations: TOOL_READ_ONLY,
      inputSchema: {
        taskId: safeDocIdSchema.describe('ID del documento en users/{uid}/tasks.'),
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
      annotations: TOOL_MUTATE,
      inputSchema: createTaskInputShape,
    },
    async (args) => {
      const validationError = validateTaskDraft(args);
      if (validationError) return errorResult(validationError);

      const contextId = args.context ?? (args.isTicket ? await resolveTicketsContext(db, ownerUid) : 'Trabajo');
      const docRef = tasksRef.doc();
      await docRef.set(buildTaskDocument(ownerUid, args, contextId));
      const created = await docRef.get();
      return okResult({ created: true, task: serializeTask(created) });
    }
  );

  server.registerTool(
    'create_tasks_batch',
    {
      title: 'Crear varias tareas en lote',
      description: 'Crea hasta 20 tareas en una operación atómica (ideal al desglosar un plan o nota en acciones).',
      annotations: TOOL_MUTATE,
      inputSchema: {
        tasks: z.array(createTaskInputSchema).min(1).max(20),
      },
    },
    async ({ tasks }) => {
      for (let i = 0; i < tasks.length; i++) {
        const err = validateTaskDraft(tasks[i]);
        if (err) return errorResult(`Tarea #${i + 1} ("${tasks[i].title}"): ${err}`);
      }

      const needsTicketsCtx = tasks.some((t) => t.isTicket && !t.context);
      const ticketsCtx = needsTicketsCtx ? await resolveTicketsContext(db, ownerUid) : 'Trabajo';

      const batch = db.batch();
      const createdIds: Array<{ id: string; title: string; context: string }> = [];

      for (const item of tasks) {
        const contextId = item.context ?? (item.isTicket ? ticketsCtx : 'Trabajo');
        const docRef = tasksRef.doc();
        batch.set(docRef, buildTaskDocument(ownerUid, item, contextId));
        createdIds.push({ id: docRef.id, title: item.title, context: contextId });
      }

      await batch.commit();
      return okResult({ created: createdIds.length, items: createdIds });
    }
  );

  server.registerTool(
    'update_task',
    {
      title: 'Actualizar tarea o ticket',
      description:
        'Actualiza campos de una tarea o ticket (incluido mover estado o marcar subtareas). Si se marca como "Hecho" una tarea recurrente con dueDate, crea automáticamente la próxima ocurrencia.',
      annotations: TOOL_UPDATE,
      inputSchema: {
        taskId: safeDocIdSchema.describe('ID de la tarea o ticket.'),
        title: z.string().trim().min(1).max(140).optional(),
        description: z.string().trim().max(2000).optional(),
        priority: prioritySchema.optional(),
        status: taskStatusSchema.optional(),
        context: safeContextIdSchema.optional(),
        tags: z.array(z.string().max(40)).max(20).optional(),
        dueDate: isoDate.optional(),
        dueTime: hhmmTime.optional(),
        recurrence: recurrenceSchema.optional(),
        checklist: z.array(checklistItemSchema).max(30).optional(),
        projectId: safeContextIdSchema.optional(),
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
        const projectId = !clearSet.has('projectId')
          ? (args.projectId ?? (typeof existing.projectId === 'string' ? existing.projectId : undefined))
          : undefined;
        await nextDocRef.set(
          buildNextRecurrenceDoc(ownerUid, existing, nextDueDate, {
            title: args.title,
            description: args.description,
            priority: args.priority,
            context: args.context,
            tags: args.tags !== undefined ? normalizeTags(args.tags) : undefined,
            dueTime: effectiveDueTime,
            recurrence: effectiveRecurrence,
            projectId,
          })
        );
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
    'batch_update_tasks',
    {
      title: 'Actualizar varias tareas en lote',
      description:
        'Cambia estado, prioridad, proyecto, contexto o fecha límite de hasta 25 tareas a la vez (generando recurrencias si alguna pasa a Hecho).',
      annotations: TOOL_UPDATE,
      inputSchema: {
        taskIds: z.array(safeDocIdSchema).min(1).max(25),
        status: taskStatusSchema.optional(),
        priority: prioritySchema.optional(),
        context: safeContextIdSchema.optional(),
        projectId: safeContextIdSchema.optional(),
        dueDate: isoDate.optional(),
      },
    },
    async (args) => {
      if (
        args.status === undefined &&
        args.priority === undefined &&
        args.context === undefined &&
        args.projectId === undefined &&
        args.dueDate === undefined
      ) {
        return errorResult('Indica al menos un campo a actualizar (status, priority, context, projectId o dueDate).');
      }

      const uniqueIds = Array.from(new Set(args.taskIds));
      const snaps = await Promise.all(uniqueIds.map((id) => tasksRef.doc(id).get()));
      const missing = uniqueIds.filter((_, idx) => !snaps[idx].exists);
      if (missing.length > 0) {
        return errorResult(`No existen las tareas: ${missing.join(', ')}`);
      }

      const batch = db.batch();
      const createdRecurrences: Array<{ sourceTaskId: string; id: string; dueDate: string }> = [];

      for (const snap of snaps) {
        const existing = snap.data() ?? {};
        const updates: UpdateData<DocumentData> = { updatedAt: FieldValue.serverTimestamp() };
        if (args.status !== undefined) updates.status = args.status;
        if (args.priority !== undefined) updates.priority = args.priority;
        if (args.context !== undefined) updates.context = args.context;
        if (args.projectId !== undefined) updates.projectId = args.projectId;
        if (args.dueDate !== undefined) updates.dueDate = args.dueDate;

        batch.update(tasksRef.doc(snap.id), updates);

        const effectiveDueDate = args.dueDate ?? (typeof existing.dueDate === 'string' ? existing.dueDate : undefined);
        const recurrence = typeof existing.recurrence === 'string' ? (existing.recurrence as Recurrence) : undefined;
        if (args.status === 'Hecho' && existing.status !== 'Hecho' && recurrence && effectiveDueDate) {
          const nextDueDate = getNextDueDate(effectiveDueDate, recurrence);
          const nextRef = tasksRef.doc();
          batch.set(
            nextRef,
            buildNextRecurrenceDoc(ownerUid, existing, nextDueDate, {
              priority: args.priority,
              context: args.context,
              dueTime: typeof existing.dueTime === 'string' ? existing.dueTime : undefined,
              recurrence,
              projectId: args.projectId ?? (typeof existing.projectId === 'string' ? existing.projectId : undefined),
            })
          );
          createdRecurrences.push({ sourceTaskId: snap.id, id: nextRef.id, dueDate: nextDueDate });
        }
      }

      await batch.commit();
      return okResult({
        updatedCount: uniqueIds.length,
        taskIds: uniqueIds,
        ...(createdRecurrences.length > 0 ? { createdRecurrences } : {}),
      });
    }
  );

  server.registerTool(
    'toggle_checklist_item',
    {
      title: 'Gestionar subtarea de checklist',
      description: 'Marca/desmarca una subtarea existente, agrega una nueva o elimina una de una tarea.',
      annotations: TOOL_MUTATE,
      inputSchema: {
        taskId: safeDocIdSchema,
        action: z.enum(['toggle', 'add', 'remove']).default('toggle'),
        itemId: z.string().min(1).max(40).optional().describe('ID de la subtarea (para toggle o remove).'),
        text: z.string().trim().min(1).max(200).optional().describe('Texto (requerido para add; opcional para buscar en toggle/remove).'),
        done: z.boolean().optional().describe('En toggle, fuerza true/false; si se omite invierte el estado actual.'),
      },
    },
    async (args) => {
      const docRef = tasksRef.doc(args.taskId);
      const snap = await docRef.get();
      if (!snap.exists) return errorResult(`No existe la tarea "${args.taskId}".`);

      const checklist = Array.isArray(snap.get('checklist')) ? ([...snap.get('checklist')] as ChecklistItem[]) : [];

      if (args.action === 'add') {
        if (!args.text) return errorResult('Para agregar una subtarea debes indicar "text".');
        if (checklist.length >= 30) return errorResult('Límite máximo de 30 subtareas alcanzado.');
        const newItem: ChecklistItem = {
          id: randomUUID().slice(0, 12),
          text: args.text,
          done: args.done ?? false,
        };
        checklist.push(newItem);
      } else {
        const searchLower = args.text?.trim().toLowerCase();
        const index = checklist.findIndex(
          (item) => (args.itemId && item.id === args.itemId) || (searchLower && item.text.toLowerCase().includes(searchLower))
        );
        if (index === -1) return errorResult('No se encontró esa subtarea en la tarea.');

        if (args.action === 'remove') {
          checklist.splice(index, 1);
        } else {
          checklist[index] = {
            ...checklist[index],
            done: args.done !== undefined ? args.done : !checklist[index].done,
          };
        }
      }

      await docRef.update({ checklist, updatedAt: FieldValue.serverTimestamp() });
      const refreshed = await docRef.get();
      return okResult({ updated: true, task: serializeTask(refreshed) });
    }
  );

  server.registerTool(
    'delete_task',
    {
      title: 'Eliminar tarea o ticket',
      description: 'Elimina permanentemente una tarea o ticket (y sus imágenes adjuntas, si tiene) por ID.',
      annotations: TOOL_DESTRUCTIVE,
      inputSchema: {
        taskId: safeDocIdSchema.describe('ID de la tarea o ticket a eliminar.'),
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

  server.registerTool(
    'cleanup_completed_tasks',
    {
      title: 'Limpiar tareas completadas antiguas',
      description:
        'Elimina tareas/tickets en estado "Hecho" cuya última actualización supere N días (usa dryRun=true para previsualizar antes de borrar).',
      annotations: TOOL_DESTRUCTIVE,
      inputSchema: {
        olderThanDays: z.number().int().min(1).max(3650).default(30).describe('Antigüedad mínima en días (por defecto 30).'),
        context: safeContextIdSchema.optional().describe('Opcional: limitar limpieza a un contexto.'),
        dryRun: z.boolean().default(true).describe('true = solo listar lo que se borraría sin borrar nada (por defecto true).'),
      },
    },
    async ({ olderThanDays, context, dryRun }) => {
      const cutoffMs = Date.now() - olderThanDays * 24 * 60 * 60 * 1000;
      const snap = await tasksRef.get();
      const candidates = snap.docs.filter((doc) => {
        if (doc.get('status') !== 'Hecho') return false;
        if (context && doc.get('context') !== context) return false;
        const updatedMs = toMillis(doc.get('updatedAt') ?? doc.get('createdAt'));
        return updatedMs > 0 && updatedMs < cutoffMs;
      });

      if (dryRun || candidates.length === 0) {
        return okResult({
          dryRun,
          matchedCount: candidates.length,
          items: candidates.slice(0, 50).map((doc) => ({ id: doc.id, title: doc.get('title'), context: doc.get('context') })),
        });
      }

      const batch = db.batch();
      let deletedAttachments = 0;
      for (const doc of candidates) {
        batch.delete(doc.ref);
        const attachments = (doc.get('attachments') as AttachmentMeta[] | undefined) ?? [];
        for (const att of attachments) {
          if (att?.id) {
            batch.delete(ownerRef.collection('attachments').doc(att.id));
            deletedAttachments += 1;
          }
        }
      }
      await batch.commit();

      return okResult({ dryRun: false, deletedCount: candidates.length, deletedAttachments });
    }
  );
}
