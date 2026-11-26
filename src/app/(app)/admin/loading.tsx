function Skeleton({ className }: { className: string }) {
  return (
    <div
      aria-hidden="true"
      className={`skeleton rounded-lg ${className}`}
    />
  );
}

export default function AdminLoading() {
  return (
    <div
      aria-busy="true"
      aria-label="Đang tải trang quản trị"
      className="mx-auto max-w-[1440px] space-y-8 px-4 py-7 sm:px-7 lg:px-10 lg:py-10"
    >
      <header className="flex items-end justify-between gap-5">
        <div className="space-y-3">
          <Skeleton className="h-3 w-36" />
          <Skeleton className="h-10 w-48" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <Skeleton className="hidden h-10 w-44 rounded-full sm:block" />
      </header>

      <section className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <article
            key={index}
            className="rounded-2xl border border-[var(--line)] bg-[var(--bg-elev)] p-5"
          >
            <Skeleton className="h-4 w-28" />
            <Skeleton className="mt-3 h-9 w-14" />
            <Skeleton className="mt-3 h-3 w-36" />
          </article>
        ))}
      </section>

      <section className="grid gap-4 xl:grid-cols-[minmax(0,1.35fr)_minmax(300px,.8fr)]">
        <div className="rounded-2xl border border-[var(--line)] bg-[var(--bg-elev)] p-6">
          <Skeleton className="h-6 w-40" />
          <Skeleton className="mt-2 h-4 w-64" />
          <div className="mt-6 grid gap-4 sm:grid-cols-2">
            {Array.from({ length: 5 }, (_, index) => (
              <Skeleton key={index} className="h-10 w-full" />
            ))}
          </div>
          <Skeleton className="mt-6 h-10 w-36" />
        </div>
        <div className="space-y-4">
          <div className="rounded-2xl border border-[var(--line)] bg-[var(--bg-elev)] p-5">
            <Skeleton className="h-6 w-32" />
            <Skeleton className="mt-4 h-10 w-full" />
          </div>
          <div className="rounded-2xl bg-[var(--surface-elevated)] p-5">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="mt-3 h-4 w-full" />
            <Skeleton className="mt-5 h-10 w-full" />
          </div>
        </div>
      </section>

      <section className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-elev)]">
        <div className="flex items-center justify-between border-b border-[var(--line)] p-6">
          <div className="space-y-2">
            <Skeleton className="h-5 w-56" />
            <Skeleton className="h-4 w-72" />
          </div>
          <Skeleton className="h-10 w-64" />
        </div>
        {Array.from({ length: 5 }, (_, index) => (
          <div
            key={index}
            className="grid grid-cols-6 gap-4 border-b border-[var(--line)] px-6 py-5 last:border-0"
          >
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ))}
      </section>
    </div>
  );
}
