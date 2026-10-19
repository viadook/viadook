"use client";

import { useId } from "react";
import { Label } from "@/components/ui/label";

/** Простой флажок с подписью (нативный input — клавиатура и фокус из коробки). */
export function CheckboxField({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className="flex items-center gap-2">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        className="size-4 rounded-sm border border-input accent-primary outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      />
      <Label htmlFor={id}>{label}</Label>
    </div>
  );
}
