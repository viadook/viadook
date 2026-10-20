import { cn } from "@/lib/utils";

/** Время и размеры — моноширинными цифрами, чтобы столбцы не «прыгали». */
export function Timecode({ children, className }: { children: React.ReactNode; className?: string }) {
  return <span className={cn("font-mono text-[0.8125rem] tabular-nums", className)}>{children}</span>;
}
