/** A static site: every page is written at build time and served as files (Cloudflare Pages). */
const config = {
  output: 'export',
  trailingSlash: true,
  images: { unoptimized: true },
  transpilePackages: ['@claudio/ui'],
  // Each language has its own root layout (route groups), so the 404 cannot borrow one:
  // app/global-not-found.tsx is a whole document of its own
  experimental: { globalNotFound: true },
  // The preview is opened from other machines of the LAN while `next dev` runs
  allowedDevOrigins: ['192.168.0.28', '192.168.0.*', '*.local'],
};

export default config;
