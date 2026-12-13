#!/usr/bin/env node
import * as esbuild from 'esbuild';
import * as fs from 'fs';
import * as path from 'path';
import { frontendSourceVersion } from './src/frontend-version';
import { execFileSync } from 'child_process';

const watch = process.argv.includes('--watch');
let watchContext: esbuild.BuildContext | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let retryCount = 0;
const retryDelays = [300, 900, 2_000];

function retryWatchBuild(): void {
  if (!watch || !watchContext || retryTimer || retryCount >= retryDelays.length) return;
  const delay = retryDelays[retryCount++];
  retryTimer = setTimeout(() => {
    retryTimer = undefined;
    void watchContext?.rebuild().catch((error) => console.error('前端构建重试失败', error));
  }, delay);
}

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
      if (result.errors.length > 0) {
        retryWatchBuild();
        return;
      }
      retryCount = 0;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = undefined;
      try {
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
      } catch (error) {
        if (!watch) throw error;
        console.error('前端构建后处理失败，将自动重试', error);
        retryWatchBuild();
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
      watchContext = ctx;
      // 多文件连续保存时稍作合并，并在短暂的中间态编译失败后自动再试几次。
      await ctx.watch({ delay: 350 });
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
