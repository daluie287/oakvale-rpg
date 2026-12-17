#!/usr/bin/env node
/**
 * Publish dist/ to the `gh-pages` branch (no GitHub Actions needed).
 * Usage: npm run deploy:pages   (builds first)
 * Then enable Pages: repo Settings → Pages → Deploy from branch → gh-pages / (root).
 */
import { execSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';

const sh = (cmd, cwd) => execSync(cmd, { stdio: 'inherit', cwd });
const out = (cmd) => execSync(cmd, { encoding: 'utf8' }).trim();

const dist = join(process.cwd(), 'dist');
if (!existsSync(join(dist, 'index.html'))) {
  console.error('dist/ not found — run `npm run build` first.');
  process.exit(1);
}
const remote = out('git remote get-url origin');
const gitDir = join(dist, '.git');
if (existsSync(gitDir)) rmSync(gitDir, { recursive: true, force: true });
sh('git init -q -b gh-pages', dist);
sh('git add -A', dist);
sh('git -c user.name="Oakvale Deploy" -c user.email="deploy@localhost" commit -q -m "Deploy Oakvale RPG to GitHub Pages"', dist);
sh(`git push -f "${remote}" gh-pages`, dist);
rmSync(gitDir, { recursive: true, force: true });
console.log('Deployed to gh-pages.');
