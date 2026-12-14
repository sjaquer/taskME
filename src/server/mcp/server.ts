import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Firestore } from 'firebase-admin/firestore';
import packageJson from '../../../package.json';
import { DEFAULT_CONTEXT_RECORDS, serializeContext, serializeTask } from './serializers';
import { registerTaskTools } from './tools-tasks';
import { registerWorkspaceTools } from './tools-workspace';

/**
 * Construye una instancia del servidor MCP de TaskMe con todas sus herramientas y recursos
 * apuntando a los datos de `users/{ownerUid}` en Firestore.
 */
export function createTaskMeMcpServer(db: Firestore, ownerUid: string): McpServer {
  const server = new McpServer(
    {
      name: 'taskme',
      version: packageJson.version,
    },
    {
      instructions:
        'Servidor MCP de TaskMe (app personal de productividad). Permite consultar y gestionar tareas del Kanban, tickets, notas, rutinas semanales, proyectos y contextos.',
    }
  );

  registerTaskTools(server, db, ownerUid);
  registerWorkspaceTools(server, db, ownerUid);

  server.registerResource(
    'contexts',
    'taskme://contexts',
    {
      title: 'Contextos de TaskMe',
      description: 'Lista actual de contextos (Trabajo, Estudio y personalizados).',
      mimeType: 'application/json',
    },
    async (uri) => {
      const snap = await db.collection('users').doc(ownerUid).collection('contexts').get();
      const contexts = snap.empty
        ? DEFAULT_CONTEXT_RECORDS
        : snap.docs.map(serializeContext).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(contexts, null, 2),
          },
        ],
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
      const snap = await db.collection('users').doc(ownerUid).collection('tasks').get();
      const pending = snap.docs
        .map(serializeTask)
        .filter((task) => task.status !== 'Hecho');
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(pending, null, 2),
          },
        ],
      };
    }
  );

  return server;
}
