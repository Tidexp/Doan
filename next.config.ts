import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Lets a second dev/build run alongside without sharing .next.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Native/CJS libs must stay outside the Next bundler (pdf parsers, graph/queue drivers).
  serverExternalPackages: [
    "pdf-parse",
    "mammoth",
    "neo4j-driver",
    "bullmq",
    "ioredis",
  ],
};

export default nextConfig;
