'use client';

import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Field, FormPanel, PrioritySelect, ProjectSelect, SubmitButton, fieldInputClassName } from '@/components/forms/form-fields';
import { ChecklistEditor } from '@/components/forms/checklist-editor';
import { AttachmentField } from '@/components/attachments/attachment-field';
import { AutoTextarea } from '@/components/notes/auto-textarea';
import type { AttachmentDraft } from '@/services/attachment-service';
import { RECURRENCE_LABELS } from '@/lib/tasks';
import type { ChecklistItem, Priority, Project, Recurrence } from '@/types/task';

export interface TaskFormState {
  title: string;
  description: string;
  priority: Priority;
  status: string;
  tags: string;
  dueDate: string;
  dueTime: string;
  recurrence: Recurrence | '';
  checklist: ChecklistItem[];
  attachments: AttachmentDraft[];
  projectId: string;
}

const NO_RECURRENCE = 'no-repite';

interface TaskFormPanelProps {
  isEditing: boolean;
  value: TaskFormState;
  onChange: (patch: Partial<TaskFormState>) => void;
  onSubmit: () => void;
  onCancel: () => void;
  isSaving: boolean;
  statusOptions: readonly string[];
  projects: Project[];
  maxTags: number;
}

/**
 * Formulario compacto en 2 columnas (escritorio) para crear/editar tareas sin scroll excesivo.
 * Mantiene el contenedor FormPanel sin modal para estabilidad en WebView Android.
 */
export function TaskFormPanel({
  isEditing,
  value,
  onChange,
  onSubmit,
  onCancel,
  isSaving,
  statusOptions,
  projects,
  maxTags,
}: TaskFormPanelProps) {
  return (
    <FormPanel
      title={isEditing ? 'Editar tarea' : 'Nueva tarea'}
      onClose={onCancel}
      className="p-4 sm:p-5 space-y-3"
    >
      <div className="grid gap-4 md:grid-cols-5">
        {/* Columna principal: contenido y subtareas */}
        <div className="space-y-3 md:col-span-3">
          <Field label="Título" className="space-y-1.5">
            <Input
              value={value.title}
              onChange={(event) => onChange({ title: event.target.value })}
              placeholder="¿Qué hay que hacer?"
              className="h-10 rounded-xl border-border bg-muted/20"
            />
          </Field>

          <Field label="Descripción" className="space-y-1.5">
            <AutoTextarea
              value={value.description}
              onChange={(event) => onChange({ description: event.target.value })}
              placeholder="Detalles, pasos o notas de esta tarea..."
              className="min-h-[96px] rounded-xl px-3 py-2 text-sm"
            />
          </Field>

          <Field label="Subtareas" className="space-y-1.5">
            <div className="rounded-xl border border-border/70 bg-muted/10 px-2.5 py-2">
              <ChecklistEditor value={value.checklist} onChange={(checklist) => onChange({ checklist })} />
            </div>
          </Field>
        </div>

        {/* Columna secundaria: propiedades compactas */}
        <div className="space-y-3 md:col-span-2">
          <div className="grid grid-cols-2 gap-2.5">
            <Field label="Estado" className="space-y-1.5">
              <Select value={value.status} onValueChange={(v) => onChange({ status: v })}>
                <SelectTrigger className={`${fieldInputClassName} h-10 rounded-xl`}>
                  <SelectValue placeholder="Estado" />
                </SelectTrigger>
                <SelectContent className="border-border bg-card">
                  {statusOptions.map((status) => (
                    <SelectItem key={`form-status-${status}`} value={status}>
                      {status}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>

            <Field label="Prioridad" className="space-y-1.5">
              <PrioritySelect
                value={value.priority}
                onChange={(priority) => onChange({ priority })}
                className="h-10 rounded-xl"
              />
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <Field label="Fecha límite" className="space-y-1.5">
              <Input
                type="date"
                value={value.dueDate}
                onChange={(event) => onChange({ dueDate: event.target.value })}
                className="h-10 rounded-xl border-border bg-muted/20"
              />
            </Field>
            <Field label="Hora" className="space-y-1.5">
              <Input
                type="time"
                value={value.dueTime}
                onChange={(event) => onChange({ dueTime: event.target.value })}
                disabled={!value.dueDate}
                className="h-10 rounded-xl border-border bg-muted/20"
              />
            </Field>
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <Field label="Proyecto" className="space-y-1.5">
              <ProjectSelect
                value={value.projectId}
                onChange={(projectId) => onChange({ projectId })}
                projects={projects}
                className="h-10 rounded-xl"
              />
            </Field>

            <Field label="Repetir" className="space-y-1.5">
              <Select
                value={value.recurrence || NO_RECURRENCE}
                onValueChange={(v) => onChange({ recurrence: v === NO_RECURRENCE ? '' : (v as Recurrence) })}
                disabled={!value.dueDate}
              >
                <SelectTrigger className={`${fieldInputClassName} h-10 rounded-xl`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent className="border-border bg-card">
                  <SelectItem value={NO_RECURRENCE}>No se repite</SelectItem>
                  {(Object.keys(RECURRENCE_LABELS) as Recurrence[]).map((key) => (
                    <SelectItem key={key} value={key}>
                      {RECURRENCE_LABELS[key]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          </div>

          <Field label="Etiquetas" className="space-y-1.5">
            <Input
              value={value.tags}
              onChange={(event) => onChange({ tags: event.target.value })}
              placeholder={`cliente, urgente (máx. ${maxTags})`}
              className="h-10 rounded-xl border-border bg-muted/20"
            />
          </Field>

          <Field label="Imágenes" className="space-y-1.5">
            <AttachmentField value={value.attachments} onChange={(attachments) => onChange({ attachments })} />
          </Field>
        </div>
      </div>

      <SubmitButton onClick={onSubmit} isSaving={isSaving}>
        {isEditing ? 'Guardar cambios' : 'Crear tarea'}
      </SubmitButton>
    </FormPanel>
  );
}
