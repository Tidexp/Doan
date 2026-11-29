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
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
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
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json()) as {
    question?: string;
    conversationId?: string;
    contextSourceIds?: string[];
    stream?: boolean;
  };
  if (
    body.conversationId !== undefined &&
    !z.string().uuid().safeParse(body.conversationId).success
  ) {
    return NextResponse.json(
      { error: "Invalid conversation ID" },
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
      { error: "Invalid context file IDs" },
      { status: 400 },
    );
  }
  const question = body.question?.trim();
  if (question && question.length > 4000) {
    return NextResponse.json({ error: "Câu hỏi quá dài (tối đa 4000 ký tự)." }, { status: 400 });
  }
  if (!question) {
    return NextResponse.json({ error: "Missing question" }, { status: 400 });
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
        { error: "Conversation not found" },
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
        { error: "Context file not found or unavailable" },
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
        { error: "Context file not found or unavailable" },
        { status: 404 },
      );
    }
    allowedSourceIds = selectedSourceIds;
  }
  // Short history for follow-up rewriting and answer context.
  const history: HistoryTurn[] = body.conversationId
    ? (
        await db
          .select({ role: messages.role, content: messages.content })
          .from(messages)
          .where(eq(messages.conversationId, body.conversationId))
          .orderBy(desc(messages.createdAt))
          .limit(HISTORY_MESSAGES)
      )
        .reverse()
        .flatMap((row) =>
          row.role === "user" || row.role === "assistant"
            ? [{ role: row.role, content: row.content } as HistoryTurn]
            : [],
        )
    : [];

  const ensureConversation = async () => {
    if (body.conversationId) return body.conversationId;
    const [created] = await db
      .insert(conversations)
      .values({ userId: session.user.id, title: question.slice(0, 80) })
      .returning({ id: conversations.id });
    return created.id;
  };

  const saveTurn = async (
    conversationId: string,
    answer: string,
    citations: Citation[],
    trace: RetrievalTrace,
  ) => {
    // Explicit timestamps keep user → assistant order stable (same-statement
    // defaultNow() would give both rows the identical createdAt).
    const now = Date.now();
    const [, assistant] = await db
      .insert(messages)
      .values([
        { conversationId, role: "user", content: question, createdAt: new Date(now) },
        {
          conversationId,
          role: "assistant",
          content: answer,
          citations,
          retrieval: trace,
          createdAt: new Date(now + 1),
        },
      ])
      .returning({ id: messages.id });
    return assistant.id;
  };

  if (!body.stream) {
    let result;
    try {
      result = await runRag({ question, history, allowedSourceIds });
    } catch (error) {
      if (error instanceof AnswerGenerationUnavailableError) return overloaded();
      throw error;
    }
    const conversationId = await ensureConversation();
    const messageId = await saveTurn(conversationId, result.answer, result.citations, result.trace);
    return NextResponse.json({
      conversationId,
      messageId,
      answer: result.answer,
      citations: result.citations,
      route: result.route,
    });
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

      let answer = "";
      try {
        const context = await retrieveContext({ question, history, allowedSourceIds });
        const conversationId = await ensureConversation();
        send({ type: "meta", conversationId, route: context.route, searchQuery: context.searchQuery });

        if (hasGemini()) {
          for await (const delta of streamAnswer(question, context.chunks, history, abort.signal, context.graphContext)) {
            answer += delta;
            send({ type: "delta", text: delta });
          }
        } else {
          answer = offlineAnswer(context.chunks).answer;
          send({ type: "delta", text: answer });
        }

        const stopped = abort.signal.aborted;
        if (stopped) answer = `${answer.trimEnd()}

_(Đã dừng)_`;
        const citations = buildCitations(answer, context.chunks);
        const messageId = answer.trim()
          ? await saveTurn(conversationId, answer, citations, context.trace)
          : undefined;
        send({ type: "done", conversationId, messageId, answer, citations, route: context.route, stopped });
      } catch (error) {
        if (!abort.signal.aborted) {
          console.error("Chat stream failed:", error);
          send({
            type: "error",
            error:
              error instanceof AnswerGenerationUnavailableError
                ? "Dịch vụ trả lời đang quá tải. Vui lòng thử lại sau."
                : "Đã xảy ra lỗi khi tạo câu trả lời.",
          });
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

function overloaded() {
  return NextResponse.json(
    { error: "Dịch vụ trả lời đang quá tải. Vui lòng thử lại sau." },
    { status: 503, headers: { "Retry-After": "2" } },
  );
}
