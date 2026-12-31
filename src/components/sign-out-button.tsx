"use client";

import { signOut } from "next-auth/react";
import { LogOut } from "lucide-react";

export function SignOutButton() {
  return (
    <button type="button" onClick={() => void signOut({ callbackUrl: "/login" })} className="btn-ghost">
      <LogOut size={17} /> Đăng xuất
    </button>
  );
}
