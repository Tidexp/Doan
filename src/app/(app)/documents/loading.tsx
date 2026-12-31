export default function DocumentsLoading() {
  return (
    <div aria-busy="true" aria-label="Đang tải thư viện tài liệu" className="page-pad">
      <div className="skeleton h-10 w-48" />
      <div className="mt-6 flex h-53 items-end gap-1 px-4">
        {[7, 8, 6.5, 7.5].map((width, i) => (
          <div key={i} className="skeleton h-50" style={{ width: `${width}rem` }} />
        ))}
      </div>
      <div className="mt-10 space-y-4 border-t-2 border-(--text) pt-6">
        {Array.from({ length: 7 }, (_, i) => (
          <div key={i} className="skeleton h-8" />
        ))}
      </div>
    </div>
  );
}
