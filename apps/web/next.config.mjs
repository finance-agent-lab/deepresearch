import path from 'node:path';
import pkg from './package.json' with { type: 'json' };

const root = path.resolve(import.meta.dirname, '../..');

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  // Keep the mobile attachment control and desktop settings accessible.
  devIndicators: false,
  outputFileTracingRoot: root,
  transpilePackages: ['@vane/pdf'],
  images: {
    remotePatterns: [
      {
        hostname: 's2.googleusercontent.com',
      },
    ],
  },
  serverExternalPackages: [
    'pdfjs-dist',
    'undici',
    'playwright',
    'officeparser',
    'file-type',
  ],
  outputFileTracingIncludes: {
    '/api/**': [
      './node_modules/pdfjs-dist/package.json',
      './node_modules/pdfjs-dist/legacy/build/pdf.mjs',
      './node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
      './node_modules/pdfjs-dist/cmaps/**',
      './node_modules/pdfjs-dist/wasm/**',
      './node_modules/pdfjs-dist/standard_fonts/**',
    ],
  },
  env: {
    NEXT_PUBLIC_VERSION: pkg.version,
  },
  turbopack: {
    root,
  },
};

export default nextConfig;
