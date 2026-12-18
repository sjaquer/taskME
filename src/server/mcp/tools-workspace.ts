import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import { getNoteStats, toggleChecklistLine } from '@/lib/note-text';
import { contextDefSchema, prioritySchema } from '@/lib/schemas';
import { findOverlappingRoutines, getDueMeta } from '@/lib/tasks';
import type { AttachmentMeta } from '@/types/task';
import {
  DEFAULT_CONTEXT_RECORDS,
  errorResult,
  NOTE_CATEGORIES,
  okResult,
  safeContextIdSchema,
  safeDocIdSchema,
  serializeContext,
  serializeNote,
  serializeProject,
  serializeRoutine,
  serializeTask,
  TOOL_DESTRUCTIVE,
  TOOL_MUTATE,
  TOOL_READ_ONLY,
  TOOL_UPDATE,
  toMillis,
} from './serializers';

const hhmmTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Formato de hora esperado: HH:mm (24h)');
const noteCategorySchema = z.enum(NOTE_CATEGORIES);

function getLocalClock(timeZone: string | undefined) {
  const now = new Date();
  const safeTz = (() => {
    if (!timeZone) return undefined;
    try {
      new Intl.DateTimeFormat('en-CA', { timeZone }).format(now);
      return timeZone;
    } catch {
      return undefined;
    }
  })();

  const dateStr = new Intl.DateTimeFormat('en-CA', { timeZone: safeTz }).format(now);
  const weekdayShort = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: safeTz }).format(now);
  const dayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
  const parts = new Intl.DateTimeFormat('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: safeTz,
  }).format(now);

  return {
    dateStr,
    dayOfWeek: dayMap[weekdayShort] ?? now.getDay(),
    dayName: new Intl.DateTimeFormat('es-ES', { weekday: 'long', timeZone: safeTz }).format(now),
    hhmm: parts,
    timeZone: safeTz ?? 'server',
  };
}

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

  // ── Resumen y Briefing Diario ──────────────────────────────
  server.registerTool(
    'get_overview',
    {
      title: 'Resumen general de TaskMe',
      description:
        'Devuelve un resumen del estado actual de TaskMe: contextos, conteos de tareas y tickets pendientes/vencidos, rutinas de hoy, notas fijadas y proyectos activos.',
      annotations: TOOL_READ_ONLY,
      inputSchema: {
        context: safeContextIdSchema.optional().describe('Opcional: filtrar resumen por un contexto específico.'),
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

  server.registerTool(
    'get_daily_briefing',
    {
      title: 'Briefing del día',
      description:
        'Reúne en una sola llamada lo prioritario de hoy: rutina en curso y próximas rutinas, tareas vencidas, tareas para hoy/próximos días, tickets pendientes y notas fijadas.',
      annotations: TOOL_READ_ONLY,
      inputSchema: {
        context: safeContextIdSchema.optional().describe('Opcional: filtrar por un contexto.'),
        timeZone: z.string().max(64).optional().describe('Zona horaria IANA (ej. America/Bogota, Europe/Madrid).'),
      },
    },
    async ({ context, timeZone }) => {
      const clock = getLocalClock(timeZone);
      const [tasksSnap, routinesSnap, notesSnap] = await Promise.all([
        ownerRef.collection('tasks').get(),
        routinesRef.get(),
        notesRef.get(),
      ]);

      const openItems = tasksSnap.docs
        .map(serializeTask)
        .filter((item) => item.status !== 'Hecho' && (!context || item.context === context));

      const overdue = openItems.filter((item) => item.isOverdue);
      const urgentOrToday = openItems.filter((item) => {
        if (item.isOverdue || !item.dueDate) return false;
        const meta = getDueMeta(item.dueDate, item.dueTime);
        return Boolean(meta?.isUrgent);
      });
      const inProgress = openItems.filter((item) => item.status === 'Haciendo');
      const pendingTickets = openItems.filter((item) => item.isTicket);

      const todayRoutines = routinesSnap.docs
        .map(serializeRoutine)
        .filter((r) => (!context || r.context === context) && r.recurringDays.includes(clock.dayOfWeek))
        .sort((a, b) => a.startTime.localeCompare(b.startTime));

      const currentRoutine =
        todayRoutines.find((r) => r.startTime <= clock.hhmm && clock.hhmm < r.endTime) ?? null;
      const upcomingRoutines = todayRoutines.filter((r) => r.startTime > clock.hhmm);

      const pinnedNotes = notesSnap.docs
        .map(serializeNote)
        .filter((n) => n.pinned && (!context || n.context === context))
        .map((n) => ({
          id: n.id,
          title: n.title,
          category: n.category,
          context: n.context,
          excerpt: n.content.slice(0, 200),
        }));

      return okResult({
        now: clock,
        overdueCount: overdue.length,
        overdue,
        dueSoon: urgentOrToday,
        inProgress,
        pendingTickets,
        currentRoutine,
        upcomingRoutines,
        allTodayRoutines: todayRoutines,
        pinnedNotes,
      });
    }
  );

  server.registerTool(
    'search_workspace',
    {
      title: 'Búsqueda global en TaskMe',
      description: 'Busca un texto en tareas, tickets, notas, proyectos y rutinas en una sola llamada.',
      annotations: TOOL_READ_ONLY,
      inputSchema: {
        query: z.string().trim().min(1).max(200),
        context: safeContextIdSchema.optional(),
        limitPerSection: z.number().int().min(1).max(50).default(15),
      },
    },
    async ({ query, context, limitPerSection }) => {
      const q = query.toLowerCase();
      const [tasksSnap, notesSnap, projectsSnap, routinesSnap] = await Promise.all([
        ownerRef.collection('tasks').get(),
        notesRef.get(),
        projectsRef.get(),
        routinesRef.get(),
      ]);

      const tasks = tasksSnap.docs
        .map(serializeTask)
        .filter((t) => !context || t.context === context)
        .filter((t) =>
          [t.title, t.description, t.requestedAction, t.requesterName, ...t.tags]
            .filter(Boolean)
            .join(' ')
            .toLowerCase()
            .includes(q)
        )
        .slice(0, limitPerSection);

      const notes = notesSnap.docs
        .map(serializeNote)
        .filter((n) => !context || n.context === context)
        .filter((n) => `${n.title} ${n.content}`.toLowerCase().includes(q))
        .slice(0, limitPerSection);

      const projects = projectsSnap.docs
        .map(serializeProject)
        .filter((p) => !context || p.context === context)
        .filter((p) => `${p.name} ${p.category}`.toLowerCase().includes(q))
        .slice(0, limitPerSection);

      const routines = routinesSnap.docs
        .map(serializeRoutine)
        .filter((r) => !context || r.context === context)
        .filter((r) => r.title.toLowerCase().includes(q))
        .slice(0, limitPerSection);

      return okResult({ query, tasks, notes, projects, routines });
    }
  );

  // ── Notas ──────────────────────────────────────────────────
  server.registerTool(
    'list_notes',
    {
      title: 'Listar notas',
      description: 'Lista notas filtradas por contexto, categoría, fijadas o texto. Ordenadas con fijadas arriba.',
      annotations: TOOL_READ_ONLY,
      inputSchema: {
        context: safeContextIdSchema.optional(),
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
    'get_note',
    {
      title: 'Obtener nota completa',
      description: 'Devuelve el contenido completo, estadísticas y líneas de checklist de una nota por ID.',
      annotations: TOOL_READ_ONLY,
      inputSchema: {
        noteId: safeDocIdSchema,
      },
    },
    async ({ noteId }) => {
      const snap = await notesRef.doc(noteId).get();
      if (!snap.exists) return errorResult(`No existe la nota "${noteId}".`);
      const note = serializeNote(snap);
      const stats = getNoteStats(note.content);
      const checklistLines = note.content
        .split('\n')
        .map((line, lineIndex) => {
          const m = /^[-*]\s+\[( |x|X)\]\s+(.*)$/.exec(line.trim());
          return m ? { lineIndex, done: m[1].toLowerCase() === 'x', text: m[2] } : null;
        })
        .filter(Boolean);
      return okResult({ ...note, stats, checklistLines });
    }
  );

  server.registerTool(
    'create_note',
    {
      title: 'Crear nota',
      description: 'Crea una nueva nota o apunte en TaskMe (admite Markdown ligero: #, **, -, - [ ]).',
      annotations: TOOL_MUTATE,
      inputSchema: {
        title: z.string().trim().min(1).max(140),
        content: z.string().trim().min(1).max(5000),
        category: noteCategorySchema.default('Otro'),
        context: safeContextIdSchema.default('Trabajo'),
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
      return okResult({ created: true, note: serializeNote(created) });
    }
  );

  server.registerTool(
    'update_note',
    {
      title: 'Actualizar nota',
      description: 'Edita el título, contenido, categoría, contexto o estado fijado de una nota.',
      annotations: TOOL_UPDATE,
      inputSchema: {
        noteId: safeDocIdSchema,
        title: z.string().trim().min(1).max(140).optional(),
        content: z.string().trim().min(1).max(5000).optional(),
        category: noteCategorySchema.optional(),
        context: safeContextIdSchema.optional(),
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
      return okResult({ updated: true, note: serializeNote(refreshed) });
    }
  );

  server.registerTool(
    'toggle_note_checklist',
    {
      title: 'Marcar o desmarcar casilla en una nota',
      description: 'Marca o desmarca una línea `- [ ]` / `- [x]` dentro de una nota por índice de línea o texto coincidente.',
      annotations: TOOL_MUTATE,
      inputSchema: {
        noteId: safeDocIdSchema,
        lineIndex: z.number().int().min(0).optional().describe('Índice 0-based de línea (obtenido con get_note).'),
        matchText: z.string().trim().min(1).max(200).optional().describe('Alternativa: texto contenido en la casilla.'),
      },
    },
    async ({ noteId, lineIndex, matchText }) => {
      if (lineIndex === undefined && !matchText) {
        return errorResult('Indica lineIndex o matchText para ubicar la casilla.');
      }

      const docRef = notesRef.doc(noteId);
      const snap = await docRef.get();
      if (!snap.exists) return errorResult(`No existe la nota "${noteId}".`);

      const content = String(snap.get('content') ?? '');
      let targetIdx = lineIndex;
      if (targetIdx === undefined && matchText) {
        const needle = matchText.toLowerCase();
        targetIdx = content
          .split('\n')
          .findIndex((line) => /^[-*]\s+\[( |x|X)\]\s+/.test(line.trim()) && line.toLowerCase().includes(needle));
      }

      if (targetIdx === undefined || targetIdx < 0) {
        return errorResult('No se encontró ninguna casilla de checklist coincidente en esa nota.');
      }

      const nextContent = toggleChecklistLine(content, targetIdx);
      if (nextContent === content) {
        return errorResult(`La línea ${targetIdx} no es una casilla de checklist válida.`);
      }

      await docRef.update({ content: nextContent, updatedAt: FieldValue.serverTimestamp() });
      return okResult({ updated: true, noteId, lineIndex: targetIdx, stats: getNoteStats(nextContent) });
    }
  );

  server.registerTool(
    'delete_note',
    {
      title: 'Eliminar nota',
      description: 'Elimina una nota (y sus adjuntos si tiene) por ID.',
      annotations: TOOL_DESTRUCTIVE,
      inputSchema: {
        noteId: safeDocIdSchema,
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
      annotations: TOOL_READ_ONLY,
      inputSchema: {
        context: safeContextIdSchema.optional(),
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
      annotations: TOOL_MUTATE,
      inputSchema: {
        title: z.string().trim().min(1).max(100),
        startTime: hhmmTime.describe('Hora de inicio HH:mm.'),
        endTime: hhmmTime.describe('Hora de fin HH:mm (debe ser posterior a startTime).'),
        recurringDays: z.array(z.number().int().min(0).max(6)).min(1).max(7).describe('Días 0=Dom..6=Sab.'),
        priority: prioritySchema.default('media'),
        context: safeContextIdSchema.default('Trabajo'),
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
      annotations: TOOL_UPDATE,
      inputSchema: {
        routineId: safeDocIdSchema,
        title: z.string().trim().min(1).max(100).optional(),
        startTime: hhmmTime.optional(),
        endTime: hhmmTime.optional(),
        recurringDays: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
        priority: prioritySchema.optional(),
        context: safeContextIdSchema.optional(),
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
      annotations: TOOL_DESTRUCTIVE,
      inputSchema: {
        routineId: safeDocIdSchema,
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
      annotations: TOOL_READ_ONLY,
      inputSchema: {
        context: safeContextIdSchema.optional(),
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
      annotations: TOOL_MUTATE,
      inputSchema: {
        name: z.string().trim().min(1).max(140),
        category: z.string().trim().max(60).default('General'),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Color hex inválido (ej. #3dbd7d)').default('#3dbd7d'),
        context: safeContextIdSchema.default('Trabajo'),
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
      annotations: TOOL_UPDATE,
      inputSchema: {
        projectId: safeDocIdSchema,
        name: z.string().trim().min(1).max(140).optional(),
        category: z.string().trim().max(60).optional(),
        color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Color hex inválido').optional(),
        context: safeContextIdSchema.optional(),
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
      annotations: TOOL_DESTRUCTIVE,
      inputSchema: {
        projectId: safeDocIdSchema,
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
      annotations: TOOL_READ_ONLY,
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
      annotations: TOOL_MUTATE,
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
      annotations: TOOL_UPDATE,
      inputSchema: {
        contextId: safeContextIdSchema,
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
      annotations: TOOL_DESTRUCTIVE,
      inputSchema: {
        contextId: safeContextIdSchema,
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
