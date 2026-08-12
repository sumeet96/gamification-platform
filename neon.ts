import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  preview: {
    buckets: {
      lectures: {
        access: "private",
      },
    },
    functions: {
      contentprocessor: {
        name: "PDF Content Processor AI",
        source: "neon-functions/content-processor.ts",
        env: {
          SESSION_SECRET: process.env.SESSION_SECRET!,
          GEMINI_API_KEY: process.env.GEMINI_API_KEY!,
        },
      },
    },
  },
});
