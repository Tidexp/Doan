import { Worker } from "bullmq";
import { env } from "@/lib/env";
import { DOCUMENT_QUEUE, getRedis } from "./queues";
import { processSource } from "@/lib/rag/pipeline";
import { markChunkIndexingFailed, reindexChunk } from "@/lib/rag/reindex-chunk";

export function startDocumentWorker() {
  console.log("Connecting to Redis...");

  const worker = new Worker(
    DOCUMENT_QUEUE,
    async (job) => {
      if (job.name === "graph-build") {
        const { recordedBuild } = await import("@/lib/graph/graphrag");
        await recordedBuild();
      } else if (job.name === "reindex-chunk") {
        const sourceId = String(job.data.sourceId);
        const chunkId = String(job.data.chunkId);
        console.log(`Reindexing edited chunk: ${chunkId}`);
        await reindexChunk(sourceId, chunkId);
      } else {
        const sourceId = String(job.data.sourceId);
        console.log(`Processing document: ${sourceId}`);
        console.time(`job:${sourceId}`);
        try {
          await processSource(sourceId);
        } finally {
          console.timeEnd(`job:${sourceId}`);
        }
      }
    },
    {
      connection: getRedis(),
      concurrency: env().WORKER_CONCURRENCY,
      // The free Redis plan counts commands. New jobs still wake the worker at once;
      // these only slow down the idle checks. The price: a job whose worker crashed
      // is picked up again after about five minutes instead of thirty seconds.
      drainDelay: 60,
      stalledInterval: 300_000,
    },
  );

  worker.on("ready", () => {
    console.log("✓ Worker connected to Redis");
    console.log("✓ Listening for jobs on queue:", DOCUMENT_QUEUE);
    console.log("✓ Ready to process documents!");
  });

  worker.on("failed", (job, err) => {
    console.error("✗ Document job failed:", job?.id, err.message);
    if (
      job?.name === "reindex-chunk" &&
      job.attemptsMade >= (job.opts.attempts ?? 1)
    ) {
      void markChunkIndexingFailed(
        String(job.data.sourceId),
        String(job.data.chunkId),
      ).catch((error: unknown) => {
        console.error("Could not mark chunk indexing as failed:", error);
      });
    }
  });

  worker.on("completed", (job) => {
    console.log("✓ Document job completed:", job.id);
  });

  worker.on("error", (err) => {
    console.error("✗ Worker error:", err.message);
  });

  return worker;
}
