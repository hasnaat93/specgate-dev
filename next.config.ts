import type { NextConfig } from 'next';

// Static export: the gate runs in the visitor's browser, there is no server and no API route.
// The build reads only app/, components/, lib/, shared/, plugin/gate/ and public/data/ (see .vercelignore).
const config: NextConfig = {
  output: 'export',
  trailingSlash: true,
  images: { unoptimized: true },
  reactStrictMode: true,
};

export default config;
