export default function RespondentLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-2xl flex-col justify-start gap-4 p-4 py-8">
      {children}
    </main>
  );
}
