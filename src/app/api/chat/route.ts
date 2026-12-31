import { NextResponse } from "next/server";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { auth } from "@/auth";
import { listAccessibleSourceIds } from "@/lib/auth/permissions";
import { db } from "@/lib/db";
import { conversations, messages, sources } from "@/lib/db/schema";
import { hasGemini } from "@/lib/env";
import type { RetrievalTrace } from "@/lib/db/schema";
import { offlineAnswer, retrieveContext, runRag } from "@/lib/langgraph/router";
import { normalizeCitations } from "@/lib/rag/citation-marks";
import {
  AnswerGenerationUnavailableError,
  buildCitations,
  streamAnswer,
  type Citation,
  type HistoryTurn,
} from "@/lib/rag/generate";
import { SEARCHABLE_STATUSES } from "@/lib/rag/retrieve";

const HISTORY_MESSAGES = 6;

export async function GET() {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  }
  const rows = await db
    .select()
    .from(conversations)
    .where(eq(conversations.userId, session.user.id))
    .orderBy(desc(conversations.isPinned), desc(conversations.createdAt));
  return NextResponse.json({ conversations: rows });
}

export async function POST(request: Request) {
  const session = await auth();
  if (!session?.user?.id) {
    return NextResponse.json({ error: "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại." }, { status: 401 });
  }

  const body = (await request.json().catch(() => null)) as {
    question?: unknown;
    conversationId?: string;
    contextSourceIds?: string[];
    stream?: boolean;
  } | null;
  if (!body) {
    return NextResponse.json({ error: "Yêu cầu không hợp lệ." }, { status: 400 });
  }
  if (
    body.conversationId !== undefined &&
    !z.string().uuid().safeParse(body.conversationId).success
  ) {
    return NextResponse.json(
      { error: "Không tìm thấy cuộc trò chuyện này." },
      { status: 400 },
    );
  }
  const contextSourceIdsResult = z
    .array(z.string().uuid())
    .optional()
    .refine((ids) => ids === undefined || new Set(ids).size === ids.length)
    .safeParse(body.contextSourceIds);
  if (!contextSourceIdsResult.success) {
    return NextResponse.json(
      { error: "Văn bản đã chọn không hợp lệ." },
      { status: 400 },
    );
  }
  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (question && question.length > 4000) {
    return NextResponse.json({ error: "Câu hỏi quá dài (tối đa 4000 ký tự)." }, { status: 400 });
  }
  if (!question) {
    return NextResponse.json({ error: "Bạn chưa nhập câu hỏi." }, { status: 400 });
  }

  if (body.conversationId) {
    const [conversation] = await db
      .select({ id: conversations.id })
      .from(conversations)
      .where(
        and(
          eq(conversations.id, body.conversationId),
          eq(conversations.userId, session.user.id),
        ),
      )
      .limit(1);
    if (!conversation) {
      return NextResponse.json(
        { error: "Không tìm thấy cuộc trò chuyện này." },
        { status: 404 },
      );
    }
  }

  const accessibleSourceIds = await listAccessibleSourceIds(session.user);
  let allowedSourceIds = accessibleSourceIds;
  const selectedSourceIds = contextSourceIdsResult.data;
  if (selectedSourceIds?.length) {
    if (selectedSourceIds.some((id) => !accessibleSourceIds.includes(id))) {
      return NextResponse.json(
        { error: "Văn bản đã chọn không còn, hoặc bạn không có quyền xem." },
        { status: 404 },
      );
    }
    const contextSources = await db
      .select({ id: sources.id })
      .from(sources)
      .where(
        and(
          inArray(sources.status, [...SEARCHABLE_STATUSES]),
          inArray(sources.id, selectedSourceIds),
        ),
      );
    if (contextSources.length !== selectedSourceIds.length) {
      return NextResponse.json(
        { error: "Văn bản đã chọn không còn, hoặc bạn không có quyền xem." },
        { status: 404 },
      );
    }
    allowedSourceIds = selectedSourceIds;
  }
  const recent = body.conversationId
    ? await db
        .select({ role: messages.role, content: messages.content })
        .from(messages)
        .where(eq(messages.conversationId, body.conversationId))
        .orderBy(desc(messages.createdAt))
        .limit(HISTORY_MESSAGES + 1)
    : [];
  // Asked before and never answered (the model was busy, the page was closed): this
  // is the retry, so the question is already stored and not part of its own history.
  const isRetry = recent[0]?.role === "user" && recent[0].content === question;
  // Short history for follow-up rewriting and answer context.
  const history: HistoryTurn[] = recent
    .slice(isRetry ? 1 : 0)
    .slice(0, HISTORY_MESSAGES)
    .reverse()
    .flatMap((row) =>
      row.role === "user" || row.role === "assistant"
        ? [{ role: row.role, content: row.content } as HistoryTurn]
        : [],
    );

  /** Stored before the answer is attempted, so a failure does not lose the question. */
  const saveQuestion = async () => {
    let conversationId = body.conversationId;
    if (!conversationId) {
      const [created] = await db
        .insert(conversations)
        .values({ userId: session.user.id, title: question.slice(0, 80) })
        .returning({ id: conversations.id });
      conversationId = created.id;
    }
    if (!isRetry) await db.insert(messages).values({ conversationId, role: "user", content: question });
    return conversationId;
  };

  const saveAnswer = async (
    conversationId: string,
    answer: string,
    citations: Citation[],
    trace: RetrievalTrace,
  ) => {
    const [row] = await db
      .insert(messages)
      .values({ conversationId, role: "assistant", content: answer, citations, retrieval: trace })
      .returning({ id: messages.id });
    return row.id;
  };

  if (!body.stream) {
    const conversationId = await saveQuestion();
    try {
      const result = await runRag({ question, history, allowedSourceIds });
      const messageId = await saveAnswer(conversationId, result.answer, result.citations, result.trace);
      return NextResponse.json({
        conversationId,
        messageId,
        answer: result.answer,
        citations: result.citations,
        route: result.route,
      });
    } catch (error) {
      const busy = error instanceof AnswerGenerationUnavailableError;
      if (!busy) console.error("Chat failed:", error);
      return NextResponse.json(
        { error: failureText(error), conversationId },
        busy ? { status: 503, headers: { "Retry-After": "2" } } : { status: 500 },
      );
    }
  }

  // Streaming: server-sent events over a POST response.
  const encoder = new TextEncoder();
  const abort = new AbortController();
  request.signal.addEventListener("abort", () => abort.abort());

  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (event: Record<string, unknown>) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}

