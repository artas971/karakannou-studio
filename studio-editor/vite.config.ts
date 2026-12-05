import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';

function resolvePythonExe(): string {
  const preferred = 'C:\\Users\\artas\\AppData\\Local\\Programs\\Python\\Python310\\python.exe';
  return fs.existsSync(preferred) ? preferred : 'python';
}

function ffmpegExportPlugin(): Plugin {
  return {
    name: 'ffmpeg-export-plugin',
    configureServer(server) {
      server.middlewares.use('/api/export-mp4', (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'Method not allowed' }));
          return;
        }

        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('error', (err) => {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: err.message }));
        });

        req.on('end', () => {
          const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaflow-'));
          const inputPath = path.join(tempDir, 'input.webm');
          const outputPath = path.join(tempDir, 'output.mp4');

          const cleanup = () => {
            try {
              fs.rmSync(tempDir, { recursive: true, force: true });
            } catch {
              // ignore cleanup errors
            }
          };

          try {
            const rawBuffer = Buffer.concat(chunks);
            if (rawBuffer.length === 0) {
              cleanup();
              res.statusCode = 400;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: 'Empty video payload' }));
              return;
            }

            fs.writeFileSync(inputPath, rawBuffer);

            const ffmpeg = spawn('ffmpeg', [
              '-y',
              '-i',
              inputPath,
              '-c:v',
              'libx264',
              '-preset',
              'veryfast',
              '-pix_fmt',
              'yuv420p',
              '-r',
              '60',
              '-c:a',
              'aac',
              '-b:a',
              '192k',
              '-movflags',
              '+faststart',
              outputPath,
            ]);

            let stderr = '';
            ffmpeg.stderr.on('data', (data: Buffer) => {
              stderr += data.toString();
            });

            ffmpeg.on('error', (err) => {
              cleanup();
              res.statusCode = 500;
              res.setHeader('Content-Type', 'application/json');
              res.end(JSON.stringify({ error: `FFmpeg launch failed: ${err.message}` }));
            });

            ffmpeg.on('close', (code) => {
              if (code !== 0 || !fs.existsSync(outputPath)) {
                cleanup();
                res.statusCode = 500;
                res.setHeader('Content-Type', 'application/json');
                res.end(
                  JSON.stringify({
                    error: `FFmpeg exited with code ${code}`,
                    details: stderr.slice(-500),
                  }),
                );
                return;
              }

              try {
                const mp4Buffer = fs.readFileSync(outputPath);
                res.statusCode = 200;
                res.setHeader('Content-Type', 'video/mp4');
                res.setHeader('Content-Length', String(mp4Buffer.length));
                res.end(mp4Buffer);
              } finally {
                cleanup();
              }
            });
          } catch (err) {
            cleanup();
            res.statusCode = 500;
            res.setHeader('Content-Type', 'application/json');
            res.end(
              JSON.stringify({
                error: err instanceof Error ? err.message : 'Unknown export error',
              }),
            );
          }
        });
      });
    },
  };
}

