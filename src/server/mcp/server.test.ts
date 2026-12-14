import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Firestore } from 'firebase-admin/firestore';
import { createTaskMeMcpServer } from './server';

/** Firestore mínimo en memoria para probar el servidor MCP sin emuladores. */
function createInMemoryDb(): { db: Firestore; store: Map<string, Record<string, unknown>> } {
  const store = new Map<string, Record<string, unknown>>();
  let autoId = 0;

  const makeSnap = (path: string, id: string) => {
    const data = store.get(path);
    return {
      id,
      exists: data !== undefined,
      data: () => (data ? { ...data } : undefined),
      get: (field: string) => (data ? data[field] : undefined),
    };
  };

  const makeDocRef = (path: string) => {
    const id = path.split('/').pop()!;
    return {
      id,
      path,
      collection: (sub: string) => makeColRef(`${path}/${sub}`),
      get: async () => makeSnap(path, id),
      set: async (data: Record<string, unknown>) => {
        store.set(path, { ...data });
      },
      update: async (updates: Record<string, unknown>) => {
        const current = store.get(path) ?? {};
        const next = { ...current };
        for (const [k, v] of Object.entries(updates)) {
          if (v && typeof v === 'object' && v.constructor?.name === 'DeleteTransform') {
            delete next[k];
          } else {
            next[k] = v;
          }
        }
        store.set(path, next);
      },
      delete: async () => {
        store.delete(path);
      },
    };
  };

  const makeColRef = (colPath: string) => {
    const listDocs = () => {
      const prefix = `${colPath}/`;
      return Array.from(store.keys())
        .filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes('/'))
        .map((k) => makeSnap(k, k.slice(prefix.length)));
    };
    return {
      doc: (id?: string) => makeDocRef(`${colPath}/${id ?? `doc-${++autoId}`}`),
      limit: (n: number) => ({
        get: async () => {
          const docs = listDocs().slice(0, n);
          return { empty: docs.length === 0, size: docs.length, docs };
        },
      }),
      get: async () => {
        const docs = listDocs();
        return { empty: docs.length === 0, size: docs.length, docs };
      },
    };
  };

  const db = {
    collection: (name: string) => makeColRef(name),
    batch: () => {
      const ops: Array<() => Promise<void>> = [];
      return {
        set: (ref: ReturnType<typeof makeDocRef>, data: Record<string, unknown>) => ops.push(() => ref.set(data)),
        delete: (ref: ReturnType<typeof makeDocRef>) => ops.push(() => ref.delete()),
        commit: async () => {
          for (const op of ops) await op();
        },
      };
    },
  } as unknown as Firestore;

  return { db, store };
}

function parseJsonText(result: Awaited<ReturnType<Client['callTool']>>) {
  const content = 'content' in result && Array.isArray(result.content) ? result.content : [];
  const first = content[0] as { type: string; text: string } | undefined;
  return JSON.parse(first?.text ?? '{}');
}

describe('TaskMe MCP server', () => {
  let client: Client;
  let store: Map<string, Record<string, unknown>>;

  beforeEach(async () => {
    const mock = createInMemoryDb();
    store = mock.store;
    const server = createTaskMeMcpServer(mock.db, 'owner-1');
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    client = new Client({ name: 'test-client', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  });

  afterEach(async () => {
    await client.close();
  });

  it('expone herramientas y recursos de TaskMe', async () => {
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name);
    expect(names).toContain('get_overview');
    expect(names).toContain('list_tasks');
    expect(names).toContain('create_task');
    expect(names).toContain('update_task');
    expect(names).toContain('create_note');
    expect(names).toContain('create_routine');
    expect(names).toContain('create_project');
    expect(names).toContain('create_context');

    const resources = await client.listResources();
    expect(resources.resources.map((r) => r.uri)).toEqual(['taskme://contexts', 'taskme://tasks/pending']);
  });

  it('crea tareas, completa recurrentes generando la siguiente ocurrencia y borra adjuntos asociados', async () => {
    const created = parseJsonText(
      await client.callTool({
        name: 'create_task',
        arguments: {
          title: 'Pagar internet',
          priority: 'alta',
          dueDate: '2030-05-10',
          dueTime: '14:00',
          recurrence: 'monthly',
          checklist: [{ text: 'Revisar factura', done: true }],
        },
      })
    );
    expect(created.created).toBe(true);
    const taskId = created.task.id as string;

    const updated = parseJsonText(
      await client.callTool({
        name: 'update_task',
        arguments: { taskId, status: 'Hecho' },
      })
    );
    expect(updated.task.status).toBe('Hecho');
    expect(updated.nextOccurrence).toMatchObject({ dueDate: '2030-06-10' });

    const listed = parseJsonText(await client.callTool({ name: 'list_tasks', arguments: {} }));
    expect(listed.total).toBe(2);

    // Simular adjunto y verificar que delete_task lo elimina también
    const existingTask = store.get(`users/owner-1/tasks/${taskId}`)!;
    store.set(`users/owner-1/tasks/${taskId}`, {
      ...existingTask,
      attachments: [{ id: 'att-1', name: 'recibo.webp', mime: 'image/webp', size: 100, width: 10, height: 10, thumb: 't' }],
    });
    store.set('users/owner-1/attachments/att-1', { userId: 'owner-1', data: 'data:image/webp;base64,AA==' });

    const deleted = parseJsonText(await client.callTool({ name: 'delete_task', arguments: { taskId } }));
    expect(deleted.deletedAttachments).toBe(1);
    expect(store.has('users/owner-1/attachments/att-1')).toBe(false);
  });

  it('valida rutinas y detecta choques de horario', async () => {
    const invalid = await client.callTool({
      name: 'create_routine',
      arguments: {
        title: 'Inválida',
        startTime: '18:00',
        endTime: '17:00',
        recurringDays: [1],
      },
    });
    expect(invalid.isError).toBe(true);

    await client.callTool({
      name: 'create_routine',
      arguments: {
        title: 'Gimnasio',
        startTime: '18:00',
        endTime: '19:00',
        recurringDays: [1, 3],
      },
    });

    const overlapping = parseJsonText(
      await client.callTool({
        name: 'create_routine',
        arguments: {
          title: 'Inglés',
          startTime: '18:30',
          endTime: '19:30',
          recurringDays: [1],
        },
      })
    );
    expect(overlapping.overlappingRoutines).toHaveLength(1);
    expect(overlapping.overlappingRoutines[0].title).toBe('Gimnasio');
  });

  it('crea contexto nuevo preservando los de fábrica', async () => {
    const created = parseJsonText(
      await client.callTool({
        name: 'create_context',
        arguments: { name: 'Personal', color: '#a855f7', icon: 'home' },
      })
    );
    expect(created.created).toBe(true);

    const list = parseJsonText(await client.callTool({ name: 'list_contexts', arguments: {} }));
    expect(list.items.map((c: { name: string }) => c.name)).toEqual(['Trabajo', 'Estudio', 'Personal']);
  });
});