`));
        } catch {
          // client went away
        }
      };

      try {
        const conversationId = await saveQuestion();
        // Sent before the search starts: whatever fails later, a retry stays in this conversation.
        send({ type: "meta", conversationId });
        const context = await retrieveContext({ question, history, allowedSourceIds });
        send({ type: "meta", conversationId, route: context.route, searchQuery: context.searchQuery });

        let answer = "";
        let interrupted = false;
        if (hasGemini()) {
          try {
            for await (const delta of streamAnswer(question, context.chunks, history, abort.signal, context.graphContext)) {
              answer += delta;
              send({ type: "delta", text: delta });
            }
          } catch (error) {
            // Broken off part-way: what was written is worth keeping, marked as incomplete.
            if (!answer.trim()) throw error;
            interrupted = true;
            if (!abort.signal.aborted) console.error("Answer was cut off:", error);
          }
        } else {
          answer = offlineAnswer(context.chunks).answer;
          send({ type: "delta", text: answer });
        }

        const stopped = abort.signal.aborted;
        if (!answer.trim()) {
          // Stopped before the first word: the question stays, unanswered.
          if (stopped) return;
          throw new Error("The model returned an empty answer");
        }
        answer = normalizeCitations(answer, context.chunks.length);
        if (stopped || interrupted) answer = `${answer.trimEnd()}

_(${stopped ? "Đã dừng" : "Câu trả lời bị gián đoạn"})_`;
        const citations = buildCitations(answer, context.chunks);
        const messageId = await saveAnswer(conversationId, answer, citations, context.trace);
        send({ type: "done", conversationId, messageId, answer, citations, route: context.route, stopped });
      } catch (error) {
        if (!abort.signal.aborted) {
          console.error("Chat stream failed:", error);
          send({ type: "error", error: failureText(error) });
        }
      } finally {
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
    cancel() {
      abort.abort();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}

function failureText(error: unknown) {
  return error instanceof AnswerGenerationUnavailableError
    ? "Dịch vụ trả lời đang quá tải. Vui lòng thử lại sau."
    : "Đã xảy ra lỗi khi tạo câu trả lời.";
}
