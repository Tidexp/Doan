import { requireSession } from "@/lib/auth/guards";
import GraphClient from "./graph-client";

export const metadata = { title: "Đồ thị tri thức" };

export default async function GraphPage({ searchParams }: { searchParams: Promise<{ view?: string; id?: string }> }) {
  const session = await requireSession();
  const { view, id } = await searchParams;
  return <GraphClient role={session.user.role} initialView={view} initialDocument={id} />;
}
