'use client';

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef } from 'react';
import { cn } from '@/lib/utils';

type AutoTextareaProps = React.ComponentProps<'textarea'>;

/**
 * Textarea que crece y se encoge automáticamente con su contenido sin depender
 * de arrastrar la esquina manual. Usa `field-sizing: content` nativo cuando el
 * navegador lo soporta y un fallback por `scrollHeight` en WebViews antiguos.
 */
export const AutoTextarea = forwardRef<HTMLTextAreaElement, AutoTextareaProps>(
  ({ className, value, onChange, ...props }, ref) => {
    const innerRef = useRef<HTMLTextAreaElement>(null);
    useImperativeHandle(ref, () => innerRef.current as HTMLTextAreaElement);

    const syncFallbackHeight = useCallback(() => {
      const el = innerRef.current;
      if (!el) return;
      if (typeof CSS !== 'undefined' && CSS.supports?.('field-sizing', 'content')) return;
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    }, []);

    useEffect(() => {
      syncFallbackHeight();
    }, [value, syncFallbackHeight]);

    return (
      <textarea
        ref={innerRef}
        value={value}
        onChange={(event) => {
          onChange?.(event);
          syncFallbackHeight();
        }}
        className={cn(
          'w-full resize-none rounded-2xl border border-border bg-muted/20 px-4 py-3 text-base leading-relaxed text-foreground placeholder:text-muted-foreground/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:opacity-50 [field-sizing:content]',
          className
        )}
        {...props}
      />
    );
  }
);
AutoTextarea.displayName = 'AutoTextarea';
