import { redirect } from "next/navigation";
import { requireSession } from "@/lib/auth/guards";
import QualityClient from "./quality-client";

export const metadata = { title: "Chất lượng dữ liệu" };

export default async function QualityPage({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const session = await requireSession();
  if (session.user.role !== "admin" && session.user.role !== "manager") redirect("/documents");
  const { q } = await searchParams;
  return <QualityClient role={session.user.role} initialQuery={q ?? ""} />;
}
