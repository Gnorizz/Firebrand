import {spawn, type ChildProcessWithoutNullStreams} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {Chess} from 'chess.js';
import {describe, expect, it} from 'vitest';
import {parseUciLine} from '../../src/chess/arena/uci/uciProtocol';

const ROOT_DIR = path.resolve(__dirname, '../..');
const NODE_BUNDLE = path.join(ROOT_DIR, 'dist-standalone/firebrand-uci.mjs');
const LINUX_BINARY = path.join(ROOT_DIR, 'dist-standalone/firebrand-linux-x64');

interface UciProcessHandle {
  readonly child: ChildProcessWithoutNullStreams;
  readonly stdoutLines: string[];
  readonly stderrChunks: string[];
  send: (cmd: string) => void;
  waitForLine: (
    predicate: (line: string) => boolean,
    timeoutMs?: number,
    startIndex?: number,
  ) => Promise<string>;
  waitForExit: (timeoutMs?: number) => Promise<number | null>;
}

function launchUciProcess(command: string, args: readonly string[]): UciProcessHandle {
  const child = spawn(command, args, {
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const stdoutLines: string[] = [];
  const stderrChunks: string[] = [];
  const waiters: Array<{
    predicate: (line: string) => boolean;
    resolve: (line: string) => void;
    reject: (err: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }> = [];

  let stdoutRem = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => {
    stdoutRem += chunk;
    let idx = stdoutRem.indexOf('\n');
    while (idx !== -1) {
      const line = stdoutRem.slice(0, idx).replace(/\r$/, '');
      stdoutRem = stdoutRem.slice(idx + 1);
      stdoutLines.push(line);
      for (let i = waiters.length - 1; i >= 0; i -= 1) {
        if (waiters[i].predicate(line)) {
          const w = waiters[i];
          clearTimeout(w.timer);
          waiters.splice(i, 1);
          w.resolve(line);
        }
      }
      idx = stdoutRem.indexOf('\n');
    }
  });

  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk: string) => {
    stderrChunks.push(chunk);
  });

  const waitForLine = (
    predicate: (line: string) => boolean,
    timeoutMs = 10_000,
    startIndex = 0,
  ): Promise<string> => {
    for (let i = startIndex; i < stdoutLines.length; i += 1) {
      if (predicate(stdoutLines[i])) {
        return Promise.resolve(stdoutLines[i]);
      }
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const pos = waiters.findIndex((w) => w.resolve === resolve);
        if (pos !== -1) waiters.splice(pos, 1);
        reject(
          new Error(
            `Timed out waiting for UCI line after ${timeoutMs}ms.\nstdout:\n${stdoutLines.join('\n')}\nstderr:\n${stderrChunks.join('')}`,
          ),
        );
      }, timeoutMs);
      waiters.push({predicate, resolve, reject, timer});
    });
  };

  const waitForExit = (timeoutMs = 5_000): Promise<number | null> => {
    if (child.exitCode !== null) {
      return Promise.resolve(child.exitCode);
    }
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
        reject(new Error(`Process did not exit within ${timeoutMs}ms.`));
      }, timeoutMs);
      child.once('exit', (code) => {
        clearTimeout(timer);
        resolve(code);
      });
    });
  };

  return {
    child,
    stdoutLines,
    stderrChunks,
    send: (cmd: string) => {
      child.stdin.write(`${cmd}\n`);
    },
    waitForLine,
    waitForExit,
  };
}

const TARGETS: Array<{
  label: string;
  command: string;
  args: string[];
  exists: () => boolean;
}> = [
  {
    label: 'Node.js standalone bundle (firebrand-uci.mjs)',
    command: process.execPath,
    args: [NODE_BUNDLE],
    exists: () => fs.existsSync(NODE_BUNDLE),
  },
  {
    label: 'Native Linux x64 ELF executable (firebrand-linux-x64)',
    command: LINUX_BINARY,
    args: [],
    exists: () =>
      process.platform === 'linux' &&
      process.arch === 'x64' &&
      fs.existsSync(LINUX_BINARY),
  },
];

