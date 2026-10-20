"use client";

import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { roomCreateMark, roomEndMark, roomPatchMark } from "@/api/generated/sdk.gen";
import type { EventOut, MarkOut, StageOut } from "@/api/generated/types.gen";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { FeedTab } from "./feed-tab";
import { MarksTab } from "./marks-tab";
import { isMarkHotkey } from "./timeline";
import { useRoomErrorMessage } from "./use-room-error";

interface TimelinePanelProps {
  interviewId: string;
  stages: StageOut[];
  marks: MarkOut[];
  events: EventOut[];
  startedAt: string | null;
  /** Серверное «сейчас», мс. */
  nowMs: number;
  canMark: boolean;
  onChanged: () => void;
}

type Tab = "marks" | "feed";

/** Левая панель комнаты: вкладки «Метки» (этапы, быстрая метка, клавиша M) и «Лента» (метки и события). */
export function TimelinePanel({
  interviewId,
  stages,
  marks,
  events,
  startedAt,
  nowMs,
  canMark,
  onChanged,
}: TimelinePanelProps) {
  const t = useTranslations("room.timeline");
  const errorMessage = useRoomErrorMessage();
  const [tab, setTab] = useState<Tab>("marks");
  const [justMarked, setJustMarked] = useState<MarkOut | null>(null);

  const onError = (error: unknown) => toast.error(errorMessage(error));
  const createMark = useMutation({
    mutationFn: async (body: {
      kind: "point" | "interval";
      stage_id?: string;
      label?: string;
      comment?: string;
    }) => (await roomCreateMark({ path: { interview_id: interviewId }, body, throwOnError: true })).data,
    onSuccess: onChanged,
    onError,
  });
  const endMark = useMutation({
    mutationFn: async (markId: string) =>
      (await roomEndMark({ path: { mark_id: markId }, throwOnError: true })).data,
    onSuccess: onChanged,
    onError,
  });
  const patchMark = useMutation({
    mutationFn: async ({ markId, comment }: { markId: string; comment: string }) =>
      (
        await roomPatchMark({
          path: { mark_id: markId },
          body: { comment },
          throwOnError: true,
        })
      ).data,
    onSuccess: onChanged,
    onError,
  });

  const busy = createMark.isPending || endMark.isPending;
  const disabled = !canMark || busy;
  const hotkeyLabel = t("hotkeyLabel");
  const { mutate: createPoint } = createMark;

  // Клавиша M: точка «Метка» в текущий момент и сразу поле комментария к ней. В полях ввода и диалогах не срабатывает.
  useEffect(() => {
    if (!canMark) return;
    function onKeyDown(event: KeyboardEvent) {
      if (busy || !isMarkHotkey(event, event.target)) return;
      event.preventDefault();
      createPoint(
        { kind: "point", label: hotkeyLabel },
        {
          onSuccess: (mark) => {
            setTab("marks");
            setJustMarked(mark);
          },
        },
      );
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [canMark, busy, createPoint, hotkeyLabel]);

  return (
    <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)} className="h-full min-h-0 gap-0">
      <TabsList className="mx-4 mt-3 w-auto self-stretch">
        <TabsTrigger value="marks">{t("tabs.marks")}</TabsTrigger>
        <TabsTrigger value="feed">{t("tabs.feed")}</TabsTrigger>
      </TabsList>
      <TabsContent value="marks" className="min-h-0 overflow-y-auto p-4">
        <MarksTab
          stages={stages}
          marks={marks}
          startedAt={startedAt}
          nowMs={nowMs}
          disabled={disabled}
          canMark={canMark}
          justMarked={justMarked}
          onStartInterval={(stageId) => createMark.mutate({ kind: "interval", stage_id: stageId })}
          onEndInterval={(markId) => endMark.mutate(markId)}
          onPoint={(stageId) => createMark.mutate({ kind: "point", stage_id: stageId })}
          onFreeMark={(values) => createMark.mutateAsync({ kind: "point", ...values })}
          onComment={(markId, comment) => patchMark.mutateAsync({ markId, comment })}
          onDismissJustMarked={() => setJustMarked(null)}
        />
      </TabsContent>
      <TabsContent value="feed" className="min-h-0 overflow-y-auto p-4">
        <h2 className="sr-only">{t("feed.title")}</h2>
        <FeedTab
          stages={stages}
          marks={marks}
          events={events}
          startedAt={startedAt}
          onChanged={onChanged}
          onError={onError}
        />
      </TabsContent>
    </Tabs>
  );
}
