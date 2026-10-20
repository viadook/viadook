"use client";

import { useRouter } from "next/navigation";
import type * as React from "react";
import { TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/**
 * Строка таблицы, ведущая на страницу. Клавиатура и скринридеры работают через ссылку внутри строки,
 * а щелчок по пустому месту строки — удобство для мыши; нажатия на ссылки и кнопки внутри не перехватываются.
 */
export function ClickableRow({
  href,
  className,
  onClick,
  ...props
}: { href: string } & React.ComponentProps<typeof TableRow>) {
  const router = useRouter();
  return (
    <TableRow
      className={cn("cursor-pointer", className)}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented) return;
        // События из порталов (меню, диалоги) всплывают по дереву React, но лежат вне строки в DOM
        if (!event.currentTarget.contains(event.target as Node)) return;
        if ((event.target as HTMLElement).closest("a, button, input, [role=combobox], [role=menuitem]"))
          return;
        router.push(href);
      }}
      {...props}
    />
  );
}
