export default function ChatLoading() {
  return (
    <div aria-busy="true" aria-label="Đang tải trang hỏi đáp" className="flex h-full">
      <div className="hidden w-72 shrink-0 space-y-4 border-r border-(--border) p-5 lg:block">
        {Array.from({ length: 6 }, (_, i) => (
          <div key={i} className="skeleton h-6" />
        ))}
      </div>
      <div className="mx-auto flex w-full max-w-3xl flex-col justify-end px-5 pb-8">
        <div className="skeleton h-9 w-full max-w-md" />
        <div className="skeleton mt-5 h-28" />
      </div>
    </div>
  );
}
