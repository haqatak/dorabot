import assert from 'node:assert/strict';
import { buildWorkspaceSection, type WorkspaceFiles } from '../src/workspace';

async function main(): Promise<void> {
  console.log('Running tests for buildWorkspaceSection...');

  // Test 1: Empty input should return null
  {
    const files: WorkspaceFiles = {};
    const result = buildWorkspaceSection(files);
    assert.equal(result, null, 'Empty files should return null');
    console.log('PASS: Empty input returns null');
  }

  // Test 2: Single file (SOUL.md) should include content and header
  {
    const files: WorkspaceFiles = {
      'SOUL.md': 'This is the soul content.',
    };
    const result = buildWorkspaceSection(files);
    assert(result !== null, 'Single file should return a string');
    assert(result.includes('### Persona (SOUL.md)'), 'Should include SOUL header');
    assert(result.includes('This is the soul content.'), 'Should include SOUL content');
    console.log('PASS: Single file (SOUL.md) included correctly');
  }

  // Test 3: Multiple files (SOUL.md, USER.md, MEMORY.md) should be included in order
  {
    const files: WorkspaceFiles = {
      'SOUL.md': 'Soul content',
      'USER.md': 'User content',
      'MEMORY.md': 'Memory content',
    };
    const result = buildWorkspaceSection(files);
    assert(result !== null, 'Multiple files should return a string');

    const soulIndex = result.indexOf('### Persona (SOUL.md)');
    const userIndex = result.indexOf('### User Profile (USER.md)');
    const memoryIndex = result.indexOf('### Memory (MEMORY.md)');

    assert(soulIndex !== -1, 'Should include SOUL header');
    assert(userIndex !== -1, 'Should include USER header');
    assert(memoryIndex !== -1, 'Should include MEMORY header');

    assert(soulIndex < userIndex, 'SOUL should come before USER');
    assert(userIndex < memoryIndex, 'USER should come before MEMORY');

    assert(result.includes('Soul content'), 'Should include SOUL content');
    assert(result.includes('User content'), 'Should include USER content');
    assert(result.includes('Memory content'), 'Should include MEMORY content');
    console.log('PASS: Multiple files included in correct order');
  }

  // Test 4: Partial files (e.g., only USER.md) should work
  {
    const files: WorkspaceFiles = {
      'USER.md': 'User content only',
    };
    const result = buildWorkspaceSection(files);
    assert(result !== null, 'Partial files should return a string');
    assert(!result.includes('### Persona (SOUL.md)'), 'Should NOT include SOUL header');
    assert(result.includes('### User Profile (USER.md)'), 'Should include USER header');
    assert(result.includes('User content only'), 'Should include USER content');
    console.log('PASS: Partial files (USER.md only) handled correctly');
  }

    // Test 5: Verify main header
  {
    const files: WorkspaceFiles = {
      'SOUL.md': 'Content',
    };
    const result = buildWorkspaceSection(files);
    assert(result !== null);
    assert(result.startsWith('## Project Context'), 'Should start with Project Context header');
    console.log('PASS: Main header is correct');
  }

  console.log('All tests passed!');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
