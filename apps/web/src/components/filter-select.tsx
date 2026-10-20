"use client";

import { useId } from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const ALL = "__all__";

type Option = { value: string; label: string };

type Props = {
  /** Подпись для скринридеров; визуально поле подписано пунктом «Все …». */
  label: string;
  allLabel: string;
  value: string | null;
  onChange: (value: string | null) => void;
  options: Option[];
  disabled?: boolean;
};

/** Компактный фильтр-список с пунктом «Все»: пустое значение = `null`. */
export function FilterSelect({ label, allLabel, value, onChange, options, disabled }: Props) {
  const id = useId();
  return (
    <div>
      <Label htmlFor={id} className="sr-only">
        {label}
      </Label>
      <Select
        value={value ?? ALL}
        onValueChange={(next) => onChange(next === ALL ? null : next)}
        disabled={disabled}
      >
        <SelectTrigger id={id} size="sm" className="w-44">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={ALL}>{allLabel}</SelectItem>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
