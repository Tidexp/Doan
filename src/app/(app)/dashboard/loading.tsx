export default function DashboardLoading() {
  return (
    <div
      aria-busy="true"
      aria-label="Đang tải tổng quan xử lý"
      className="mx-auto max-w-[1440px] space-y-8 px-4 py-7 sm:px-7 lg:px-10 lg:py-10"
    >
      <div className="space-y-3">
        <div className="h-3 w-36 skeleton rounded" />
        <div className="h-10 w-64 skeleton rounded" />
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div
            key={index}
            className="rounded-2xl border border-[var(--line)] bg-[var(--bg-elev)] p-5"
          >
            <div className="h-4 w-24 skeleton rounded" />
            <div className="mt-3 h-9 w-14 skeleton rounded" />
          </div>
        ))}
      </div>
      <section>
        <div className="mb-3 h-5 w-48 skeleton rounded" />
        <div className="overflow-hidden rounded-2xl border border-[var(--line)] bg-[var(--bg-elev)]">
          {Array.from({ length: 8 }, (_, index) => (
            <div
              key={index}
              className="flex items-center justify-between border-b border-[var(--line)] px-4 py-4 last:border-0"
            >
              <div className="h-4 w-48 skeleton rounded" />
              <div className="h-4 w-16 skeleton rounded" />
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
