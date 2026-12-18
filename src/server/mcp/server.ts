import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import packageJson from '../../../package.json';
import {
  DEFAULT_CONTEXT_RECORDS,
  safeContextIdSchema,
  serializeContext,
  serializeNote,
  serializeRoutine,
  serializeTask,
} from './serializers';
import { registerTaskTools } from './tools-tasks';
import { registerWorkspaceTools } from './tools-workspace';

/**
 * Construye una instancia del servidor MCP de TaskMe con todas sus herramientas,
 * recursos y prompts apuntando a `users/{ownerUid}` en Firestore.
 */
export function createTaskMeMcpServer(db: Firestore, ownerUid: string): McpServer {
  const ownerRef = db.collection('users').doc(ownerUid);

  const server = new McpServer(
    {
      name: 'taskme',
      version: packageJson.version,
    },
    {
      instructions:
        'Servidor MCP de TaskMe (app personal de productividad). Permite consultar y gestionar tareas del Kanban, tickets, notas, rutinas semanales, proyectos y contextos. Usa get_daily_briefing para planificar el día, search_workspace para búsquedas globales y create_tasks_batch / batch_update_tasks para operaciones en lote.',
    }
  );

  registerTaskTools(server, db, ownerUid);
  registerWorkspaceTools(server, db, ownerUid);

  // ── Recursos ───────────────────────────────────────────────
  server.registerResource(
    'contexts',
    'taskme://contexts',
    {
      title: 'Contextos de TaskMe',
      description: 'Lista actual de contextos (Trabajo, Estudio y personalizados).',
      mimeType: 'application/json',
    },
    async (uri) => {
      const snap = await ownerRef.collection('contexts').get();
      const contexts = snap.empty
        ? DEFAULT_CONTEXT_RECORDS
        : snap.docs.map(serializeContext).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(contexts, null, 2) }],
      };
    }
  );

  server.registerResource(
    'pending-tasks',
    'taskme://tasks/pending',
    {
      title: 'Tareas y tickets pendientes',
      description: 'Tareas y tickets en estado Pendiente o Haciendo.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const snap = await ownerRef.collection('tasks').get();
      const pending = snap.docs.map(serializeTask).filter((task) => task.status !== 'Hecho');
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(pending, null, 2) }],
      };
    }
  );

  server.registerResource(
    'pending-tickets',
    'taskme://tickets/pending',
    {
      title: 'Tickets pendientes',
      description: 'Solicitudes recibidas (isTicket=true) aún sin completar.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const snap = await ownerRef.collection('tasks').get();
      const tickets = snap.docs
        .map(serializeTask)
        .filter((task) => task.isTicket && task.status !== 'Hecho');
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(tickets, null, 2) }],
      };
    }
  );

  server.registerResource(
    'pinned-notes',
    'taskme://notes/pinned',
    {
      title: 'Notas fijadas',
      description: 'Notas marcadas como fijadas en TaskMe.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const snap = await ownerRef.collection('notes').get();
      const pinned = snap.docs.map(serializeNote).filter((note) => note.pinned);
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(pinned, null, 2) }],
      };
    }
  );

  server.registerResource(
    'weekly-routines',
    'taskme://routines/weekly',
    {
      title: 'Horario semanal de rutinas',
      description: 'Todas las rutinas semanales configuradas.',
      mimeType: 'application/json',
    },
    async (uri) => {
      const snap = await ownerRef.collection('routines').get();
      const routines = snap.docs
        .map(serializeRoutine)
        .sort((a, b) => a.startTime.localeCompare(b.startTime));
      return {
        contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(routines, null, 2) }],
      };
    }
  );

  // ── Prompts guiados para la IA ─────────────────────────────
  server.registerPrompt(
    'plan-my-day',
    {
      title: 'Planificar mi día',
      description: 'Revisa tus rutinas de hoy, vencidas y prioridades para armar un plan realista.',
      argsSchema: {
        context: safeContextIdSchema.optional().describe('Contexto opcional (ej. Trabajo, Estudio).'),
        timeZone: z.string().max(64).optional().describe('Zona horaria IANA (ej. America/Bogota).'),
      },
    },
    async ({ context, timeZone }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Llama a get_daily_briefing(${JSON.stringify({ ...(context ? { context } : {}), ...(timeZone ? { timeZone } : {}) })}) y organiza mi día en bloques horarios respetando mis rutinas actuales, priorizando tareas vencidas y tickets urgentes. Sugiere qué pasar a "Haciendo" ahora mismo.`,
          },
        },
      ],
    })
  );

  server.registerPrompt(
    'triage-tickets',
    {
      title: 'Revisar y priorizar tickets',
      description: 'Analiza los tickets pendientes, sugiere prioridad/fecha y organiza por proyecto.',
      argsSchema: {
        context: safeContextIdSchema.optional(),
      },
    },
    async ({ context }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Usa list_tasks con isTicket=true y status!="Hecho" (o filtra Pendiente y Haciendo) junto con list_projects${context ? ` en el contexto "${context}"` : ''}. Resume quién pide cada ticket, qué es más urgente y propón cambios de prioridad, fecha o proyecto antes de aplicarlos con batch_update_tasks.`,
          },
        },
      ],
    })
  );

  server.registerPrompt(
    'notes-to-tasks',
    {
      title: 'Convertir apuntes en tareas',
      description: 'Extrae acciones pendientes de tus notas y propone crearlas en el Kanban.',
      argsSchema: {
        context: safeContextIdSchema.optional(),
      },
    },
    async ({ context }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: `Usa list_notes${context ? ` para el contexto "${context}"` : ''} y revisa mis notas más recientes o fijadas. Identifica pendientes o casillas sin marcar, muéstrame las tareas propuestas y, cuando confirme, créalas con create_tasks_batch.`,
          },
        },
      ],
    })
  );

  return server;
}
