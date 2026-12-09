import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Fake values for the Worker under test; FreeAgent itself is never contacted.
      miniflare: {
        bindings: {
          FREEAGENT_CLIENT_ID: "test-client-id",
          FREEAGENT_CLIENT_SECRET: "test-client-secret",
          FREEAGENT_ENV: "sandbox",
          PUBLIC_URL: "https://mcp.example",
          ALLOWED_FREEAGENT_EMAILS: "me@example.com",
        },
      },
    }),
  ],
  test: { globals: true, include: ["test/**/*.test.ts"] },
});
