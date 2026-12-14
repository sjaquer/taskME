import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { contextDefSchema, contextSchema, prioritySchema } from '@/lib/schemas';
import { findOverlappingRoutines } from '@/lib/tasks';
import type { AttachmentMeta } from '@/types/task';
import {
  DEFAULT_CONTEXT_RECORDS,
  errorResult,
  NOTE_CATEGORIES,
  okResult,
  serializeContext,
  serializeNote,
  serializeProject,
  serializeRoutine,
  serializeTask,
  toMillis,
} from './serializers';

const hhmmTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Formato de hora esperado: HH:mm (24h)');
const noteCategorySchema = z.enum(NOTE_CATEGORIES);

async function loadContextsList(db: Firestore, ownerUid: string) {
  const snap = await db.collection('users').doc(ownerUid).collection('contexts').get();
  if (snap.empty) {
    return DEFAULT_CONTEXT_RECORDS.map((ctx) => ({ ...ctx }));
  }
  return snap.docs
    .map(serializeContext)
    .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
}

async function ensureDefaultContextsPersisted(db: Firestore, ownerUid: string) {
  const colRef = db.collection('users').doc(ownerUid).collection('contexts');
  const snap = await colRef.limit(1).get();
  if (!snap.empty) return;

  const batch = db.batch();
  for (const ctx of DEFAULT_CONTEXT_RECORDS) {
    batch.set(colRef.doc(ctx.id), {
      userId: ownerUid,
      name: ctx.name,
      color: ctx.color,
      icon: ctx.icon,
      order: ctx.order,
      createdAt: FieldValue.serverTimestamp(),
      updatedAt: FieldValue.serverTimestamp(),
    });
  }
  await batch.commit();
}

