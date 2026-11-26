export default function DocumentDetailLoading() {
  return (
    <div
      aria-busy="true"
      aria-label="Đang tải chi tiết tài liệu"
      className="mx-auto max-w-5xl space-y-8 px-4 py-7 sm:px-7 lg:px-10 lg:py-10"
    >
      <div className="space-y-3">
        <div className="h-9 w-2/3 skeleton rounded" />
        <div className="h-4 w-56 skeleton rounded" />
      </div>
      <section>
        <div className="mb-3 h-5 w-40 skeleton rounded" />
        <div className="overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--bg-elev)]">
          {Array.from({ length: 4 }, (_, index) => (
            <div
              key={index}
              className="flex justify-between border-b border-[var(--line)] px-4 py-3 last:border-0"
            >
              <div className="h-4 w-44 skeleton rounded" />
              <div className="h-4 w-14 skeleton rounded" />
            </div>
          ))}
        </div>
      </section>
      <section className="space-y-3">
        <div className="h-5 w-24 skeleton rounded" />
        {Array.from({ length: 4 }, (_, index) => (
          <div
            key={index}
            className="h-28 skeleton rounded-xl border border-[var(--line)] bg-[var(--bg-elev)]"
          />
        ))}
      </section>
    </div>
  );
}
