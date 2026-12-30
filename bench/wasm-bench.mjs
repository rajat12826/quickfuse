'use strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { performance } from 'node:perf_hooks'
import Fuse, { init } from '../js/wasm.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const wasmPath = path.join(__dirname, '..', 'wasm', 'quickfuse_bg.wasm')

if (!fs.existsSync(wasmPath)) {
  console.error('wasm/quickfuse_bg.wasm not found. Build WASM first (see README.md).')
  process.exit(1)
}

const MB = (b) => (b / (1024 * 1024)).toFixed(2) + ' MB'
const words = ['react', 'vue', 'svelte', 'angular', 'server', 'router', 'cache', 'query', 'async', 'rust', 'wasm', 'index', 'node', 'browser', 'search']

function makeFlat(n) {
  const out = new Array(n)
  for (let i = 0; i < n; i++) {
    out[i] = `${words[i % words.length]}-${words[(i * 7) % words.length]}-${i}`
  }
  return out
}

function makeObjects(n) {
  const out = new Array(n)
  for (let i = 0; i < n; i++) {
    out[i] = {
      title: `${words[i % words.length]} ${words[(i * 3) % words.length]} guide ${i}`,
      author: { name: `${words[(i * 5) % words.length]} ${words[(i * 11) % words.length]}` },
      tags: [words[(i * 2) % words.length], words[(i * 13) % words.length]],
    }
  }
  return out
}

function median(fn, runs = 5) {
  const times = []
  for (let i = 0; i < runs; i++) {
    const t0 = performance.now()
    fn()
    times.push(performance.now() - t0)
  }
  times.sort((a, b) => a - b)
  return times[Math.floor(times.length / 2)]
}

const tRead0 = performance.now()
const rawBytes = fs.readFileSync(wasmPath)
const readMs = performance.now() - tRead0
console.log(`=== quickfuse/wasm Benchmark (raw binary: ${(rawBytes.byteLength / 1024).toFixed(1)} KB) ===`)
console.log('Note: WASM linear memory is tracked via wasm.memory.buffer.byteLength (not process.memoryUsage().arrayBuffers).')
console.log('Note: Numbers below are from Node.js desktop CPU (bytes read from disk, no network fetch), not a physical mid-range phone.\n')

const rssBeforeInit = process.memoryUsage().rss
const tCompile0 = performance.now()
const compiled = await WebAssembly.compile(rawBytes)
const compileMs = performance.now() - tCompile0
const tInst0 = performance.now()
const wasmOut = await init(compiled)
const instantiateMs = performance.now() - tInst0
const mem = wasmOut?.memory
let peakWasmBytes = mem ? mem.buffer.byteLength : 0
const trackPeak = () => {
  if (mem && mem.buffer.byteLength > peakWasmBytes) peakWasmBytes = mem.buffer.byteLength
}
console.log(
  `init() breakdown -> disk read: ${readMs.toFixed(2)} ms | compile: ${compileMs.toFixed(2)} ms | instantiate: ${instantiateMs.toFixed(2)} ms | total: ${(readMs + compileMs + instantiateMs).toFixed(2)} ms | wasm linear mem: ${MB(peakWasmBytes)} | rss delta: ${MB(process.memoryUsage().rss - rssBeforeInit)}`,
)

console.log('\n--- Flat Strings (fuzzy typo: "servr", limit: 10, threshold: 0.4) ---')
for (const n of [1_000, 10_000, 50_000]) {
  const data = makeFlat(n)
  let f
  const buildMs = median(() => {
    if (f) f.dispose()
    f = new Fuse(data, { threshold: 0.4 })
    trackPeak()
  }, 3)
  const searchMs = median(() => {
    f.search('servr', { limit: 10 })
    trackPeak()
  }, 7)
  trackPeak()
  const rss = process.memoryUsage().rss
  console.log(
    `n=${String(n).padEnd(6)} | build: ${buildMs.toFixed(2)} ms | search: ${searchMs.toFixed(2)} ms | wasm mem: ${MB(mem ? mem.buffer.byteLength : 0)} | peak: ${MB(peakWasmBytes)} | rss: ${MB(rss)}`,
  )
  f.dispose()
}

console.log('\n--- Structured Objects (title w=2, author.name, tags; threshold: 0.4, limit: 10) ---')
for (const n of [1_000, 10_000, 50_000]) {
  const data = makeObjects(n)
  const opts = {
    keys: [{ name: 'title', weight: 2 }, 'author.name', 'tags'],
    threshold: 0.4,
  }
  let f
  const buildMs = median(() => {
    if (f) f.dispose()
    f = new Fuse(data, opts)
    trackPeak()
  }, 3)
  const fuzzyMs = median(() => {
    f.search('servr', { limit: 10 })
    trackPeak()
  }, 5)
  const multiMs = median(() => {
    f.search('react router', { limit: 10 })
    trackPeak()
  }, 5)
  trackPeak()
  const rss = process.memoryUsage().rss
  console.log(
    `n=${String(n).padEnd(6)} | build: ${buildMs.toFixed(2)} ms | fuzzy: ${fuzzyMs.toFixed(2)} ms | multi: ${multiMs.toFixed(2)} ms | wasm mem: ${MB(mem ? mem.buffer.byteLength : 0)} | peak: ${MB(peakWasmBytes)} | rss: ${MB(rss)}`,
  )
  f.dispose()
}
