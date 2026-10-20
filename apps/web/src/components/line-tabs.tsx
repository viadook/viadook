"use client";

import type * as React from "react";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

/** Вкладки в виде подчёркнутых заголовков над содержимым страницы. */
export function LineTabsList({ className, ...props }: React.ComponentProps<typeof TabsList>) {
  return (
    <TabsList variant="line" className={cn("h-10 w-full justify-start border-b", className)} {...props} />
  );
}

export function LineTabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsTrigger>) {
  return <TabsTrigger className={cn("h-10 flex-none px-3 after:bottom-[-1px]", className)} {...props} />;
}
