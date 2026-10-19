import { RoomPage } from "@/features/room/room-page";

export default async function InterviewRoomPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <RoomPage interviewId={id} />;
}
