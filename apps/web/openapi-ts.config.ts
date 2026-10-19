import { defineConfig } from "@hey-api/openapi-ts";

export default defineConfig({
  input: "../api/openapi.json",
  output: { path: "src/api/generated" },
  plugins: [
    { name: "@hey-api/client-fetch", runtimeConfigPath: "@/lib/api-runtime" },
    "@hey-api/typescript",
    "@hey-api/sdk",
  ],
});
