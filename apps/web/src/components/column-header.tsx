import type * as React from "react";
import { TableHead } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/** Тихий заголовок столбца: мелкий серый текст, `scope="col"` для скринридеров. */
export function ColumnHeader({ className, ...props }: React.ComponentProps<typeof TableHead>) {
  return (
    <TableHead
      scope="col"
      className={cn("h-9 text-xs font-medium text-muted-foreground", className)}
      {...props}
    />
  );
}
