import { Suspense } from "react";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { LoginForm } from "./login-form";

export default async function LoginPage() {
  // Not in the middleware: that only sees the cookie, which stays valid after an
  // account is locked. Sending it to /documents and back again never ended.
  const session = await auth();
  if (session?.user?.id) redirect("/dashboard");

  const googleEnabled = Boolean(
    process.env.AUTH_GOOGLE_ID && process.env.AUTH_GOOGLE_SECRET,
  );

  return (
    <Suspense fallback={<div className="p-8">Đang tải...</div>}>
      <LoginForm googleEnabled={googleEnabled} />
    </Suspense>
  );
}
