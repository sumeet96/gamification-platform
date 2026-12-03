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
          // Deliberately NOT SESSION_SECRET, which is what this used to be. That is
          // the key signing session cookies; passing it to the function meant the
          // app sent it over the network on every upload, so a single logged request
          // header would have allowed forging any student's or instructor's session.
          // The function's own credential rotates independently of student sessions.
          CONTENTPROCESSOR_TOKEN: process.env.CONTENTPROCESSOR_TOKEN!,
          GEMINI_API_KEY: process.env.GEMINI_API_KEY!,
          // Optional override; defaults to Google's rolling `gemini-flash-latest` alias so
          // all generation stages (MCQs, glossary/terms, crossword clues, Connections proposals)
          // automatically track the latest Flash release unless explicitly pinned. Deliberately
          // NOT DATABASE_URL or the AWS_* vars -- the platform injects those.
          GEMINI_MODEL: process.env.GEMINI_MODEL?.trim() || "gemini-flash-latest",
        },
      },
    },
  },
});
