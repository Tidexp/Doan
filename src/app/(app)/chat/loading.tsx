export default function ChatLoading() {
  return (
    <div
      aria-busy="true"
      aria-label="Đang tải trang hỏi đáp"
      className="flex min-h-[calc(100vh-1px)] flex-col bg-[var(--bg)]"
    >
      <header className="border-b border-[var(--line)] px-4 py-4 sm:px-7 lg:px-10">
        <div className="mx-auto flex max-w-5xl items-center gap-3">
          <div className="h-10 w-10 skeleton rounded-xl" />
          <div className="space-y-2">
            <div className="h-3 w-32 skeleton rounded" />
            <div className="h-5 w-44 skeleton rounded" />
          </div>
        </div>
      </header>
      <main className="flex flex-1 items-center px-4 py-10 sm:px-7">
        <div className="mx-auto w-full max-w-3xl">
          <div className="mx-auto max-w-xl space-y-3 text-center">
            <div className="mx-auto h-14 w-14 skeleton rounded-2xl" />
            <div className="mx-auto h-3 w-48 skeleton rounded" />
            <div className="mx-auto h-9 w-3/4 skeleton rounded" />
            <div className="mx-auto h-4 w-full skeleton rounded" />
          </div>
          <div className="mt-8 grid gap-3 sm:grid-cols-3">
            {Array.from({ length: 3 }, (_, index) => (
              <div
                key={index}
                className="h-36 skeleton rounded-2xl border border-[var(--line)] bg-[var(--bg-elev)]"
              />
            ))}
          </div>
        </div>
      </main>
      <footer className="border-t border-[var(--line)] px-4 py-5 sm:px-7">
        <div className="mx-auto h-14 max-w-3xl skeleton rounded-2xl border border-[var(--line)] bg-[var(--bg-elev)]" />
      </footer>
    </div>
  );
}
