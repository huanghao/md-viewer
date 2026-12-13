#!/usr/bin/env node
import * as esbuild from 'esbuild';
import * as fs from 'fs';
import * as path from 'path';
import { frontendSourceVersion } from './src/frontend-version';
import { execFileSync } from 'child_process';

const watch = process.argv.includes('--watch');

// Tailwind 只生成 React 组件用到的工具类（见 src/client/tailwind.css），
// 追加到 esbuild 产出的 client.css 之后，页面仍只引一个样式文件。
const tailwindPlugin: esbuild.Plugin = {
  name: 'tailwind-append',
  setup(build) {
    let version: string | null;
    build.onStart(() => { version = frontendSourceVersion(); });
    build.onLoad({ filter: /[/\\]src[/\\]client[/\\]main\.ts$/ }, (args) => ({
      contents: fs.readFileSync(args.path, 'utf8'),
      loader: 'ts',
      watchFiles: ['public/index.html', 'src/client/annotation-marks.css'].map((file) => path.resolve(file)),
    }));
    build.onEnd((result) => {
      if (result.errors.length > 0) return;
      const tmp = path.join('dist', 'tailwind.tmp.css');
      execFileSync(
        path.join('node_modules', '.bin', 'tailwindcss'),
        ['-i', 'src/client/tailwind.css', '-o', tmp, ...(watch ? [] : ['--minify'])],
        { stdio: ['ignore', 'ignore', 'inherit'] }
      );
      fs.appendFileSync(path.join('dist', 'client.css'), '\n' + fs.readFileSync(tmp, 'utf8'));
      fs.rmSync(tmp);
      fs.copyFileSync('src/client/annotation-marks.css', 'dist/annotation-marks.css');
      if (version) {
        const file = path.join('dist', 'client.js');
        const bundle = fs.readFileSync(file, 'utf8');
        const temp = file + '.versioned';
        fs.writeFileSync(temp, `"use strict";globalThis.__mdvFrontendVersion="${version}";\n${bundle}`);
        fs.renameSync(temp, file);
      }
    });
  },
};

const buildOptions: esbuild.BuildOptions = {
  entryPoints: { client: 'src/client/main.ts' },
  bundle: true,
  outdir: 'dist',
  platform: 'browser',
  target: 'es2020',
  format: 'iife',
  sourcemap: true,
  minify: !watch,
  jsx: 'automatic',
  plugins: [tailwindPlugin],
};

async function build() {
  try {
    // 确保 dist 目录存在
    if (!fs.existsSync('dist')) {
      fs.mkdirSync('dist', { recursive: true });
    }

    if (watch) {
      const ctx = await esbuild.context(buildOptions);
      await ctx.watch();
      console.log('👀 Watching for changes...');
    } else {
      await esbuild.build(buildOptions);
      console.log('✅ Build completed!');
    }
  } catch (error) {
    console.error('❌ Build failed:', error);
    process.exit(1);
  }
}

build();
