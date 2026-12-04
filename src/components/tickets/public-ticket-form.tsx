"use client";

import { useState } from "react";
import { CalendarCheck, Link as LinkIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Field, PrioritySelect, SubmitButton, fieldInputClassName } from "@/components/forms/form-fields";
import { AttachmentPicker } from "@/components/attachments/attachment-picker";
import { MAX_PUBLIC_ATTACHMENTS, type CompressedImage } from "@/lib/images";
import type { AttachmentDraft } from "@/services/attachment-service";
import { toast } from "@/hooks/use-toast";
import { publicTicketFormSchema } from "@/lib/schemas";
import type { Priority } from "@/types/task";

const PUBLIC_INITIAL_FORM = {
  title: "",
  requestedAction: "",
  description: "",
  requesterName: "",
  dueDate: "",
  referenceUrl: "",
  priority: "media" as Priority,
  attachments: [] as AttachmentDraft[],
  website: "",
};

type FormErrors = Partial<Record<keyof typeof PUBLIC_INITIAL_FORM, string>>;

function normalizeReferenceUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (/^https?:\/\//i.test(trimmed) || /\s/.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

/** Formulario público: cualquiera con el enlace /tickets puede enviarte una solicitud. */
export function PublicTicketForm() {
  const [form, setForm] = useState(PUBLIC_INITIAL_FORM);
  const [errors, setErrors] = useState<FormErrors>({});
  const [isSaving, setIsSaving] = useState(false);
  const [submittedTicket, setSubmittedTicket] = useState<{ title: string; id?: string } | null>(null);

  const updateField = <K extends keyof typeof PUBLIC_INITIAL_FORM>(key: K, value: (typeof PUBLIC_INITIAL_FORM)[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setErrors((prev) => (prev[key] ? { ...prev, [key]: undefined } : prev));
  };

  const handleSubmit = async () => {
    const normalizedUrl = normalizeReferenceUrl(form.referenceUrl);
    const preparedAttachments = form.attachments.map((att) => ({
      name: att.name,
      mime: att.mime,
      size: att.size,
      width: att.width,
      height: att.height,
      thumb: att.thumb,
      dataUrl: att.dataUrl ?? "",
    }));
    const result = publicTicketFormSchema.safeParse({
      ...form,
      referenceUrl: normalizedUrl,
      attachments: preparedAttachments.length > 0 ? preparedAttachments : undefined,
    });
    if (!result.success) {
      const nextErrors: FormErrors = {};
      for (const issue of result.error.errors) {
        const key = issue.path[0] as keyof typeof PUBLIC_INITIAL_FORM | undefined;
        if (key && !nextErrors[key]) nextErrors[key] = issue.message;
      }
      setErrors(nextErrors);
      toast({ variant: "destructive", title: "Revisa los campos", description: result.error.errors[0].message });
      return;
    }

    setErrors({});
    setIsSaving(true);
    try {
      const response = await fetch("/api/tickets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: result.data.title,
          requestedAction: result.data.requestedAction,
          description: result.data.description || undefined,
          requesterName: result.data.requesterName,
          priority: result.data.priority,
          dueDate: result.data.dueDate || undefined,
          referenceUrl: result.data.referenceUrl || undefined,
          attachments: result.data.attachments,
          website: form.website || undefined,
        }),
      });

      const body = await response.json().catch(() => null);
      if (!response.ok) {
        throw new Error(typeof body?.error === "string" ? body.error : "No se pudo enviar el ticket. Intenta de nuevo.");
      }

      setSubmittedTicket({
        title: result.data.title,
        id: typeof body?.ticketId === "string" ? body.ticketId : undefined,
      });
    } catch (error) {
      toast({
        variant: "destructive",
        title: "No se pudo enviar",
        description: error instanceof Error && error.message ? error.message : "No se pudo enviar el ticket. Intenta de nuevo.",
      });
    } finally {
      setIsSaving(false);
    }
  };

  if (submittedTicket) {
    return (
      <div className="flex flex-col items-center justify-center gap-4 max-w-md mx-auto py-20 text-center">
        <CalendarCheck className="w-12 h-12 text-primary" />
        <h1 className="text-xl font-black tracking-tight">Solicitud enviada</h1>
        <p className="text-sm text-muted-foreground">
          Recibí <span className="font-semibold text-foreground">&ldquo;{submittedTicket.title}&rdquo;</span>. Te responderé en cuanto lo revise.
        </p>
        {submittedTicket.id && (
          <p className="rounded-lg border border-border bg-muted/30 px-3 py-1 font-mono text-xs text-muted-foreground">
            Referencia: #{submittedTicket.id.slice(0, 8)}
          </p>
        )}
        <Button onClick={() => { setForm(PUBLIC_INITIAL_FORM); setErrors({}); setSubmittedTicket(null); }} variant="outline" className="rounded-xl">
          Enviar otro ticket
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 max-w-lg mx-auto pb-12 w-full">
      <div className="space-y-1">
        <h1 className="text-2xl font-black tracking-tight">Enviar una solicitud</h1>
        <p className="text-sm text-muted-foreground">Sin registro ni cuenta. Describe lo que necesitas y te responderé en cuanto lo revise.</p>
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          handleSubmit();
        }}
        noValidate
        className="glass-card-elevated border border-border rounded-3xl p-5 sm:p-6 space-y-4 w-full"
      >
        {/* Campo trampa anti-spam: invisible para personas y excluido de gestores de contraseñas */}
        <input
          type="text"
          name="website"
          tabIndex={-1}
          autoComplete="new-password"
          data-lpignore="true"
          data-1p-ignore="true"
          data-form-type="other"
          aria-hidden="true"
          value={form.website}
          onChange={(e) => updateField("website", e.target.value)}
          className="absolute -left-[9999px] h-0 w-0 opacity-0 pointer-events-none"
        />
        <Field label="Título corto *">
          <Input
            value={form.title}
            onChange={(e) => updateField("title", e.target.value)}
            placeholder="Ej. Ajustar reporte mensual"
            aria-invalid={Boolean(errors.title)}
            className={fieldInputClassName}
          />
          {errors.title && <p className="text-xs text-red-400">{errors.title}</p>}
        </Field>

        <Field label="Acción que se solicita *">
          <Textarea
            value={form.requestedAction}
            onChange={(e) => updateField("requestedAction", e.target.value)}
            placeholder="¿Qué necesitas que se haga exactamente?"
            aria-invalid={Boolean(errors.requestedAction)}
            className="min-h-[80px] rounded-2xl border-border bg-muted/20"
          />
          {errors.requestedAction && <p className="text-xs text-red-400">{errors.requestedAction}</p>}
        </Field>

        <Field label="Descripción (opcional)">
          <Textarea
            value={form.description}
            onChange={(e) => updateField("description", e.target.value)}
            placeholder="Contexto adicional de la tarea"
            aria-invalid={Boolean(errors.description)}
            className="min-h-[80px] rounded-2xl border-border bg-muted/20"
          />
          {errors.description && <p className="text-xs text-red-400">{errors.description}</p>}
        </Field>

        <Field label="Tu nombre *">
          <Input
            value={form.requesterName}
            onChange={(e) => updateField("requesterName", e.target.value)}
            placeholder="Ej. María, equipo de marketing..."
            aria-invalid={Boolean(errors.requesterName)}
            className={fieldInputClassName}
          />
          {errors.requesterName && <p className="text-xs text-red-400">{errors.requesterName}</p>}
        </Field>

        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Fecha límite (opcional)">
            <Input
              type="date"
              value={form.dueDate}
              onChange={(e) => updateField("dueDate", e.target.value)}
              aria-invalid={Boolean(errors.dueDate)}
              className={fieldInputClassName}
            />
            {errors.dueDate && <p className="text-xs text-red-400">{errors.dueDate}</p>}
          </Field>
          <Field label="Prioridad">
            <PrioritySelect value={form.priority} onChange={(priority) => updateField("priority", priority)} />
          </Field>
        </div>

        <Field
          label={
            <span className="flex items-center gap-1.5">
              <LinkIcon className="h-3.5 w-3.5 text-primary" /> Link de referencia (opcional)
            </span>
          }
        >
          <Input
            type="url"
            value={form.referenceUrl}
            onChange={(e) => updateField("referenceUrl", e.target.value)}
            placeholder="https://drive.google.com/..."
            aria-invalid={Boolean(errors.referenceUrl)}
            className={fieldInputClassName}
          />
          {errors.referenceUrl && <p className="text-xs text-red-400">{errors.referenceUrl}</p>}
        </Field>

        <Field label="Imágenes (opcional)">
          <AttachmentPicker
            value={form.attachments}
            onChange={(attachments) => updateField("attachments", attachments)}
            toDraft={(image: CompressedImage): AttachmentDraft => ({
              id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `pub-${Date.now()}-${Math.random().toString(36).slice(2)}`,
              name: image.name,
              mime: image.mime,
              size: image.size,
              width: image.width,
              height: image.height,
              thumb: image.thumb,
              dataUrl: image.dataUrl,
            })}
            max={MAX_PUBLIC_ATTACHMENTS}
          />
        </Field>

        <SubmitButton onClick={handleSubmit} isSaving={isSaving}>
          Crear ticket
        </SubmitButton>
      </form>
    </div>
  );
}
