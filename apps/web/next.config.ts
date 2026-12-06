import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const apiUrl = process.env.API_URL ?? "http://localhost:8000";

// Dev-ресурсы Next (HMR, служебные запросы) разрешены только для localhost;
// при открытии сайта по IP/имени хоста в сети добавь его сюда через запятую.
const allowedDevOrigins = (process.env.WEB_ALLOWED_DEV_ORIGINS ?? "")
  .split(",")
  .map((origin) => origin.trim())
  .filter(Boolean);

const nextConfig: NextConfig = {
  agentRules: false,
  allowedDevOrigins,
  // Для Docker-образа (apps/web/Dockerfile): автономный сервер без node_modules
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  async rewrites() {
    return [{ source: "/api/v1/:path*", destination: `${apiUrl}/api/v1/:path*` }];
  },
};

const withNextIntl = createNextIntlPlugin();

export default withNextIntl(nextConfig);
