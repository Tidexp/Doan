export default function DocumentLoading() {
  return (
    <div aria-busy="true" aria-label="Đang mở văn bản" className="page-pad">
      <div className="skeleton h-4 w-20" />
      <div className="skeleton mt-4 h-9 w-2/3 max-w-xl" />
      <div className="skeleton mt-3 h-4 w-56" />
      <div className="mt-12 grid gap-8 lg:grid-cols-[17rem_minmax(0,1fr)]">
        <div className="hidden space-y-3 border-t-2 border-(--text) pt-4 lg:block">
          {Array.from({ length: 9 }, (_, i) => (
            <div key={i} className="skeleton h-6" />
          ))}
        </div>
        <div className="bg-(--surface) px-2 py-4 sm:p-8">
          <div className="sheet mx-auto max-w-[50rem] space-y-4 px-5 py-8 sm:px-16 sm:py-14">
            {Array.from({ length: 12 }, (_, i) => (
              <div key={i} className="skeleton h-4" style={{ width: `${i % 4 === 3 ? 55 : 100}%` }} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
