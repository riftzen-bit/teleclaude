// tests/unit/perf.test.ts
import { describe, it, expect } from 'vitest';
import { StreamParser } from '../../src/core/stream-parser.js';
import { TelegramFormatter } from '../../src/channels/telegram/formatter.js';

// ---------------------------------------------------------------------------
// Test data generators
// ---------------------------------------------------------------------------

function makeStreamChunk(lines: number): string {
  const events: string[] = [];
  for (let i = 0; i < lines; i++) {
    events.push(JSON.stringify({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [{ type: 'text', text: `Line ${i}: Some typical assistant output with code references like src/index.ts and various **bold** text.` }],
      },
      session_id: '00000000-0000-4000-8000-000000000000',
    }));
  }
  return events.join('\n') + '\n';
}

function makeMarkdownText(chars: number): string {
  const blocks = [
    '# Heading One\n\nSome introductory text with **bold** and *italic* words.\n\n',
    '## Code Example\n\n```typescript\nfunction hello(name: string): string {\n  return `Hello, ${name}!`;\n}\n```\n\n',
    'Here is a [link](https://example.com) and some `inline code` with file refs like src/index.ts and README.md.\n\n',
    '> This is a blockquote with ~~strikethrough~~ text.\n\n',
    '- Item one with **bold**\n- Item two with `code`\n- Item three with _italic_\n\n',
    'Some plain text with special chars: <div> & "quotes" and more <script>alert(1)</script> to escape.\n\n',
  ];
  let result = '';
  let blockIdx = 0;
  while (result.length < chars) {
    result += blocks[blockIdx % blocks.length];
    blockIdx++;
  }
  return result.slice(0, chars);
}

function makeLargeHtml(chars: number): string {
  const segments = [
    '<b>Bold text</b> with <code>inline code</code>\n',
    '<pre><code class="language-typescript">const x = 42;\nconsole.log(x);</code></pre>\n',
    'Plain text with &amp; entities &lt;escaped&gt;\n',
    '<blockquote>A quoted paragraph</blockquote>\n',
    '<i>Italic</i> and <s>strikethrough</s> and <a href="https://example.com">link</a>\n',
  ];
  let result = '';
  let idx = 0;
  while (result.length < chars) {
    result += segments[idx % segments.length];
    idx++;
  }
  return result.slice(0, chars);
}

// ---------------------------------------------------------------------------
// Benchmark helper
// ---------------------------------------------------------------------------

interface BenchResult {
  name: string;
  ops: number;
  avgMs: number;
  p99Ms: number;
  passed: boolean;
  targetMs: number;
}

function benchmark(
  name: string,
  fn: () => void,
  targetMs: number,
  iterations = 1000,
): BenchResult {
  // Warmup
  for (let i = 0; i < 50; i++) fn();

  const times: number[] = [];
  for (let i = 0; i < iterations; i++) {
    const start = performance.now();
    fn();
    times.push(performance.now() - start);
  }

  times.sort((a, b) => a - b);
  const avgMs = times.reduce((sum, t) => sum + t, 0) / times.length;
  const p99Ms = times[Math.floor(times.length * 0.99)];
  const ops = 1000 / avgMs;

  return {
    name,
    ops: Math.round(ops),
    avgMs: Math.round(avgMs * 1000) / 1000,
    p99Ms: Math.round(p99Ms * 1000) / 1000,
    passed: p99Ms <= targetMs,
    targetMs,
  };
}

// ---------------------------------------------------------------------------
// Performance tests
// ---------------------------------------------------------------------------

