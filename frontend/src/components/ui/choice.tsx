import type * as React from 'react'

import { cn } from '@/lib/utils'

/** One of several large answers to a question. */
export function Choice({ active, className, ...props }: { active: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" aria-pressed={active} {...props}
    className={cn('min-h-11 rounded-lg border bg-background px-3 py-2 text-left text-sm focus-ring disabled:opacity-50',
      active ? 'border-primary bg-primary/10 font-semibold ring-1 ring-primary' : 'border-input hover:border-primary', className)} />
}

/** A numbered question. Without a number, it follows the previous one shown inside the same `[counter-reset:step]`. */
export function Step({ number, title, children }: { number?: number; title: string; children: React.ReactNode }) {
  return <section aria-label={title} className="space-y-4 rounded-lg border bg-card p-4 shadow-sm sm:p-5">
    <h2 className="flex items-center gap-3 text-lg font-semibold">
      <span aria-hidden="true" className={cn('flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm text-primary-foreground',
        number === undefined && '[counter-increment:step] before:content-[counter(step)]')}>{number}</span>
      {title}</h2>
    {children}
  </section>
}
