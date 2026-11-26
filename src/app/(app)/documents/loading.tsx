export default function DocumentsLoading() {
  return (
    <div
      aria-busy="true"
      aria-label="Đang tải thư viện tài liệu"
      className="mx-auto max-w-[1440px] space-y-8 px-4 py-7 sm:px-7 lg:px-10 lg:py-10"
    >
      <div className="space-y-3">
        <div className="h-3 w-36 skeleton rounded" />
        <div className="h-10 w-48 skeleton rounded" />
        <div className="h-4 w-80 max-w-full skeleton rounded" />
      </div>
      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div
            key={index}
            className="rounded-2xl border border-[var(--line)] bg-[var(--bg-elev)] p-5"
          >
            <div className="h-4 w-28 skeleton rounded" />
            <div className="mt-3 h-9 w-14 skeleton rounded" />
            <div className="mt-3 h-3 w-36 skeleton rounded" />
          </div>
        ))}
      </div>
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.5fr)_minmax(280px,0.8fr)]">
        <div className="h-64 skeleton rounded-2xl border border-[var(--line)] bg-[var(--bg-elev)]" />
        <div className="h-64 skeleton rounded-2xl bg-[var(--surface-elevated)]" />
      </div>
      <div className="h-80 skeleton rounded-2xl border border-[var(--line)] bg-[var(--bg-elev)]" />
    </div>
  );
}
