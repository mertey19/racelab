import type { NextConfig } from "next";
const config: NextConfig = {
  output: "standalone",
  devIndicators: false,
  experimental: { cpus: 2 },
};
export default config;
