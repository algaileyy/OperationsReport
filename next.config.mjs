/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // @napi-rs/canvas ships a native .node binary (used by lib/emailBanner.ts to render the report
  // email's GIF) — webpack can't bundle that, so it must stay an external require() resolved at
  // runtime instead of being pulled into the server bundle.
  experimental: {
    serverComponentsExternalPackages: ["@napi-rs/canvas"],
  },
};

export default nextConfig;
