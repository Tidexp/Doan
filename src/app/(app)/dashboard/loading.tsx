export default function HomeLoading() {
  return (
    <div aria-busy="true" aria-label="Đang tải trang chủ" className="page-pad">
      <div className="grid gap-x-14 gap-y-12 lg:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
        <div>
          <div className="skeleton h-10 w-full max-w-md" />
          <div className="skeleton mt-5 h-28" />
          <div className="mt-16 flex h-53 items-end gap-1 px-4">
            {[7, 8, 6.5, 7.5].map((width, i) => (
              <div key={i} className="skeleton h-50" style={{ width: `${width}rem` }} />
            ))}
          </div>
        </div>
        <div className="space-y-4 border-t-2 border-(--text) pt-5">
          {Array.from({ length: 6 }, (_, i) => (
            <div key={i} className="skeleton h-7" />
          ))}
        </div>
      </div>
    </div>
  );
}
