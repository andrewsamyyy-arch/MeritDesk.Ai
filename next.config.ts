import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained runtime output for the Docker image (see Dockerfile) —
  // bundles only the node_modules the server actually needs.
  output: "standalone",
};

export default nextConfig;
