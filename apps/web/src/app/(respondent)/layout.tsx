export default function RespondentLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-140 flex-col gap-6 px-4 py-6 sm:py-10">
      {children}
    </main>
  );
}