function aiKaraokePlugin(): Plugin {
  const artifactStore = new Map<
    string,
    { filePath: string; tempDir: string; timer: NodeJS.Timeout }
  >();

  return {
    name: 'ai-karaoke-plugin',
    configureServer(server) {
      server.middlewares.use('/api/ai-status', (_req: IncomingMessage, res: ServerResponse) => {
        const workerPath = path.resolve(process.cwd(), 'scripts', 'ai_karaoke_worker.py');
        const exists = fs.existsSync(workerPath);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json');
        res.end(
          JSON.stringify({
            available: exists,
            engines: ['demucs', 'dsp-fast'],
            models: ['tiny', 'base', 'small', 'medium', 'large-v3'],
          }),
        );
      });

      server.middlewares.use('/api/ai-artifact', (req: IncomingMessage, res: ServerResponse) => {
        const parsedUrl = new URL(req.url || '', 'http://localhost');
        const token = parsedUrl.searchParams.get('token') || '';
        const entry = artifactStore.get(token);

        if (!entry || !fs.existsSync(entry.filePath)) {
          res.statusCode = 404;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'Artifact not found or expired' }));
          return;
        }

        clearTimeout(entry.timer);
        artifactStore.delete(token);

        const stat = fs.statSync(entry.filePath);
        res.statusCode = 200;
        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Content-Length', String(stat.size));

        const stream = fs.createReadStream(entry.filePath);
        stream.pipe(res);
        res.on('finish', () => {
          try {
            fs.unlinkSync(entry.filePath);
            const remaining = fs.readdirSync(path.dirname(entry.filePath));
            if (!remaining.some((f) => f === 'instrumental.mp3' || f === 'vocals.mp3')) {
              fs.rmSync(entry.tempDir, { recursive: true, force: true });
            }
          } catch {
            // ignore cleanup errors
          }
        });
      });

      server.middlewares.use('/api/ai-process', (req: IncomingMessage, res: ServerResponse) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify({ error: 'Method not allowed' }));
          return;
        }

        let cfg = {
          mode: 'full',
          sepEngine: 'demucs',
          whisperModel: 'small',
          language: 'auto',
          referenceLyrics: '',
          ext: 'mp3',
        };

        try {
          const rawHeader = req.headers['x-ai-config'];
          if (typeof rawHeader === 'string' && rawHeader.length > 0) {
            const decoded = Buffer.from(rawHeader, 'base64').toString('utf-8');
            cfg = { ...cfg, ...JSON.parse(decoded) };
          }
        } catch {
          // keep default config
        }

        const safeExt = cfg.ext.replace(/[^a-z0-9]/gi, '') || 'mp3';
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'karaflow-ai-'));
        const inputPath = path.join(tempDir, `input.${safeExt}`);
        const outDir = path.join(tempDir, 'out');
        fs.mkdirSync(outDir, { recursive: true });

        const writeStream = fs.createWriteStream(inputPath);
        req.pipe(writeStream);

        req.on('error', (err) => {
          writeStream.destroy();
          try {
            fs.rmSync(tempDir, { recursive: true, force: true });
          } catch {
            // ignore
          }
          if (!res.writableEnded) {
            res.statusCode = 500;
            res.end(JSON.stringify({ type: 'error', message: err.message }));
          }
        });

        writeStream.on('finish', () => {
          const workerPath = path.resolve(process.cwd(), 'scripts', 'ai_karaoke_worker.py');
          const lyricsPath = path.join(tempDir, 'lyrics.txt');
          const args = [
            workerPath,
            '--input',
            inputPath,
            '--out-dir',
            outDir,
            '--mode',
            cfg.mode,
            '--sep-engine',
            cfg.sepEngine,
            '--whisper-model',
            cfg.whisperModel,
            '--language',
            cfg.language,
          ];

          if (cfg.referenceLyrics && cfg.referenceLyrics.trim().length > 0) {
            fs.writeFileSync(lyricsPath, cfg.referenceLyrics, 'utf-8');
            args.push('--lyrics-file', lyricsPath);
          }

          res.statusCode = 200;
          res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache');

          const py = spawn(resolvePythonExe(), args, {
            env: {
              ...process.env,
              KMP_DUPLICATE_LIB_OK: 'TRUE',
              PYTHONIOENCODING: 'utf-8',
              PYTHONUTF8: '1',
            },
          });

          let stdoutBuf = '';
          let stderrBuf = '';
          let sentTerminalEvent = false;

          const registerArtifact = (filePath: string): string | undefined => {
            if (!fs.existsSync(filePath)) return undefined;
            const token = crypto.randomUUID();
            const timer = setTimeout(() => {
              artifactStore.delete(token);
              try {
                fs.rmSync(tempDir, { recursive: true, force: true });
              } catch {
                // ignore
              }
            }, 10 * 60 * 1000);
            artifactStore.set(token, { filePath, tempDir, timer });
            return token;
          };

          const handleLine = (line: string) => {
            const trimmed = line.trim();
            if (!trimmed) return;
            try {
              const parsed = JSON.parse(trimmed) as Record<string, unknown>;
              if (parsed.type === 'result') {
                sentTerminalEvent = true;
                const instToken = registerArtifact(path.join(outDir, 'instrumental.mp3'));
                const vocToken = registerArtifact(path.join(outDir, 'vocals.mp3'));
                if (instToken) parsed.instrumentalToken = instToken;
                if (vocToken) parsed.vocalsToken = vocToken;
                res.write(`${JSON.stringify(parsed)}\n`);
              } else {
                if (parsed.type === 'error') sentTerminalEvent = true;
                res.write(`${JSON.stringify(parsed)}\n`);
              }
            } catch {
              // ignore non-JSON debug output
            }
          };

          py.stdout.on('data', (chunk: Buffer) => {
            stdoutBuf += chunk.toString('utf-8');
            let idx = stdoutBuf.indexOf('\n');
            while (idx !== -1) {
              handleLine(stdoutBuf.slice(0, idx));
              stdoutBuf = stdoutBuf.slice(idx + 1);
              idx = stdoutBuf.indexOf('\n');
            }
          });

          py.stderr.on('data', (chunk: Buffer) => {
            stderrBuf += chunk.toString('utf-8');
          });

          py.on('error', (err) => {
            if (!res.writableEnded) {
              res.write(
                `${JSON.stringify({ type: 'error', message: `Python launch failed: ${err.message}` })}\n`,
              );
              res.end();
            }
            try {
              fs.rmSync(tempDir, { recursive: true, force: true });
            } catch {
              // ignore
            }
          });

          py.on('close', (code) => {
            if (stdoutBuf.trim()) handleLine(stdoutBuf);

            if (!sentTerminalEvent && !res.writableEnded) {
              res.write(
                `${JSON.stringify({
                  type: 'error',
                  message: stderrBuf.trim().slice(-400) || `Worker exited with code ${code}`,
                })}\n`,
              );
            }

            if (!res.writableEnded) res.end();

            // Clean up source files immediately; keep outDir only if artifacts were registered
            try {
              fs.rmSync(inputPath, { force: true });
              if (fs.existsSync(lyricsPath)) fs.rmSync(lyricsPath, { force: true });
              const hasRegistered = Array.from(artifactStore.values()).some(
                (v) => v.tempDir === tempDir,
              );
              if (!hasRegistered) {
                fs.rmSync(tempDir, { recursive: true, force: true });
              }
            } catch {
              // ignore
            }
          });

          res.on('close', () => {
            if (!res.writableEnded) {
              py.kill();
            }
          });
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), ffmpegExportPlugin(), aiKaraokePlugin()],
  build: {
    cssCodeSplit: false,
    rollupOptions: {
      output: {
        entryFileNames: 'studio-app.js',
        chunkFileNames: 'studio-[name].js',
        assetFileNames: (assetInfo) =>
          assetInfo.name && assetInfo.name.endsWith('.css')
            ? 'studio-app.css'
            : 'assets/[name][extname]',
      },
    },
  },
});
