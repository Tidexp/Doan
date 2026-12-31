export default function AdminLoading() {
  return (
    <div aria-busy="true" aria-label="Đang tải trang quản trị" className="page-pad">
      <div className="skeleton h-10 w-44" />
      <div className="skeleton mt-3 h-5 w-full max-w-lg" />
      <div className="mt-12 space-y-4 border-t-2 border-(--text) pt-6">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className="skeleton h-11" />
        ))}
      </div>
    </div>
  );
}
