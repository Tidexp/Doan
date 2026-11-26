"use client";

import { FormEvent, useState } from "react";
import { signIn } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";

function errorMessage(code: string | null) {
  if (code === "ApprovalPending") {
    return "Yêu cầu của bạn đã được gửi. Vui lòng chờ quản trị viên phê duyệt trước khi đăng nhập.";
  }
  if (code === "AccessDenied") {
    return "Tài khoản này chưa được phê duyệt, đã bị từ chối hoặc bị khóa. Liên hệ quản trị viên nếu bạn cần trợ giúp.";
  }
  if (code === "OAuthAccountNotLinked") {
    return "Email này đã gắn với tài khoản khác. Dùng email/mật khẩu do quản trị viên cấp.";
  }
  if (code === "CredentialsSignin") {
    return "Email hoặc mật khẩu không đúng.";
  }
  return code ? "Không đăng nhập được. Thử lại hoặc liên hệ quản trị viên." : "";
}

export function LoginForm({ googleEnabled }: { googleEnabled: boolean }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState(errorMessage(searchParams.get("error")));
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError("");
    const result = await signIn("credentials", {
      email,
      password,
      redirect: false,
    });
    setLoading(false);
    if (result?.error) {
      setError("Email hoặc mật khẩu không đúng.");
      return;
    }
    router.push("/documents");
    router.refresh();
  }

  return (
    <div className="grid min-h-screen lg:grid-cols-[1.05fr_0.95fr]">
      <section className="relative hidden flex-col justify-between overflow-hidden bg-[var(--forest)] px-12 py-12 text-[#f4eadc] lg:flex">
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 opacity-30"
          style={{
            backgroundImage:
              "repeating-linear-gradient(90deg, transparent, transparent 48px, rgba(244,234,220,0.08) 49px)",
          }}
        />
        <p className="relative kicker text-[#e7c4b0]">Kho nội bộ</p>
        <div className="relative max-w-lg">
          <p className="display-title text-5xl leading-[1.12]">
            Đọc tài liệu công ty như đọc một cuốn sổ tay, không như nói chuyện với chatbot.
          </p>
          <p className="mt-6 max-w-md text-sm leading-7 text-[#d7cbb8]">
            Câu trả lời luôn kèm nguồn. Tài khoản do quản trị viên cấp — đăng nhập
            bằng email nội bộ hoặc Google nếu công ty bật.
          </p>
        </div>
        <p className="relative text-xs tracking-[0.18em] uppercase text-[#c4b49a]">
          Knowledge OS · Vector + Graph
        </p>
      </section>
      <section className="flex items-center justify-center px-6 py-12">
        <form onSubmit={onSubmit} className="w-full max-w-md">
          <p className="kicker">Cổng vào</p>
          <h1 className="display-title mt-2 text-4xl">Đăng nhập</h1>
          <p className="mt-3 mb-8 text-sm leading-6 text-[var(--text-secondary)]">
            Dùng email do quản trị viên cấp. Lần đầu với Google sẽ chờ phê duyệt.
          </p>
          <label className="mb-1 block text-xs font-semibold uppercase tracking-[0.14em] text-[var(--text-secondary)]">
            Email
          </label>
          <input
            className="field mb-4"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            type="email"
            autoComplete="username"
            required
          />
          <label className="mb-1 block text-xs font-semibold uppercase tracking-[0.14em] text-[var(--text-secondary)]">
            Mật khẩu
          </label>
          <input
            className="field mb-5"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            type="password"
            autoComplete="current-password"
            required
          />
          {error ? (
            <p className="mb-4 border border-[var(--danger)] bg-[var(--danger-light)] px-3 py-2 text-sm text-[var(--danger)]">
              {error}
            </p>
          ) : null}
          <button disabled={loading} className="btn-primary w-full">
            {loading ? "Đang mở sổ..." : "Vào hệ thống"}
          </button>
          {googleEnabled ? (
            <button
              type="button"
              className="btn-ghost mt-3 w-full"
              onClick={() => signIn("google", { callbackUrl: "/documents" })}
            >
              Đăng nhập Google
            </button>
          ) : null}
        </form>
      </section>
    </div>
  );
}
