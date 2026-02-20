const fs = require('node:fs');
const { writeFile } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

const ITERATIONS = 100;
const SMALL_FILE_SIZE = 1024 * 1024; // 1MB
const LARGE_FILE_SIZE = 100 * 1024 * 1024; // 100MB
const filePath = join(tmpdir(), 'bench-test.txt');

function measureEventLoopLag() {
  let lastTime = Date.now();
  let maxLag = 0;
  let interval = setInterval(() => {
    const now = Date.now();
    const lag = now - lastTime - 10;
    if (lag > maxLag) maxLag = lag;
    lastTime = now;
  }, 10);

  return () => {
    clearInterval(interval);
    const now = Date.now();
    const lag = now - lastTime - 10;
    if (lag > maxLag) maxLag = lag;
    return maxLag;
  };
}

async function runBenchmark(name, size, count, useSync) {
  console.log(`Starting Benchmark: ${name} (${size / (1024 * 1024)}MB x ${count}, Sync: ${useSync})`);
  const content = 'a'.repeat(size);
  const stopLag = measureEventLoopLag();
  const start = Date.now();

  if (useSync) {
    for (let i = 0; i < count; i++) {
      fs.writeFileSync(filePath, content);
    }
  } else {
    for (let i = 0; i < count; i++) {
      await writeFile(filePath, content);
    }
  }

  const duration = Date.now() - start;
  await new Promise(r => setTimeout(r, 50));
  const maxLag = stopLag();
  console.log(`Duration: ${duration}ms, Max Event Loop Lag: ${maxLag}ms\n`);
  return { duration, maxLag };
}

async function run() {
  try {
    console.log('--- Performance Comparison ---\n');

    const results = [];

    results.push(await runBenchmark('Small File Sync', SMALL_FILE_SIZE, ITERATIONS, true));
    await new Promise(r => setTimeout(r, 500));
    results.push(await runBenchmark('Small File Async', SMALL_FILE_SIZE, ITERATIONS, false));
    await new Promise(r => setTimeout(r, 500));

    results.push(await runBenchmark('Large File Sync', LARGE_FILE_SIZE, 1, true));
    await new Promise(r => setTimeout(r, 500));
    results.push(await runBenchmark('Large File Async', LARGE_FILE_SIZE, 1, false));

    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch (err) {
    console.error(err);
  }
}

run();
