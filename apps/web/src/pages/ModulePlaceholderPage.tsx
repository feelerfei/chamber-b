import { Clock3 } from 'lucide-react';
import { AppShell } from '../components/AppShell';

interface ModulePlaceholderPageProps {
  title: string;
  subtitle: string;
  stageTag: string;
  description: string;
}

export function ModulePlaceholderPage({
  title,
  subtitle,
  stageTag,
  description,
}: ModulePlaceholderPageProps) {
  return (
    <AppShell title={title} subtitle={subtitle}>
      <section className="rounded-xl border border-warm-border bg-warm-card p-6 shadow-xs">
        <div className="inline-flex items-center gap-1.5 rounded-full bg-bronze-soft border border-bronze/35 px-3 py-1 text-xs font-medium text-bronze mb-3">
          <Clock3 className="w-3.5 h-3.5" aria-hidden="true" />
          <span>{stageTag}</span>
        </div>
        <h2 className="text-lg font-semibold text-pine mb-2">{title}</h2>
        <p className="text-sm text-ink-muted leading-relaxed">{description}</p>
      </section>
    </AppShell>
  );
}