describe('Performance Benchmarks', () => {
  const formatter = new TelegramFormatter();
  const results: BenchResult[] = [];

  // --- StreamParser ---

  it('StreamParser.feed() — 10KB chunk (target: < 1ms p99)', () => {
    const chunk = makeStreamChunk(50); // ~10KB of JSON lines
    const result = benchmark('StreamParser.feed(10KB)', () => {
      const parser = new StreamParser({ filterHooks: true });
      parser.on('event', () => {});
      parser.on('error', () => {});
      parser.feed(chunk);
    }, 1.0);
    results.push(result);
    expect(result.passed, `${result.name}: p99=${result.p99Ms}ms > target=${result.targetMs}ms`).toBe(true);
  });

  it('StreamParser.feed() — 100KB chunk (target: < 8ms p99)', () => {
    const chunk = makeStreamChunk(500); // ~100KB
    const result = benchmark('StreamParser.feed(100KB)', () => {
      const parser = new StreamParser({ filterHooks: true });
      parser.on('event', () => {});
      parser.on('error', () => {});
      parser.feed(chunk);
    }, 8.0, 500);
    results.push(result);
    expect(result.passed, `${result.name}: p99=${result.p99Ms}ms > target=${result.targetMs}ms`).toBe(true);
  });

  // --- Formatter ---

  it('formatText() — 1KB markdown (target: < 1ms p99)', () => {
    const text = makeMarkdownText(1024);
    const result = benchmark('formatText(1KB)', () => {
      formatter.formatText(text);
    }, 1.0);
    results.push(result);
    expect(result.passed, `${result.name}: p99=${result.p99Ms}ms > target=${result.targetMs}ms`).toBe(true);
  });

  it('formatText() — 4KB markdown (target: < 3ms p99)', () => {
    const text = makeMarkdownText(4096);
    const result = benchmark('formatText(4KB)', () => {
      formatter.formatText(text);
    }, 3.0);
    results.push(result);
    expect(result.passed, `${result.name}: p99=${result.p99Ms}ms > target=${result.targetMs}ms`).toBe(true);
  });

  it('formatText() — 16KB markdown (target: < 10ms p99)', () => {
    const text = makeMarkdownText(16384);
    const result = benchmark('formatText(16KB)', () => {
      formatter.formatText(text);
    }, 10.0, 200);
    results.push(result);
    expect(result.passed, `${result.name}: p99=${result.p99Ms}ms > target=${result.targetMs}ms`).toBe(true);
  });

  // --- chunkMessage ---

  it('chunkMessage() — 4KB (no split needed, target: < 0.1ms p99)', () => {
    const html = makeLargeHtml(4000);
    const result = benchmark('chunkMessage(4KB)', () => {
      formatter.chunkMessage(html);
    }, 0.1);
    results.push(result);
    expect(result.passed, `${result.name}: p99=${result.p99Ms}ms > target=${result.targetMs}ms`).toBe(true);
  });

  it('chunkMessage() — 20KB (multi-split, target: < 2ms p99)', () => {
    const html = makeLargeHtml(20480);
    const result = benchmark('chunkMessage(20KB)', () => {
      formatter.chunkMessage(html);
    }, 2.0);
    results.push(result);
    expect(result.passed, `${result.name}: p99=${result.p99Ms}ms > target=${result.targetMs}ms`).toBe(true);
  });

  // --- escapeHtml (internal, via formatText) ---

  it('formatText() — plain text only (escape-heavy, target: < 0.5ms p99)', () => {
    const text = 'Hello <world> & "friends" — special chars: <b>not html</b> &amp; more'.repeat(20);
    const result = benchmark('formatText(escape-heavy)', () => {
      formatter.formatText(text);
    }, 0.5);
    results.push(result);
    expect(result.passed, `${result.name}: p99=${result.p99Ms}ms > target=${result.targetMs}ms`).toBe(true);
  });

  // --- Summary ---

  it('prints benchmark summary', () => {
    console.log('\n╔══════════════════════════════════════════════════════════════╗');
    console.log('║                   PERFORMANCE BENCHMARK RESULTS             ║');
    console.log('╠══════════════════════════════════════════════════════════════╣');
    for (const r of results) {
      const status = r.passed ? '✅' : '❌';
      const line = `${status} ${r.name.padEnd(30)} avg=${String(r.avgMs).padEnd(6)}ms  p99=${String(r.p99Ms).padEnd(6)}ms  target=${r.targetMs}ms  (${r.ops} ops/s)`;
      console.log(`║ ${line.padEnd(60)} ║`);
    }
    console.log('╚══════════════════════════════════════════════════════════════╝');

    const allPassed = results.every((r) => r.passed);
    expect(allPassed, 'Not all benchmarks met their targets').toBe(true);
  });
});