describe('Stage 8 — Real OS process-level UCI integration tests', () => {
  for (const target of TARGETS) {
    it.skipIf(!target.exists())(
      `${target.label}: handshake, options, searches, infinite+stop, newgame, malformed input, quit, clean stdout`,
      async () => {
        const proc = launchUciProcess(target.command, target.args);

        try {
          // 1. Handshake & author verification
          proc.send('uci');
          await proc.waitForLine((l) => l === 'uciok');

          const handshakeParsed = proc.stdoutLines.map(parseUciLine);
          expect(handshakeParsed).toContainEqual({
            kind: 'id',
            field: 'name',
            value: 'FIREBRAND 0.4.0-alpha',
          });
          expect(handshakeParsed).toContainEqual({
            kind: 'id',
            field: 'author',
            value: 'M. Gnorizz',
          });
          expect(proc.stdoutLines.some((l) => l.startsWith('option name Hash '))).toBe(true);
          expect(proc.stdoutLines.some((l) => l.startsWith('option name Clear Hash '))).toBe(true);
          expect(
            proc.stdoutLines.some((l) => l.startsWith('option name Use Transposition Table ')),
          ).toBe(true);

          // 2. Options + readiness
          const beforeReady1 = proc.stdoutLines.length;
          proc.send('setoption name Hash value 8');
          proc.send('setoption name Use Transposition Table value true');
          proc.send('isready');
          await proc.waitForLine((l) => l === 'readyok', 10_000, beforeReady1);

          // 3. Real depth search from position with moves
          const beforeDepth = proc.stdoutLines.length;
          proc.send('position startpos moves e2e4 c7c5 g1f3 d7d6');
          proc.send('go depth 3');
          const depthBestLine = await proc.waitForLine(
            (l) => l.startsWith('bestmove '),
            10_000,
            beforeDepth,
          );
          const depthBest = parseUciLine(depthBestLine);
          expect(depthBest.kind).toBe('bestmove');
          const chess = new Chess();
          chess.move('e4');
          chess.move('c5');
          chess.move('Nf3');
          chess.move('d6');
          const legalUcis = chess
            .moves({verbose: true})
            .map((m) => `${m.from}${m.to}${m.promotion ?? ''}`);
          if (depthBest.kind === 'bestmove') {
            expect(legalUcis).toContain(depthBest.bestMoveUci);
          }
          expect(
            proc.stdoutLines.slice(beforeDepth).some((l) => l.startsWith('info depth 3 ')),
          ).toBe(true);

          // 4. Real node-limited search (mate-in-1)
          const beforeMate = proc.stdoutLines.length;
          proc.send('position fen 6k1/5ppp/8/8/8/8/8/3RK3 w - - 0 1');
          proc.send('go nodes 2000');
          const mateBestLine = await proc.waitForLine(
            (l) => l.startsWith('bestmove '),
            10_000,
            beforeMate,
          );
          expect(mateBestLine).toBe('bestmove d1d8');

          // 5. Real go movetime & clock-limited search
          const beforeTime = proc.stdoutLines.length;
          proc.send('position startpos');
          proc.send('go movetime 120');
          const timeBestLine = await proc.waitForLine(
            (l) => l.startsWith('bestmove '),
            5_000,
            beforeTime,
          );
          expect(parseUciLine(timeBestLine).kind).toBe('bestmove');

          const beforeClock = proc.stdoutLines.length;
          proc.send('go wtime 5000 btime 5000 winc 100 binc 100 movestogo 25');
          const clockBestLine = await proc.waitForLine(
            (l) => l.startsWith('bestmove '),
            5_000,
            beforeClock,
          );
          expect(parseUciLine(clockBestLine).kind).toBe('bestmove');

          // 6. Real go infinite + mid-search stop cancellation (non-blocking worker thread!)
          const beforeReady2 = proc.stdoutLines.length;
          proc.send('ucinewgame');
          proc.send('isready');
          await proc.waitForLine((l) => l === 'readyok', 10_000, beforeReady2);
          const beforeInf = proc.stdoutLines.length;
          proc.send('position startpos');
          proc.send('go infinite');
          // Wait until at least depth 2 info arrives while infinite search is active
          await proc.waitForLine((l) => l.startsWith('info depth 2 '), 10_000, beforeInf);
          const stopSentAt = Date.now();
          proc.send('stop');
          const infBestLine = await proc.waitForLine(
            (l) => l.startsWith('bestmove '),
            5_000,
            beforeInf,
          );
          const stopElapsedMs = Date.now() - stopSentAt;
          expect(stopElapsedMs).toBeLessThan(2_000);
          const infBest = parseUciLine(infBestLine);
          expect(infBest.kind).toBe('bestmove');
          if (infBest.kind === 'bestmove') {
            const startLegal = new Chess()
              .moves({verbose: true})
              .map((m) => `${m.from}${m.to}${m.promotion ?? ''}`);
            expect(startLegal).toContain(infBest.bestMoveUci);
          }
          expect(
            proc.stdoutLines.slice(beforeInf).some((l) => l.startsWith('info depth 1 ')),
          ).toBe(true);

          // 7. Verify stdout purity before malformed-input check (zero stderr/debug chatter)
          expect(proc.stderrChunks.join('')).toBe('');
          for (const line of proc.stdoutLines) {
            expect(parseUciLine(line).kind).not.toBe('unknown');
          }

          // 8. Malformed input must go to stderr, never pollute stdout
          const stdoutCountBeforeBad = proc.stdoutLines.length;
          proc.send('notacommand foo');
          proc.send('setoption name Hash value invalid');
          proc.send('isready');
          await proc.waitForLine((l) => l === 'readyok', 10_000, stdoutCountBeforeBad);
          expect(proc.stdoutLines.slice(stdoutCountBeforeBad)).toEqual(['readyok']);
          expect(proc.stderrChunks.join('')).toContain('Unknown command');
          expect(proc.stderrChunks.join('')).toContain('Invalid Hash value');

          // 9. Mid-search quit terminates cleanly with exit code 0
          const beforeQuitInf = proc.stdoutLines.length;
          proc.send('position startpos');
          proc.send('go infinite');
          await proc.waitForLine((l) => l.startsWith('info depth 1 '), 10_000, beforeQuitInf);
          proc.send('quit');
          const exitCode = await proc.waitForExit(5_000);
          expect(exitCode).toBe(0);
        } finally {
          if (proc.child.exitCode === null) {
            proc.child.kill('SIGKILL');
          }
        }
      },
      25_000,
    );
  }
});
