import { cn } from "@/lib/utils";

/** Знак продукта: три дорожки разной длины на одной шкале времени. Только токены цвета. */
export function LogoMark({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 32 32"
      aria-hidden="true"
      className={cn("size-8 shrink-0", className)}
      role="presentation"
    >
      <rect width="32" height="32" rx="8" className="fill-primary" />
      <rect x="7" y="9" width="12" height="3" rx="1.5" className="fill-primary-foreground" />
      <rect
        x="11"
        y="14.5"
        width="14"
        height="3"
        rx="1.5"
        className="fill-primary-foreground"
        opacity="0.8"
      />
      <rect x="7" y="20" width="9" height="3" rx="1.5" className="fill-primary-foreground" opacity="0.6" />
      <rect
        x="22.5"
        y="7"
        width="1.5"
        height="18"
        rx="0.75"
        className="fill-primary-foreground"
        opacity="0.9"
      />
    </svg>
  );
}
