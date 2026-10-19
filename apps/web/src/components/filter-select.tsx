"use client";

import { useId } from "react";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const ALL = "__all__";

type Option = { value: string; label: string };

type Props = {
  label: string;
  allLabel: string;
  value: string | null;
  onChange: (value: string | null) => void;
  options: Option[];
  disabled?: boolean;
};

/** Фильтр-список с пунктом «Все»: подпись над полем, пустое значение = `null`. */
export function FilterSelect({ label, allLabel, value, onChange, options, disabled }: Props) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Select
        value={value ?? ALL}
        onValueChange={(next) => onChange(next === ALL ? null : next)}
        disabled={disabled}
      >
        <SelectTrigger id={id} className="w-52">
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
