#!/usr/bin/env node
/**
 * Post-build step (run by `npm run build`): scan dist/ and inject the exact list of
 * emitted app files into dist/sw.js so the first service-worker install precaches
 * the whole game (including lazy chunks like WorldViewport3D-*.js) for offline play.
 *
 * Usage: node scripts/generate-sw-manifest.mjs [distDir]
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const PRECACHE_EXT = /\.(?:js|mjs|css|html|webmanifest|json|svg|png|ico|webp|woff2?)$/i;
const MANIFEST_MARKER = '/*__PRECACHE_MANIFEST__*/ []';
const BUILD_ID_MARKER = "/*__BUILD_ID__*/ ''";

function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    if (name.startsWith('.')) continue; // .git from deploy-pages, .DS_Store …
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else out.push(full);
  }
  return out;
}

/** Relative (./-prefixed, POSIX) URLs of every file the SW should precache. */
export function collectAssets(distDir) {
  return walk(distDir)
    .map((f) => relative(distDir, f).split(sep).join('/'))
    .filter((f) => f !== 'sw.js' && PRECACHE_EXT.test(f) && !f.endsWith('.map'))
    .sort()
    .map((f) => `./${f}`);
}

/** Inject the asset list + a content-hash build id into dist/sw.js. Returns the asset list. */
export function generateSwManifest(distDir) {
  const swPath = join(distDir, 'sw.js');
  const sw = readFileSync(swPath, 'utf8');
  if (!sw.includes(MANIFEST_MARKER) || !sw.includes(BUILD_ID_MARKER)) {
    throw new Error(`${swPath} is missing the precache markers (already processed, or public/sw.js changed?)`);
  }
  const assets = collectAssets(distDir);
  const hash = createHash('sha256');
  for (const a of assets) hash.update(a).update(readFileSync(join(distDir, a.slice(2))));
  const buildId = hash.digest('hex').slice(0, 10);
  const out = sw
    .replace(MANIFEST_MARKER, JSON.stringify(assets, null, 2))
    .replace(BUILD_ID_MARKER, JSON.stringify('-' + buildId));
  writeFileSync(swPath, out);
  return { assets, buildId };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dist = resolve(process.argv[2] ?? 'dist');
  const { assets, buildId } = generateSwManifest(dist);
  console.log(`[sw] precache manifest: ${assets.length} files, build ${buildId}`);
}
