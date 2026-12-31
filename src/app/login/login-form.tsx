"use client";

import { FormEvent, useState, type CSSProperties } from "react";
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

/** What an office shelf holds; nothing of the real library shows before sign-in. */
const FILES: Array<[label: string, colour: number, thick: number]> = [
  ["Nội quy lao động", 1, 7.5],
  ["Quy chế lương thưởng", 2, 9],
  ["Công tác phí", 3, 6.5],
  ["Mua sắm, tài sản", 4, 8],
  ["An toàn thông tin", 5, 7],
  ["Đào tạo", 8, 6],
];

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
    router.push("/dashboard");
    router.refresh();
  }

  return (
    <div className="grid min-h-dvh grid-rows-[auto_1fr] lg:grid-cols-[1.15fr_1fr] lg:grid-rows-1">
      <section className="spine flex flex-col justify-between overflow-hidden py-8 lg:pb-0 lg:pt-14">
        <div className="px-6 lg:px-14">
          <p className="spine-label inline-block px-4 py-2.5 text-lg">Knowledge OS</p>
          <p className="display-title mt-6 max-w-[17ch] text-[28px] text-white lg:mt-10 lg:text-[44px]">
            Hỏi quy định của công ty, xem ngay điều khoản gốc.
          </p>
        </div>
        <div aria-hidden className="mt-8 hidden overflow-hidden lg:block">
          <div className="shelf overflow-hidden border-[#dfe3ec] px-14">
            {FILES.map(([label, colour, thick]) => (
              <span
                key={label}
                className="box-file h-80"
                style={{ "--file": `var(--file-${colour})`, "--thick": `${thick}rem` } as CSSProperties}
              >
                <span className="box-file-label flex min-h-24 items-center justify-center">{label}</span>
                <span className="box-file-ring" />
              </span>
            ))}
          </div>
          <div className="h-16 bg-black/20" />
        </div>
      </section>

      <section className="flex items-start justify-center px-6 py-10 lg:items-center">
        <form onSubmit={onSubmit} className="w-full max-w-sm">
          <h1 className="display-title text-3xl">Đăng nhập</h1>
          <label htmlFor="email" className="mb-1.5 mt-8 block text-sm font-semibold">
            Email
          </label>
          <input
            id="email"
            className="field"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            type="email"
            autoComplete="username"
            required
          />
          <label htmlFor="password" className="mb-1.5 mt-5 block text-sm font-semibold">
            Mật khẩu
          </label>
          <input
            id="password"
            className="field"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            type="password"
            autoComplete="current-password"
            required
          />
          {error ? (
            <p role="alert" className="mt-5 border-2 border-(--danger) bg-(--danger-light) px-3 py-2 text-sm">
              {error}
            </p>
          ) : null}
          <button disabled={loading} className="btn-primary mt-6 min-h-11 w-full">
            {loading ? "Đang đăng nhập…" : "Đăng nhập"}
          </button>
          {googleEnabled ? (
            <button
              type="button"
              className="btn-ghost mt-3 min-h-11 w-full"
              onClick={() => signIn("google", { callbackUrl: "/dashboard" })}
            >
              Đăng nhập bằng Google
            </button>
          ) : null}
          <p className="mt-6 text-sm text-(--text-secondary)">
            Tài khoản do quản trị viên cấp.
            {googleEnabled ? " Đăng nhập bằng Google lần đầu sẽ phải chờ duyệt." : ""}
          </p>
        </form>
      </section>
    </div>
  );
}
