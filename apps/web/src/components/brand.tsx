import { cn } from "@/lib/utils";

// Арка моста с тремя пролётами — знак viadook (исходники и варианты: папка brand/ в корне репозитория)
const MARK_PATH =
  "M160 505V388A844 844 0 0 1 1115 388V505H1046V490A105 105 0 0 0 836 490V505H768V460.5A130.5 130.5 0 0 0 507 460.5V505H438V490A105 105 0 0 0 228 490V505Z";

/**
 * Иконка продукта: знак на скруглённом квадрате. `brand` — синий квадрат с белым знаком (светлый фон),
 * `light` — белый квадрат с синим знаком (тёмная боковая панель).
 */
export function LogoMark({ className, tone = "brand" }: { className?: string; tone?: "brand" | "light" }) {
  return (
    <svg
      viewBox="0 0 512 512"
      aria-hidden="true"
      role="presentation"
      className={cn("size-8 shrink-0", className)}
    >
      <rect width="512" height="512" rx="112" className={tone === "brand" ? "fill-brand" : "fill-white"} />
      <g transform="translate(-17.42 96.23) scale(0.4289)">
        <path d={MARK_PATH} className={tone === "brand" ? "fill-white" : "fill-brand"} />
      </g>
    </svg>
  );
}