export function registerWorkspaceTools(server: McpServer, db: Firestore, ownerUid: string) {
  const ownerRef = db.collection('users').doc(ownerUid);
  const notesRef = ownerRef.collection('notes');
  const routinesRef = ownerRef.collection('routines');
  const projectsRef = ownerRef.collection('projects');
  const contextsRef = ownerRef.collection('contexts');

  // ── Resumen general ────────────────────────────────────────
  server.registerTool(
    'get_overview',
    {
      title: 'Resumen general de TaskMe',
      description:
        'Devuelve un resumen del estado actual de TaskMe: contextos, conteos de tareas y tickets pendientes/vencidos, rutinas de hoy, notas fijadas y proyectos activos.',
      inputSchema: {
        context: contextSchema.optional().describe('Opcional: filtrar resumen por un contexto específico.'),
      },
    },
    async ({ context }) => {
      const [contexts, tasksSnap, notesSnap, routinesSnap, projectsSnap, settingsSnap] = await Promise.all([
        loadContextsList(db, ownerUid),
        ownerRef.collection('tasks').get(),
        notesRef.get(),
        routinesRef.get(),
        projectsRef.get(),
        ownerRef.collection('settings').doc('app').get(),
      ]);

      const allTasks = tasksSnap.docs.map(serializeTask).filter((t) => !context || t.context === context);
      const regularTasks = allTasks.filter((t) => !t.isTicket);
      const tickets = allTasks.filter((t) => t.isTicket);

      const todayDay = new Date().getDay();
      const routines = routinesSnap.docs
        .map(serializeRoutine)
        .filter((r) => (!context || r.context === context) && r.recurringDays.includes(todayDay))
        .sort((a, b) => a.startTime.localeCompare(b.startTime));

      const notes = notesSnap.docs.map(serializeNote).filter((n) => !context || n.context === context);
      const projects = projectsSnap.docs.map(serializeProject).filter((p) => (!context || p.context === context) && !p.archived);

      return okResult({
        contexts,
        ticketsContext: settingsSnap.get('ticketsContext') || 'Trabajo',
        tasks: {
          pending: regularTasks.filter((t) => t.status === 'Pendiente').length,
          inProgress: regularTasks.filter((t) => t.status === 'Haciendo').length,
          done: regularTasks.filter((t) => t.status === 'Hecho').length,
          overdue: regularTasks.filter((t) => t.isOverdue).length,
        },
        tickets: {
          pending: tickets.filter((t) => t.status === 'Pendiente').length,
          inProgress: tickets.filter((t) => t.status === 'Haciendo').length,
          done: tickets.filter((t) => t.status === 'Hecho').length,
          overdue: tickets.filter((t) => t.isOverdue).length,
        },
        todayRoutines: routines,
        notesCount: notes.length,
        pinnedNotesCount: notes.filter((n) => n.pinned).length,
        activeProjectsCount: projects.length,
      });
    }
  );

  // ── Notas ──────────────────────────────────────────────────
  server.registerTool(
    'list_notes',
    {
      title: 'Listar notas',
      description: 'Lista notas filtradas por contexto, categoría, fijadas o texto. Ordenadas con fijadas arriba.',
      inputSchema: {
        context: contextSchema.optional(),
        category: noteCategorySchema.optional(),
        pinnedOnly: z.boolean().optional(),
        query: z.string().max(200).optional(),
        limit: z.number().int().min(1).max(200).optional(),
      },
    },
    async (args) => {
      const snap = await notesRef.get();
      const search = args.query?.trim().toLowerCase();

      const items = snap.docs
        .map((doc) => ({ serialized: serializeNote(doc), rawUpdated: doc.get('updatedAt') ?? doc.get('createdAt') }))
        .filter(({ serialized }) => {
          if (args.context && serialized.context !== args.context) return false;
          if (args.category && serialized.category !== args.category) return false;
          if (args.pinnedOnly && !serialized.pinned) return false;
          if (search) {
            const haystack = `${serialized.title} ${serialized.content}`.toLowerCase();
            if (!haystack.includes(search)) return false;
          }
          return true;
        })
        .sort((a, b) => {
          if (a.serialized.pinned !== b.serialized.pinned) return a.serialized.pinned ? -1 : 1;
          return toMillis(b.rawUpdated) - toMillis(a.rawUpdated);
        })
        .map(({ serialized }) => serialized);

      const limit = args.limit ?? 50;
      const sliced = items.slice(0, limit);
      return okResult({ total: items.length, returned: sliced.length, items: sliced });
    }
  );

  server.registerTool(
    'create_note',
    {
      title: 'Crear nota',
      description: 'Crea una nueva nota o apunte en TaskMe.',
      inputSchema: {
        title: z.string().trim().min(1).max(140),
        content: z.string().trim().min(1).max(5000),
        category: noteCategorySchema.default('Otro'),
        context: contextSchema.default('Trabajo'),
        pinned: z.boolean().optional(),
      },
    },
    async (args) => {
      const docRef = notesRef.doc();
      await docRef.set({
        userId: ownerUid,
        title: args.title,
        content: args.content,
        category: args.category,
        context: args.context,
        ...(args.pinned !== undefined ? { pinned: args.pinned } : {}),
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      const created = await docRef.get();
      return okResult({
        created: true,
        note: {
          id: created.id,
          title: created.get('title'),
          content: created.get('content'),
          category: created.get('category'),
          context: created.get('context'),
          pinned: Boolean(created.get('pinned')),
        },
      });
    }
  );

  server.registerTool(
    'update_note',
    {
      title: 'Actualizar nota',
      description: 'Edita el título, contenido, categoría, contexto o estado fijado de una nota.',
      inputSchema: {
        noteId: z.string().min(1).max(128),
        title: z.string().trim().min(1).max(140).optional(),
        content: z.string().trim().min(1).max(5000).optional(),
        category: noteCategorySchema.optional(),
        context: contextSchema.optional(),
        pinned: z.boolean().optional(),
      },
    },
    async (args) => {
      const docRef = notesRef.doc(args.noteId);
      const existing = await docRef.get();
      if (!existing.exists) return errorResult(`No existe la nota "${args.noteId}".`);

      const updates: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };
      if (args.title !== undefined) updates.title = args.title;
      if (args.content !== undefined) updates.content = args.content;
      if (args.category !== undefined) updates.category = args.category;
      if (args.context !== undefined) updates.context = args.context;
      if (args.pinned !== undefined) updates.pinned = args.pinned;

      await docRef.update(updates);
      const refreshed = await docRef.get();
      return okResult({
        updated: true,
        note: {
          id: refreshed.id,
          title: refreshed.get('title'),
          content: refreshed.get('content'),
          category: refreshed.get('category'),
          context: refreshed.get('context'),
          pinned: Boolean(refreshed.get('pinned')),
        },
      });
    }
  );

  server.registerTool(
    'delete_note',
    {
      title: 'Eliminar nota',
      description: 'Elimina una nota (y sus adjuntos si tiene) por ID.',
      inputSchema: {
        noteId: z.string().min(1).max(128),
      },
    },
    async ({ noteId }) => {
      const docRef = notesRef.doc(noteId);
      const snap = await docRef.get();
      if (!snap.exists) return errorResult(`No existe la nota "${noteId}".`);

      const attachments = (snap.get('attachments') as AttachmentMeta[] | undefined) ?? [];
      const batch = db.batch();
      batch.delete(docRef);
      for (const att of attachments) {
        if (att?.id) batch.delete(ownerRef.collection('attachments').doc(att.id));
      }
      await batch.commit();
      return okResult({ deleted: true, noteId, deletedAttachments: attachments.length });
    }
  );

  // ── Rutinas ────────────────────────────────────────────────
  server.registerTool(
    'list_routines',
    {
      title: 'Listar rutinas semanales',
      description: 'Lista las rutinas del horario semanal, con filtro opcional por contexto o día (0=Dom..6=Sab).',
      inputSchema: {
        context: contextSchema.optional(),
        dayOfWeek: z.number().int().min(0).max(6).optional().describe('0=Domingo, 1=Lunes, ..., 6=Sábado.'),
      },
    },
    async (args) => {
      const snap = await routinesRef.get();
      const items = snap.docs
        .map(serializeRoutine)
        .filter((r) => {
          if (args.context && r.context !== args.context) return false;
          if (args.dayOfWeek !== undefined && !r.recurringDays.includes(args.dayOfWeek)) return false;
          return true;
        })
        .sort((a, b) => a.startTime.localeCompare(b.startTime));
      return okResult({ total: items.length, items });
    }
  );

  server.registerTool(
    'create_routine',
    {
      title: 'Crear rutina semanal',
      description: 'Crea una rutina semanal (avisa si choca en horario con otra rutina del mismo contexto).',
      inputSchema: {
        title: z.string().trim().min(1).max(100),
        startTime: hhmmTime.describe('Hora de inicio HH:mm.'),
        endTime: hhmmTime.describe('Hora de fin HH:mm (debe ser posterior a startTime).'),
        recurringDays: z.array(z.number().int().min(0).max(6)).min(1).max(7).describe('Días 0=Dom..6=Sab.'),
        priority: prioritySchema.default('media'),
        context: contextSchema.default('Trabajo'),
        color: z.string().max(32).optional(),
      },
    },
    async (args) => {
      if (args.endTime <= args.startTime) {
        return errorResult('La hora de fin (endTime) debe ser posterior a la de inicio (startTime).');
      }

      const uniqueDays = Array.from(new Set(args.recurringDays)).sort((a, b) => a - b);
      const existingSnap = await routinesRef.get();
      const sameContextRoutines = existingSnap.docs
        .map(serializeRoutine)
        .filter((r) => r.context === args.context);
      const overlaps = findOverlappingRoutines(
        { startTime: args.startTime, endTime: args.endTime, recurringDays: uniqueDays },
        sameContextRoutines
      );

      const docRef = routinesRef.doc();
      await docRef.set({
        userId: ownerUid,
        title: args.title,
        startTime: args.startTime,
        endTime: args.endTime,
        recurringDays: uniqueDays,
        priority: args.priority,
        context: args.context,
        ...(args.color ? { color: args.color } : {}),
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });

      return okResult({
        created: true,
        routine: { id: docRef.id, ...args, recurringDays: uniqueDays },
        overlappingRoutines: overlaps.map((r) => ({ id: r.id, title: r.title, startTime: r.startTime, endTime: r.endTime })),
      });
    }
  );

  server.registerTool(
    'update_routine',
    {
      title: 'Actualizar rutina semanal',
      description: 'Edita una rutina semanal existente.',
      inputSchema: {
        routineId: z.string().min(1).max(128),
        title: z.string().trim().min(1).max(100).optional(),
        startTime: hhmmTime.optional(),
        endTime: hhmmTime.optional(),
        recurringDays: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
        priority: prioritySchema.optional(),
        context: contextSchema.optional(),
        color: z.string().max(32).optional(),
      },
    },
    async (args) => {
      const docRef = routinesRef.doc(args.routineId);
      const snap = await docRef.get();
      if (!snap.exists) return errorResult(`No existe la rutina "${args.routineId}".`);

      const effectiveStart = args.startTime ?? String(snap.get('startTime'));
      const effectiveEnd = args.endTime ?? String(snap.get('endTime'));
      if (effectiveEnd <= effectiveStart) {
        return errorResult('La hora de fin (endTime) debe ser posterior a la de inicio (startTime).');
      }

      const updates: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };
      if (args.title !== undefined) updates.title = args.title;
      if (args.startTime !== undefined) updates.startTime = args.startTime;
      if (args.endTime !== undefined) updates.endTime = args.endTime;
      if (args.recurringDays !== undefined) updates.recurringDays = Array.from(new Set(args.recurringDays)).sort((a, b) => a - b);
      if (args.priority !== undefined) updates.priority = args.priority;
      if (args.context !== undefined) updates.context = args.context;
      if (args.color !== undefined) updates.color = args.color;

      await docRef.update(updates);
      return okResult({ updated: true, routineId: args.routineId });
    }
  );

  server.registerTool(
    'delete_routine',
    {
      title: 'Eliminar rutina semanal',
      description: 'Elimina una rutina del horario semanal por ID.',
      inputSchema: {
        routineId: z.string().min(1).max(128),
      },
    },
    async ({ routineId }) => {
      const docRef = routinesRef.doc(routineId);
      const snap = await docRef.get();
      if (!snap.exists) return errorResult(`No existe la rutina "${routineId}".`);
      await docRef.delete();
      return okResult({ deleted: true, routineId });
    }
  );

  // ── Proyectos ──────────────────────────────────────────────
  server.registerTool(
    'list_projects',
    {
      title: 'Listar proyectos',
      description: 'Lista proyectos de TaskMe (agrupaciones de tareas y tickets).',
      inputSchema: {
        context: contextSchema.optional(),
        includeArchived: z.boolean().optional().describe('Si es true incluye proyectos archivados (por defecto false).'),
      },
    },
    async (args) => {
      const snap = await projectsRef.get();
      const items = snap.docs
        .map(serializeProject)
        .filter((p) => {
          if (args.context && p.context !== args.context) return false;
          if (!args.includeArchived && p.archived) return false;
          return true;
        });
      return okResult({ total: items.length, items });
    }
  );

  server.registerTool(
    'create_project',
    {
      title: 'Crear proyecto',
      description: 'Crea un proyecto nuevo para agrupar tareas y tickets.',
      inputSchema: {
        name: z.string().trim().min(1).max(140),
        category: z.string().trim().max(60).default('General'),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Color hex inválido (ej. #3dbd7d)').default('#3dbd7d'),
        context: contextSchema.default('Trabajo'),
      },
    },
    async (args) => {
      const docRef = projectsRef.doc();
      await docRef.set({
        userId: ownerUid,
        name: args.name,
        category: args.category,
        color: args.color,
        context: args.context,
        archived: false,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return okResult({ created: true, project: { id: docRef.id, ...args, archived: false } });
    }
  );

  server.registerTool(
    'update_project',
    {
      title: 'Actualizar proyecto',
      description: 'Edita un proyecto o lo archiva/desarchiva.',
      inputSchema: {
        projectId: z.string().min(1).max(128),
        name: z.string().trim().min(1).max(140).optional(),
        category: z.string().trim().max(60).optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Color hex inválido').optional(),
        context: contextSchema.optional(),
        archived: z.boolean().optional(),
      },
    },
    async (args) => {
      const docRef = projectsRef.doc(args.projectId);
      const snap = await docRef.get();
      if (!snap.exists) return errorResult(`No existe el proyecto "${args.projectId}".`);

      const updates: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };
      if (args.name !== undefined) updates.name = args.name;
      if (args.category !== undefined) updates.category = args.category;
      if (args.color !== undefined) updates.color = args.color;
      if (args.context !== undefined) updates.context = args.context;
      if (args.archived !== undefined) updates.archived = args.archived;

      await docRef.update(updates);
      return okResult({ updated: true, projectId: args.projectId });
    }
  );

  server.registerTool(
    'delete_project',
    {
      title: 'Eliminar proyecto',
      description: 'Elimina un proyecto por ID.',
      inputSchema: {
        projectId: z.string().min(1).max(128),
      },
    },
    async ({ projectId }) => {
      const docRef = projectsRef.doc(projectId);
      const snap = await docRef.get();
      if (!snap.exists) return errorResult(`No existe el proyecto "${projectId}".`);
      await docRef.delete();
      return okResult({ deleted: true, projectId });
    }
  );

  // ── Contextos ──────────────────────────────────────────────
  server.registerTool(
    'list_contexts',
    {
      title: 'Listar contextos',
      description: 'Lista los contextos de TaskMe (Trabajo, Estudio y personalizados).',
    },
    async () => {
      const items = await loadContextsList(db, ownerUid);
      return okResult({ total: items.length, items });
    }
  );

  server.registerTool(
    'create_context',
    {
      title: 'Crear contexto',
      description: 'Crea un contexto nuevo (p. ej. Personal, Freelance, Gimnasio).',
      inputSchema: {
        name: contextDefSchema.shape.name,
        color: contextDefSchema.shape.color.default('#3dbd7d'),
        icon: contextDefSchema.shape.icon.default('sparkles'),
        order: z.number().int().min(0).max(50).optional(),
      },
    },
    async (args) => {
      await ensureDefaultContextsPersisted(db, ownerUid);
      const current = await loadContextsList(db, ownerUid);
      if (current.length >= 12) {
        return errorResult('Alcanzaste el límite máximo de 12 contextos.');
      }
      const order = args.order ?? current.length;
      const docRef = contextsRef.doc();
      await docRef.set({
        userId: ownerUid,
        name: args.name,
        color: args.color,
        icon: args.icon,
        order,
        createdAt: FieldValue.serverTimestamp(),
        updatedAt: FieldValue.serverTimestamp(),
      });
      return okResult({ created: true, context: { id: docRef.id, name: args.name, color: args.color, icon: args.icon, order } });
    }
  );

  server.registerTool(
    'update_context',
    {
      title: 'Actualizar contexto',
      description: 'Edita nombre, color, icono u orden de un contexto.',
      inputSchema: {
        contextId: contextSchema,
        name: contextDefSchema.shape.name.optional(),
        color: contextDefSchema.shape.color.optional(),
        icon: contextDefSchema.shape.icon.optional(),
        order: z.number().int().min(0).max(50).optional(),
      },
    },
    async (args) => {
      await ensureDefaultContextsPersisted(db, ownerUid);
      const docRef = contextsRef.doc(args.contextId);
      const snap = await docRef.get();
      if (!snap.exists) return errorResult(`No existe el contexto "${args.contextId}".`);

      const updates: Record<string, unknown> = { updatedAt: FieldValue.serverTimestamp() };
      if (args.name !== undefined) updates.name = args.name;
      if (args.color !== undefined) updates.color = args.color;
      if (args.icon !== undefined) updates.icon = args.icon;
      if (args.order !== undefined) updates.order = args.order;

      await docRef.update(updates);
      return okResult({ updated: true, contextId: args.contextId });
    }
  );

  server.registerTool(
    'delete_context',
    {
      title: 'Eliminar contexto',
      description: 'Elimina un contexto (no permite borrar el último contexto restante).',
      inputSchema: {
        contextId: contextSchema,
      },
    },
    async ({ contextId }) => {
      await ensureDefaultContextsPersisted(db, ownerUid);
      const all = await contextsRef.get();
      if (all.size <= 1) {
        return errorResult('No puedes eliminar el último contexto disponible.');
      }
      const docRef = contextsRef.doc(contextId);
      const snap = await docRef.get();
      if (!snap.exists) return errorResult(`No existe el contexto "${contextId}".`);
      await docRef.delete();
      return okResult({ deleted: true, contextId });
    }
  );
}
