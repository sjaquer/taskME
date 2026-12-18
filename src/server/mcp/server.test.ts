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
      ref: makeDocRef(path),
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
        update: (ref: ReturnType<typeof makeDocRef>, data: Record<string, unknown>) => ops.push(() => ref.update(data)),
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

  it('expone herramientas, recursos y prompts de TaskMe con anotaciones', async () => {
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'get_overview',
        'get_daily_briefing',
        'search_workspace',
        'list_tasks',
        'get_task',
        'create_task',
        'create_tasks_batch',
        'update_task',
        'batch_update_tasks',
        'toggle_checklist_item',
        'delete_task',
        'cleanup_completed_tasks',
        'list_notes',
        'get_note',
        'create_note',
        'update_note',
        'toggle_note_checklist',
        'delete_note',
        'create_routine',
        'create_project',
        'create_context',
      ])
    );

    const listTasksTool = tools.tools.find((t) => t.name === 'list_tasks');
    const deleteTaskTool = tools.tools.find((t) => t.name === 'delete_task');
    expect(listTasksTool?.annotations?.readOnlyHint).toBe(true);
    expect(deleteTaskTool?.annotations?.destructiveHint).toBe(true);

    const resources = await client.listResources();
    expect(resources.resources.map((r) => r.uri)).toEqual([
      'taskme://contexts',
      'taskme://tasks/pending',
      'taskme://tickets/pending',
      'taskme://notes/pinned',
      'taskme://routines/weekly',
    ]);

    const prompts = await client.listPrompts();
    expect(prompts.prompts.map((p) => p.name)).toEqual(['plan-my-day', 'triage-tickets', 'notes-to-tasks']);
  });

  it('rechaza IDs con barras o path traversal', async () => {
    const badTask = await client.callTool({ name: 'get_task', arguments: { taskId: 'a/b' } });
    expect(badTask.isError).toBe(true);

    const badNote = await client.callTool({ name: 'get_note', arguments: { noteId: '..' } });
    expect(badNote.isError).toBe(true);
  });

  it('crea tareas en lote, gestiona subtareas, completa recurrentes y limpia completadas antiguas', async () => {
    const batchCreated = parseJsonText(
      await client.callTool({
        name: 'create_tasks_batch',
        arguments: {
          tasks: [
            {
              title: 'Pagar internet',
              priority: 'alta',
              dueDate: '2030-05-10',
              dueTime: '14:00',
              recurrence: 'monthly',
              checklist: [{ text: 'Revisar factura', done: false }],
            },
            {
              title: 'Enviar reporte',
              priority: 'media',
            },
          ],
        },
      })
    );
    expect(batchCreated.created).toBe(2);
    const taskId = batchCreated.items[0].id as string;
    const secondId = batchCreated.items[1].id as string;

    const toggledSub = parseJsonText(
      await client.callTool({
        name: 'toggle_checklist_item',
        arguments: { taskId, action: 'toggle', text: 'factura' },
      })
    );
    expect(toggledSub.task.checklist[0].done).toBe(true);

    const batchUpdated = parseJsonText(
      await client.callTool({
        name: 'batch_update_tasks',
        arguments: { taskIds: [taskId, secondId], status: 'Hecho' },
      })
    );
    expect(batchUpdated.updatedCount).toBe(2);
    expect(batchUpdated.createdRecurrences[0]).toMatchObject({ sourceTaskId: taskId, dueDate: '2030-06-10' });

    // Simular tarea completada antigua (> 40 días) para cleanup_completed_tasks
    const oldMs = Date.now() - 40 * 24 * 60 * 60 * 1000;
    const secondDoc = store.get(`users/owner-1/tasks/${secondId}`)!;
    store.set(`users/owner-1/tasks/${secondId}`, {
      ...secondDoc,
      updatedAt: new Date(oldMs),
    });

    const dryRun = parseJsonText(
      await client.callTool({ name: 'cleanup_completed_tasks', arguments: { olderThanDays: 30, dryRun: true } })
    );
    expect(dryRun.matchedCount).toBe(1);
    expect(store.has(`users/owner-1/tasks/${secondId}`)).toBe(true);

    const cleaned = parseJsonText(
      await client.callTool({ name: 'cleanup_completed_tasks', arguments: { olderThanDays: 30, dryRun: false } })
    );
    expect(cleaned.deletedCount).toBe(1);
    expect(store.has(`users/owner-1/tasks/${secondId}`)).toBe(false);
  });

  it('soporta get_note, toggle_note_checklist, search_workspace y get_daily_briefing', async () => {
    const createdNote = parseJsonText(
      await client.callTool({
        name: 'create_note',
        arguments: {
          title: 'Lista de viaje',
          content: '# Equipaje\n- [ ] Pasaporte\n- [ ] Cargador',
          category: 'Otro',
          pinned: true,
        },
      })
    );
    const noteId = createdNote.note.id as string;

    const noteDetails = parseJsonText(await client.callTool({ name: 'get_note', arguments: { noteId } }));
    expect(noteDetails.checklistLines).toHaveLength(2);

    const toggled = parseJsonText(
      await client.callTool({ name: 'toggle_note_checklist', arguments: { noteId, matchText: 'Pasaporte' } })
    );
    expect(toggled.stats.checklistDone).toBe(1);

    const search = parseJsonText(await client.callTool({ name: 'search_workspace', arguments: { query: 'Pasaporte' } }));
    expect(search.notes).toHaveLength(1);

    const briefing = parseJsonText(await client.callTool({ name: 'get_daily_briefing', arguments: { timeZone: 'America/Bogota' } }));
    expect(briefing.pinnedNotes).toHaveLength(1);
    expect(briefing.pinnedNotes[0].title).toBe('Lista de viaje');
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
