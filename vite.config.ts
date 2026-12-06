import { defineConfig } from "vite";

export default defineConfig({
  server: { watch: { ignored: ["**/dev-data/**", "**/outputs/**"] }, proxy: { "/api": {target:process.env.CHAT_API_TARGET || "http://127.0.0.1:6180",...(process.env.CHAT_MEMORY_AUTH?{headers:{Authorization:`Bearer ${process.env.CHAT_MEMORY_AUTH}`}}:{})} } },
  preview: { proxy: { "/api": "http://127.0.0.1:6180" } },
});
