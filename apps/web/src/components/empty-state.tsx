import { cn } from "@/lib/utils";

// Шапка страницы переехала в page-header.tsx; реэкспорт оставлен, чтобы не ломать существующие импорты
export { PageHeader } from "@/components/page-header";

/** Пустое состояние: короткий текст и действие, а не пустая рамка. */
export function EmptyState({
  text,
  children,
  className,
}: {
  text: string;
  children?: React.ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-start gap-3 rounded-lg border border-dashed border-border bg-card/60 p-6 text-sm text-muted-foreground",
        className,
      )}
    >
      <p className="max-w-prose">{text}</p>
      {children}
    </div>
  );
}
