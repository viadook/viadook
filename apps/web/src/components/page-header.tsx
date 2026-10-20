import Link from "next/link";
import { cn } from "@/lib/utils";

export type Crumb = { label: string; href?: string };

type PageHeaderProps = {
  title: string;
  /** Хлебные крошки над заголовком: Клиент → Проект → Интервью */
  breadcrumbs?: Crumb[];
  description?: React.ReactNode;
  /** Статус или метка рядом с заголовком */
  badge?: React.ReactNode;
  /** Главные действия справа */
  actions?: React.ReactNode;
  className?: string;
};

/** Единая шапка страницы: крошки, заголовок со статусом, описание, действия. */
export function PageHeader({ title, breadcrumbs, description, badge, actions, className }: PageHeaderProps) {
  return (
    <header className={cn("mb-6 flex flex-col gap-3", className)}>
      {breadcrumbs && breadcrumbs.length > 0 && (
        <nav aria-label="breadcrumb">
          <ol className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
            {breadcrumbs.map((crumb, index) => (
              <li key={crumb.href ?? crumb.label} className="flex items-center gap-1.5">
                {index > 0 && <span aria-hidden="true">/</span>}
                {crumb.href ? (
                  <Link href={crumb.href} className="rounded-sm hover:text-foreground hover:underline">
                    {crumb.label}
                  </Link>
                ) : (
                  <span aria-current="page">{crumb.label}</span>
                )}
              </li>
            ))}
          </ol>
        </nav>
      )}
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-2xl leading-tight font-semibold tracking-tight text-balance">{title}</h1>
            {badge}
          </div>
          {description && (
            <div className="mt-1.5 max-w-prose text-sm text-muted-foreground">{description}</div>
          )}
        </div>
        {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
      </div>
    </header>
  );
}
