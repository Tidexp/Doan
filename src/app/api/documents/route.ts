import { NextResponse } from "next/server";
import { and, desc, eq, exists, inArray, or, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { auth } from "@/auth";
import { canAccessSource } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { env } from "@/lib/env";
import { departments, sourcePermissions, sources, users } from "@/lib/db/schema";
import { graphStates } from "@/lib/graph/document-state";
import { enqueueDocumentJob } from "@/lib/queue/queues";

export const runtime = "nodejs";

// UTF-8 text without NUL bytes. Stream mode tolerates a multi-byte character
// cut off at the end of the sample, but nothing invalid before it.
const looksLikeText = (buffer: Buffer) => {
  const sample = buffer.subarray(0, 8192);
  if (sample.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(sample, { stream: sample.length < buffer.length });
    return true;
  } catch {
    return false;
  }
};

// Extension decides the type; magic bytes confirm the content matches it.
const FILE_KINDS: Record<string, { mimeType: string; check: (buffer: Buffer) => boolean }> = {
  ".pdf": {
    mimeType: "application/pdf",
    check: (buffer) => buffer.subarray(0, 1024).includes("%PDF-"),
  },
  ".docx": {
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    check: (buffer) => buffer.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])),
  },
  ".md": { mimeType: "text/markdown", check: looksLikeText },
  ".markdown": { mimeType: "text/markdown", check: looksLikeText },
  ".txt": { mimeType: "text/plain", check: looksLikeText },
};

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  }

  const [rows, departmentRows, graph] = await Promise.all([
    db
      .select({
        id: sources.id,
        title: sources.title,
        status: sources.status,
        mimeType: sources.mimeType,
        version: sources.version,
        pageCount: sources.pageCount,
        chunkCount: sources.chunkCount,
        errorMessage: sources.errorMessage,
        createdAt: sources.createdAt,
        departmentId: sources.departmentId,
        departmentName: departments.name,
        uploaderId: users.id,
        uploaderName: users.name,
      })
      .from(sources)
      .leftJoin(departments, eq(departments.id, sources.departmentId))
      .leftJoin(users, eq(users.id, sources.uploadedBy))
      .where(
        session.user.role === "admin"
          ? undefined
          : or(
              eq(sources.uploadedBy, session.user.id),
              ...(session.user.departmentId
                ? [
                    eq(sources.departmentId, session.user.departmentId),
                    exists(
                      db
                        .select({ one: sql`1` })
                        .from(sourcePermissions)
                        .where(
                          and(
                            eq(sourcePermissions.sourceId, sources.id),
                            eq(
                              sourcePermissions.departmentId,
                              session.user.departmentId,
                            ),
                          ),
                        ),
                    ),
                  ]
                : []),
            ),
      )
      .orderBy(desc(sources.createdAt)),
    // The departments this user may upload into (see POST).
    db
      .select({ id: departments.id, name: departments.name })
      .from(departments)
      .where(
        session.user.role === "admin"
          ? undefined
          : inArray(departments.id, session.user.departmentId ? [session.user.departmentId] : []),
      ),
    graphStates(),
  ]);

  return NextResponse.json({
    sources: rows.map((row) => ({ ...row, graphState: graph.get(row.id) ?? null })),
    departments: departmentRows,
    user: {
      id: session.user.id,
      role: session.user.role,
      name: session.user.name ?? "",
      departmentId: session.user.departmentId,
    },
  });
}

export async function POST(request: Request) {
  const started = performance.now();
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  }
  if (session.user.role === "guest") {
    return NextResponse.json(
      { error: "Tài khoản khách không được tải tài liệu." },
      { status: 403 },
    );
  }

  const form = await request.formData();
  const file = form.get("file");
  const departmentId = String(form.get("departmentId") ?? "").trim() || session.user.departmentId;
  const extraDepartments = String(form.get("extraDepartmentIds") ?? "")
    .split(",")
    .map((s) => s.trim());

  if (!(file instanceof File)) {
    return NextResponse.json({ error: "Bạn chưa chọn tệp." }, { status: 400 });
  }

  // The departments that will read the document. Checked before the file is stored.
  const departmentIds = [...new Set([departmentId, ...extraDepartments].filter((id): id is string => Boolean(id)))];
  if (session.user.role !== "admin" && departmentIds.some((id) => id !== session.user.departmentId)) {
    return NextResponse.json(
      { error: "Bạn chỉ có thể tải tài liệu lên cho phòng ban của mình." },
      { status: 403 },
    );
  }
  const known = await db
    .select({ id: departments.id })
    .from(departments)
    .where(inArray(sql`${departments.id}::text`, departmentIds));
  if (known.length < departmentIds.length) {
    return NextResponse.json({ error: "Phòng ban không tồn tại." }, { status: 400 });
  }

  const maxBytes = env().MAX_UPLOAD_MB * 1024 * 1024;
  if (file.size === 0) {
    return NextResponse.json({ error: "Tệp rỗng." }, { status: 400 });
  }
  if (file.size > maxBytes) {
    return NextResponse.json(
      { error: `Tệp vượt quá giới hạn ${env().MAX_UPLOAD_MB} MB.` },
      { status: 413 },
    );
  }

  const ext = path.extname(file.name).toLowerCase();
  const kind = FILE_KINDS[ext];
  if (!kind) {
    return NextResponse.json(
      { error: "Chỉ hỗ trợ PDF, DOCX, Markdown (.md) và văn bản (.txt)." },
      { status: 400 },
    );
  }

  const buffer = Buffer.from(await file.arrayBuffer());
  if (!kind.check(buffer)) {
    return NextResponse.json(
      { error: `Nội dung tệp không đúng định dạng ${ext.slice(1).toUpperCase()}.` },
      { status: 400 },
    );
  }

  // Same bytes already uploaded? Point the user at it instead of processing twice.
  const contentHash = createHash("sha256").update(buffer).digest("hex");
  const [existing] = await db
    .select({ id: sources.id, title: sources.title })
    .from(sources)
    .where(eq(sources.contentHash, contentHash))
    .limit(1);
  if (existing) {
    const visible = await canAccessSource(session.user, existing.id);
    return NextResponse.json(
      {
        error: visible
          ? `Tài liệu này đã có trong hệ thống: "${existing.title}".`
          : "Một tài liệu có nội dung giống hệt đã tồn tại trong hệ thống.",
        ...(visible ? { existingId: existing.id } : {}),
      },
      { status: 409 },
    );
  }

  const uploadDir = env().UPLOAD_DIR;
  await mkdir(uploadDir, { recursive: true });
  const storedName = `${crypto.randomUUID()}-${file.name.replace(/[^\w.\-]+/g, "_")}`;
  const filePath = path.join(uploadDir, storedName);
  await writeFile(filePath, buffer);

  const [source] = await db
    .insert(sources)
    .values({
      title: file.name.replace(/\.[^.]+$/, ""),
      fileUrl: path.resolve(filePath),
      mimeType: kind.mimeType,
      contentHash,
      uploadedBy: session.user.id,
      departmentId,
      status: "queued",
    })
    .returning();

  if (departmentIds.length) {
    await db.insert(sourcePermissions).values(
      departmentIds.map((deptId) => ({
        sourceId: source.id,
        departmentId: deptId,
      })),
    );
  }

  await enqueueDocumentJob(source.id);

  return NextResponse.json(
    {
      id: source.id,
      status: source.status,
      elapsedMs: Math.round(performance.now() - started),
    },
    { status: 202 },
  );
}
